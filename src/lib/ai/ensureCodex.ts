/**
 * 增量 8 Task 5: 已读图鉴的编排层。模块级 per-book 锁串行化 ai_codex 单行
 * blob 的读-改-写；版本容忍（不自动全书重建，旧图鉴照展示、只增量扩展）；
 * 可恢复检查点；autoOn 跟随全局 autoSummarize 开关切两态。
 *
 * 检查点分两种（2026-12-30）：
 *  - 整批（CHECKPOINT_EVERY_BLOCKS 块）做完存一次，名册（roster）也在这时才更新——和原来一样，
 *    所以一口气跑完的结果、并发数、每块看到的名册都没变；
 *  - 批内每当「从头数起连续做完的块」变多，就把这几块先合进去存一份。中途停下、出错、
 *    App 被系统收走，最多重做 1 块（8 章），不再是整批 40 章。
 *
 * v3（2026-12-30，审计第一轮）：
 *  - 章小结不再一口气先做完，改成「每批（现在 40 章）先把这批的小结备好，再抽取」。这样重做小结时
 *    能带上前面几批刚整理出来的人物背景（summaryBackground），治「只看一章猜亲属」。
 *  - 图鉴是新建 / 重建 / 已经是当前版本时（strict），喂进去的小结必须是当前提示词版本，
 *    旧版本的先重做（只看提示词版本，换模型不重做）。判断看的是存档状态而不是 forceRebuild，
 *    所以重建到一半停下、出错重试、回前台续跑，后面的章照样会重做小结。
 *    旧版本图鉴还没重建时不变：旧小结照用，只增量扩展（版本容忍）。
 *  - 抽取没整理全的章记在 Codex.missedIdx 里，跟着图鉴一起存。
 */

import type { FileGateway } from '../import/importBook';
import type { BookRecord, BookRepository, ChapterRecord, SummaryRecord } from '../import/repository';
import { AiError, type ChatMessage, type ChatResult } from './client';
import { CODEX_PROMPT_VERSION, EMPTY_CODEX, type Codex } from './codex';
import { extractCodex, type CodexBlock, type CodexBlockResult, type RosterEntry } from './codexExtract';
import { isCharacterDirty, isTermDirty, polishCodex, type PolishChatFn } from './codexPolish';
import { mergeCodex } from './codexMerge';
import { ensureSummaries, type SummarizeFn } from './summarize';
import { summaryBackground } from './summaryBackground';

export { CODEX_PROMPT_VERSION };
// 一块里的条目都记在块尾，所以事件盖的章号最多晚 BLOCK_SIZE - 1 章。15 → 8（2026-12-30 第三轮，
// 离线验证：15 时詹姆士被斩首原文在索引 303、图鉴盖 314）：最多晚 7 章；一批 = 5 块 = 40 章，
// 小结带人物背景也来得更早（第 2 批从第 41 章起就能带）。代价是抽取请求数约翻倍（抽取只占总花费两成）。
const BLOCK_SIZE = 8;
/** 进度条里「备好小结」占的份量（它最花时间）；剩下的是抽取。 */
const SUMMARY_WEIGHT = 0.8;
const CHECKPOINT_EVERY_BLOCKS = 5;

type CodexChatFn = (messages: ChatMessage[], signal?: AbortSignal) => Promise<ChatResult>;

export interface EnsureCodexDeps {
  chat: CodexChatFn;
  polishChat: PolishChatFn;
  /** 章小结：autoOn 时补缺；图鉴是当前版本 / 重建时，旧版本的小结也用它重做（复用 ensureSummaries）。 */
  summarizeChat: SummarizeFn;
  fs: FileGateway;
  repo: BookRepository;
}

export interface EnsureCodexParams {
  book: BookRecord;
  chapters: ChapterRecord[];
  cutoff: number;
  model: string;
  autoOn: boolean;
  /** 显式「重建图鉴」：忽略已缓存的 codex，从零重抽（仍受 cutoff/已缓存摘要约束）。 */
  forceRebuild?: boolean;
  signal?: AbortSignal;
  /**
   * phase：summarize = 先补章节梗概（仅 autoOn）；extract = 抽取人物/设定；polish = 润色简介。
   * chapters：按章数的进度，从已经存好的位置数起（不是从 0）；total = 已读章数。润色阶段没有。
   * 小结和抽取是一批一批交替做的，done 在两个阶段之间会来回；ratio 是给进度条用的总进度（只增不减）。
   */
  onProgress?: (done: number, total: number, phase?: CodexPhase, chapters?: { done: number; total: number; ratio?: number }) => void;
  /** 每次图鉴落库之后调（coveredUptoIdx = 这次存到了哪一章）。 */
  onCheckpoint?: (coveredUptoIdx: number) => void;
}

export type CodexPhase = 'summarize' | 'extract' | 'polish';

export interface EnsureCodexResult {
  codex: Codex;
  coveredUptoIdx: number;
  complete: boolean;
  /** 已存 codex 的 model/promptVersion 与当前不一致（UI 据此显示「重建图鉴」）。 */
  versionMismatch: boolean;
}

// 模块级 per-book 锁：串行化同一本书的 read-modify-write，防止「补全」按钮与
// 任何后台预热任务并发导致丢更新。锁跨组件重挂载依然生效（不是 hook 局部 ref）。
const locks = new Map<string, Promise<unknown>>();

function withBookLock<T>(bookId: string, fn: () => Promise<T>): Promise<T> {
  const prior = locks.get(bookId) ?? Promise.resolve();
  const next = prior.then(fn, fn);
  locks.set(bookId, next.catch(() => undefined));
  return next;
}

/** 测试专用：清空所有模块级锁，避免跨 it() 状态泄漏。 */
export function __resetCodexLocks(): void {
  locks.clear();
}

function chunk<T>(arr: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < arr.length; i += size) out.push(arr.slice(i, i + size));
  return out;
}

/**
 * 抽取用的名册。v4 起每个人带上最新的一个势力（F10）：帮模型把「圭师兄」对到「圭如泉」上、分清同姓的两个师兄。
 * 不带身份：身份里可能有认错的亲属，带进去等于把错喂回去。
 */
export function rosterFrom(codex: Codex): RosterEntry[] {
  return codex.characters.map((c) => {
    const group = c.groups.length ? c.groups.reduce((best, g) => (g.idx >= best.idx ? g : best)).name.trim() : '';
    const entry: RosterEntry = { name: c.name, aliases: c.aliases.map((a) => a.text) };
    return group ? { ...entry, group } : entry;
  });
}

async function isCoverageComplete(repo: BookRepository, bookId: string, cutoff: number): Promise<boolean> {
  const cached = await repo.listSummaries(bookId, 0, cutoff);
  return cached.length === cutoff + 1;
}

function plain(c: Codex): Codex {
  return { characters: c.characters, terms: c.terms, relations: c.relations };
}

export async function ensureCodex(deps: EnsureCodexDeps, params: EnsureCodexParams): Promise<EnsureCodexResult> {
  const { book, chapters, cutoff, model, autoOn, forceRebuild = false, signal, onProgress } = params;
  if (cutoff < 0) return { codex: EMPTY_CODEX, coveredUptoIdx: -1, complete: true, versionMismatch: false };

  return withBookLock(book.id, async () => {
    const throwIfCancelled = () => {
      if (signal?.aborted) throw new AiError('cancelled', 'AI 已取消');
    };

    const existingRecord = forceRebuild ? null : await deps.repo.getCodex(book.id);
    const versionMismatch = !!existingRecord && (existingRecord.model !== model || existingRecord.promptVersion !== CODEX_PROMPT_VERSION);
    // 新建 / 重建 / 已经是当前版本的图鉴：喂进去的小结必须是当前提示词版本。
    const strict = !existingRecord || existingRecord.promptVersion === CODEX_PROMPT_VERSION;
    const loaded: Codex = existingRecord ? (JSON.parse(existingRecord.json) as Codex) : EMPTY_CODEX;
    let codex: Codex = plain(loaded);
    let coveredUptoIdx = existingRecord?.coveredUptoIdx ?? -1;

    // 没整理全的章：合并、润色都不带它，存档 / 返回时再挂回去。
    const missed = new Set<number>(loaded.missedIdx ?? []);
    const withMissed = (c: Codex, extra: number[] = []): Codex => {
      const all = [...new Set([...missed, ...extra])].sort((a, b) => a - b);
      return all.length ? { ...plain(c), missedIdx: all } : plain(c);
    };

    const put = async (snapshot: Codex, uptoIdx: number) => {
      await deps.repo.putCodex({
        bookId: book.id,
        coveredUptoIdx: uptoIdx,
        model,
        promptVersion: CODEX_PROMPT_VERSION,
        json: JSON.stringify(snapshot),
        updatedAt: Date.now(),
      });
      params.onCheckpoint?.(uptoIdx);
    };
    const persist = async (uptoIdx: number) => {
      coveredUptoIdx = uptoIdx;
      await put(withMissed(codex), uptoIdx);
    };
    const totalChapters = cutoff + 1;

    // 进度条的总进度（只增不减）。按章算份量：这一批里真要做小结的章，小结占 SUMMARY_WEIGHT、抽取占剩下的；
    // 不用做小结的章（关了自动整理、小结已经是当前版本）整章都算给抽取——不然小结那份会在开头白白跳一大截。
    let settledChapters = coveredUptoIdx + 1; // 已经整批做完的章
    let batchLen = 0;
    let batchSummaryTotal = 0; // 这一批要做小结的章数
    let batchSummaryDone = 0;
    let batchExtracted = 0;
    let lastRatio = 0;
    const ratioNow = () => {
      const extractShare = batchLen ? (batchLen - SUMMARY_WEIGHT * batchSummaryTotal) / batchLen : 0;
      const r = (settledChapters + SUMMARY_WEIGHT * batchSummaryDone + extractShare * batchExtracted) / totalChapters;
      lastRatio = Math.max(lastRatio, Math.min(1, r));
      return lastRatio;
    };

    // Bulk-fetch the chapter summaries ONCE into an idx→record map, instead of
    // re-fetching per chapter / per batch inside the loop below (each fetch is a
    // native-bridge round-trip — the real-device freeze). ensureSummaries gets
    // this map handed in (`cached`) and reports back what it writes (`onSummary`).
    const summaryByIdx = new Map<number, SummaryRecord>();
    for (const s of await deps.repo.listSummaries(book.id, 0, cutoff)) summaryByIdx.set(s.idx, s);
    const summarizeDeps = { chat: deps.summarizeChat, fs: deps.fs, repo: deps.repo };
    const summaryMode = strict ? ('prompt' as const) : false;

    const availableIdx: number[] = [];
    for (let i = coveredUptoIdx + 1; i <= cutoff; i++) {
      // autoOff：遇到第一个缺口就停——coveredUptoIdx 绝不跳过未覆盖的章节。（有、但版本旧的不算缺口，下面会重做。）
      if (!autoOn && !summaryByIdx.has(i)) break;
      availableIdx.push(i);
    }

    // 收尾的一次全范围检查：autoOn 时补上 [0..cutoff] 里漏掉的章小结、并好弧小结（和以前开头那次一样）；
    // strict 时把提示词版本旧的弧小结重并（章小结刚重做过，弧还是旧的）。autoOff 只管图鉴覆盖到的范围，
    // 不替用户重做图鉴用不上的章。
    const settleSummaries = async () => {
      if (!autoOn && !strict) return;
      const upto = autoOn ? cutoff : coveredUptoIdx;
      if (upto < 0) return;
      await ensureSummaries(summarizeDeps, {
        book, chapters, cutoff: upto, model, signal, upgradeStale: summaryMode, fillMissing: autoOn,
        onProgress: (d, t) => onProgress?.(d, t, 'summarize', { done: Math.max(0, upto + 1 - t + d), total: totalChapters, ratio: ratioNow() }),
      });
    };

    // 只在追上 cutoff（没有更多章节可抽）时跑一次润色——不在每个中间 checkpoint
    // 触发。这一个闭包同时覆盖两个退出点："没有新章节可抽"的早退分支，以及主
    // 循环跑完后的尾部——两者都是"刚追上 cutoff"这同一个时刻。整个 pass 跑完
    // 才持久化一次；取消时不落盘半完成的部分，下次重新判定脏实体、重新跑，不
    // 会丢数据也不会不一致。
    const runPolishIfDirty = async () => {
      if (codex.characters.some(isCharacterDirty) || codex.terms.some(isTermDirty)) {
        throwIfCancelled();
        codex = plain(await polishCodex(
          { chat: deps.polishChat },
          { codex, signal, onProgress: (d: number, t: number) => onProgress?.(d, t, 'polish') },
        ));
        throwIfCancelled();
        await persist(coveredUptoIdx); // coveredUptoIdx 保持不变——润色不改变"覆盖到哪一章"这个语义
      }
    };

    const finish = async (): Promise<EnsureCodexResult> => {
      await settleSummaries();
      await runPolishIfDirty();
      const complete = autoOn ? true : await isCoverageComplete(deps.repo, book.id, cutoff);
      return { codex: withMissed(codex), coveredUptoIdx, complete, versionMismatch };
    };

    if (availableIdx.length === 0) return finish();

    const blocks = chunk(availableIdx, BLOCK_SIZE);
    let doneBlocks = 0;
    // 按章数的进度：从已经存好的位置数起，做完一块加一块的章数。
    let doneChapters = coveredUptoIdx + 1;
    // 小结备到了第几章（章数），只在真做了小结时才往前走。
    let summarizedChapters = coveredUptoIdx + 1;
    const chapterProgress = () => ({ done: Math.min(doneChapters, totalChapters), total: totalChapters, ratio: ratioNow() });

    for (let bi = 0; bi < blocks.length; bi += CHECKPOINT_EVERY_BLOCKS) {
      throwIfCancelled();
      const batch = blocks.slice(bi, bi + CHECKPOINT_EVERY_BLOCKS);
      const batchIdx = batch.flat();
      const from = batchIdx[0];
      const to = batchIdx[batchIdx.length - 1];
      batchLen = batchIdx.length;
      batchSummaryTotal = 0;
      batchSummaryDone = 0;
      batchExtracted = 0;

      // 先把这一批的小结备好：autoOn 补缺；strict 把旧版本的重做，并带上前面几批整理出来的人物背景
      //（图鉴此刻只覆盖到 from 之前，背景里不会有这批及以后的内容）。
      if (autoOn || strict) {
        const background = strict ? summaryBackground(codex, from) : undefined;
        await ensureSummaries(summarizeDeps, {
          book, chapters, cutoff: to, fromIdx: from, model, signal,
          upgradeStale: summaryMode,
          fillMissing: autoOn,
          arcs: false,
          background: () => background,
          cached: summaryByIdx,
          onSummary: (r) => summaryByIdx.set(r.idx, r),
          onProgress: (d, t) => {
            batchSummaryTotal = Math.min(t, batchLen);
            batchSummaryDone = Math.min(d, batchSummaryTotal);
            summarizedChapters = Math.max(summarizedChapters, to + 1 - t + d);
            onProgress?.(d, t, 'summarize', { done: Math.min(summarizedChapters, totalChapters), total: totalChapters, ratio: ratioNow() });
          },
        });
      }
      throwIfCancelled();

      const codexBlocks: CodexBlock[] = batch.map((idxs) => ({
        items: idxs.map((idx) => ({ idx, summary: summaryByIdx.get(idx)?.summary ?? '' })),
      }));

      // 批内提前存：3 路并发，块不一定按顺序做完，只有「从头数起连续做完」的那几块才能算数
      //（coveredUptoIdx 不许跳过没做的章）。存的是 base + 这几块合并后的一份快照，本批正在跑的
      // 请求看到的名册不变；整批做完仍然是 base + 全部块一次合并，和以前一样。
      const base = codex;
      const got: (CodexBlockResult | undefined)[] = new Array(batch.length);
      let savedPrefix = 0;
      let open = true;
      let saveChain: Promise<void> = Promise.resolve();
      const saveContiguous = () => {
        if (!open) return; // 本批已经收场（出错后其余请求才陆续回来）：不在锁外再写
        let n = savedPrefix;
        while (n < batch.length && got[n]) n += 1;
        if (n === savedPrefix || n === batch.length) return; // 整批做完由下面统一存
        savedPrefix = n;
        const prefix = got.slice(0, n) as CodexBlockResult[];
        const snapshot = withMissed(mergeCodex(base, prefix), prefix.flatMap((r) => r.missedIdx ?? []));
        const upto = Math.max(coveredUptoIdx, ...batch[n - 1]);
        // 提前存失败不要紧：整批做完那次还会存，真有问题在那里报。
        saveChain = saveChain.then(() => put(snapshot, upto)).catch(() => undefined);
      };

      let results: CodexBlockResult[];
      try {
        results = await extractCodex(
          { chat: deps.chat },
          {
            blocks: codexBlocks,
            roster: rosterFrom(codex),
            signal,
            onBlock: (i, r) => {
              got[i] = r;
              doneChapters += batch[i].length;
              batchExtracted += batch[i].length;
              saveContiguous();
            },
            onProgress: (d) => onProgress?.(doneBlocks + d, blocks.length, 'extract', chapterProgress()),
          },
        );
      } catch (e) {
        // 停下 / 出错：已经连续做完的块等它存完再退出，下次从那里接着来。
        open = false;
        await saveChain;
        throw e;
      }
      open = false;
      await saveChain;
      codex = plain(mergeCodex(codex, results));
      for (const r of results) for (const i of r.missedIdx ?? []) missed.add(i);
      doneBlocks += batch.length;
      settledChapters += batchLen;
      batchLen = 0;
      batchSummaryTotal = 0;
      batchSummaryDone = 0;
      batchExtracted = 0;
      onProgress?.(doneBlocks, blocks.length, 'extract', chapterProgress());

      // 这一批已经全部做完：先存再看要不要停，别把做好的丢掉。
      await persist(Math.max(coveredUptoIdx, ...batchIdx));
    }

    return finish();
  });
}
