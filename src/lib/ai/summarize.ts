/**
 * 增量 5: 章/弧小结 map-reduce。防剧透不变量：只小结 0..cutoff（读完的章），
 * 绝不读 index >= cur 的章。注入 chat/fs/repo 可测。有界并发、可中断、增量落库。
 */

import type { FileGateway } from '../import/importBook';
import type { BookRecord, BookRepository, ChapterRecord, SummaryRecord } from '../import/repository';
import { readChapterText } from '../reader/readChapter';
import { AiError, type ChatMessage } from './client';
import { storedSummaryBackground, type SummaryBackgroundFn } from './summaryBackground';

/**
 * v3（2026-12-30，审计第一轮）：「关系变化」挪到事件前面（原来排在后面，最容易被截断砍掉）；
 * 明说戏称 / 内心话 / 设想 / 原著里的事 / 作者的话不算事实；拿不准指谁就照原文叫法写；
 * 可以带几行「已知人物」背景（见 summaryBackground.ts）。输出上限也从 700 提到 1200（ReaderScreen；同日第三轮再提到 1600）。
 */
export const SUMMARY_PROMPT_VERSION = 'v3';
export const ARC_SIZE = 25;

/**
 * 长章分段（F9，2026-12-30）：并章的超长章（无职索引 303 约 3.3 万字）一次只有 450 字的份额，
 * 小结写到一半就停（停在斩首之前）。超过约 1.2 万字的章按段落切开，每段各做一份小结再拼起来。
 * 只有长章用 `v3s` 这个版本标记：升级后只重做这几章，别的章还是 `v3`，不会全本重做。
 */
export const SUMMARY_LONG_PROMPT_VERSION = 'v3s';
/**
 * 多长算长章：按章节的字节数判（不用读正文就能判断过不过时）。判长章、存版本标记、判过时都只看这一个数，
 * 三处不会对不上。实测无职的长章每字约 2.8 字节（汉字 3 字节，换行、空格、数字 1 字节），3.6 万字节约 1.27 万字：
 * 够切成两段、每段 6000 字以上。无职前 320 章里过线的正好是 216 / 238 / 303 三章（全书 467 章里共 6 章）。
 */
export const LONG_CHAPTER_MIN_BYTES = 36_000;
/** 每段最多这么多字；段数 = ⌈字数 / 8000⌉（至少 2），各段尽量一样长，所以每段大多落在 6000～8000（最短约 5300）。 */
export const SEGMENT_MAX_CHARS = 8000;

export function isLongChapter(chapter: Pick<ChapterRecord, 'byteStart' | 'byteEnd'>): boolean {
  return chapter.byteEnd - chapter.byteStart > LONG_CHAPTER_MIN_BYTES;
}

/** 这一章的小结该是哪个版本标记（长章 `v3s`，其余 `v3`）。 */
export function summaryVersionFor(chapter: Pick<ChapterRecord, 'byteStart' | 'byteEnd'>): string {
  return isLongChapter(chapter) ? SUMMARY_LONG_PROMPT_VERSION : SUMMARY_PROMPT_VERSION;
}

const SENTENCE_END = /[。！？!?…”」』\n]/;

/** 单独一段就超过上限（整章没有换行之类）：退到句末标点切，再不行才硬切。 */
function splitOversized(unit: string, max: number): string[] {
  const out: string[] = [];
  let rest = unit;
  while (rest.length > max) {
    let cut = max;
    for (let i = max; i > max / 2; i--) {
      if (SENTENCE_END.test(rest[i - 1])) {
        cut = i;
        break;
      }
    }
    out.push(rest.slice(0, cut));
    rest = rest.slice(cut);
  }
  if (rest) out.push(rest);
  return out;
}

/**
 * 把长正文按段落（换行）切成几段，不切在句子中间；各段原样拼回去就是原文。
 * 不超过 maxChars 的正文原样返回一段。
 */
export function splitBodyIntoSegments(body: string, maxChars: number = SEGMENT_MAX_CHARS): string[] {
  if (body.length <= maxChars) return [body];
  const units: string[] = [];
  for (const line of body.match(/[^\n]*\n|[^\n]+$/g) ?? []) {
    if (line.length > maxChars) units.push(...splitOversized(line, maxChars));
    else units.push(line);
  }
  const count = Math.max(2, Math.ceil(body.length / maxChars));
  const target = body.length / count;
  const segments: string[] = [];
  let cur = '';
  let consumed = 0;
  for (const u of units) {
    // 到了这一段该收的位置（离目标更近的那一侧），或者再加就超上限：收段。
    const boundary = target * (segments.length + 1);
    const before = consumed;
    const after = consumed + u.length;
    const closeHere =
      cur.length > 0 && (cur.length + u.length > maxChars || (after > boundary && boundary - before <= after - boundary));
    if (closeHere) {
      segments.push(cur);
      cur = '';
    }
    cur += u;
    consumed = after;
  }
  if (cur) segments.push(cur);
  return segments;
}

/**
 * 空章误判兜底（2026-12-30 验证：无职索引 60 有 5865 字正文，小结却是「（本章没有正文）」，320 章里 1 章）。
 * 正文不少于这么多字、小结却只有那一句，就重做一次。
 */
const EMPTY_RETRY_MIN_BODY = 200;
/** 整条小结就是「（本章没有正文）」这一句（容忍括号、空白的出入）；正常小结里顺带提到这几个字不算。 */
function saysNoBody(summary: string): boolean {
  const s = summary.trim();
  return s.length <= 20 && s.includes('本章没有正文');
}

export type SummarizeFn =(messages: ChatMessage[], signal?: AbortSignal) => Promise<string>;

/** background = 「已知人物」几行（只含这一章之前已经揭示的内容）；没有就不带。 */
export function chapterSummaryMessages(
  title: string,
  body: string,
  background?: string,
  /** 长章分段时：这是本章第 k / n 段（k 从 1 起）。 */
  segment?: { k: number; n: number },
): ChatMessage[] {
  const part = segment
    ? `（本章很长，分成 ${segment.n} 段分别小结。下面是本章第 ${segment.k} / ${segment.n} 段的正文，只小结这一段写到的内容。）\n\n`
    : '';
  const known = background
    ? `已知人物（从前面章节整理来的，只用来认人、对称呼；和本章正文不一致时以正文为准，本章没写到的不要抄进小结）：\n${background}\n\n`
    : '';
  return [
    {
      role: 'system',
      content:
        '你是中文小说的摘要助手。请对给定章节输出"事实要点式"小结，要点式列出，逐条覆盖以下几类信息（若某类本章未涉及可跳过）：' +
        '1) 出场人物的身份，以及身世/来历线索——出身、师承、家世、过往经历等任何透露人物背景的细节，哪怕只是一句带过；' +
        '2) 人物之间关系的建立或变化，例如结识、结怨、结盟、师徒、亲缘等；' +
        '3) 本章发生的关键事件及其先后顺序；' +
        '4) 重要设定、物品、地点——功法、法宝、门派、地名、规则等首次出现或获得新信息时须记录；' +
        '5) 看似次要但可能是伏笔的事实——反常的细节、未被解释的暗示、被一带而过但日后可能有用的信息，都要单独列出，不要因为"看似不重要"而省略。' +
        '只陈述章节内已经写明、已经发生的事实，不加评论、不做价值判断、不猜测后文走向、不推断文中未写明的因果关系，全部内容控制在 450 字以内。' +
        '下面几种不算事实，不要当成已经发生的事写进小结（确实要提，就写明它是什么，如「某某开玩笑说……」「某某设想……」）：' +
        '戏称、玩笑话和气话；人物的内心话、猜测、打算；别人的设想或转述的传闻；乔装、冒充时用的假身份；' +
        '主角凭前世记忆或「原著」知道、但本章还没有发生的事；作者的话（感言、求票、加更说明、章末附注）。' +
        '人物关系尤其要小心：亲属、夫妻、师徒这类关系，只有本章原文明写了才记；称呼（哥哥、老师、大小姐、老婆）不等于关系。' +
        '拿不准某个称呼指的是谁，就照原文的叫法写，不要自己换成某个人名，也不要推断他们是什么亲属。' +
        '正文是空的或只有标题时，只输出「（本章没有正文）」，不要照标题编内容。',
    },
    { role: 'user', content: `${known}章节标题：${title}\n\n${part}正文：\n${body}` },
  ];
}

/**
 * 做一章的小结。普通章：一次请求（正文明明够长却说没有正文时重做一次）。
 * 长章（`long`）：按段落切开，每段用同一份提示词各做一份，标上「本章第 k / n 段」拼起来，不再合并一遍。
 * ensureSummaries 和续读回顾（recap.ts）共用，保证同一章不管谁做，做法和版本标记都一致。
 */
export async function summarizeChapterBody(
  chat: SummarizeFn,
  input: { title: string; body: string; background?: string; long: boolean; signal?: AbortSignal },
): Promise<string> {
  const { title, body, background, signal } = input;
  const throwIfCancelled = () => {
    if (signal?.aborted) throw new AiError('cancelled', 'AI 已取消');
  };
  const one = async (text: string, segment?: { k: number; n: number }): Promise<string> => {
    const messages = chapterSummaryMessages(title, text, background, segment);
    let summary = await chat(messages, signal);
    // 正文明明够长却说没有正文：重做一次；再这么说就收下（不无限重试）。
    if (text.trim().length >= EMPTY_RETRY_MIN_BODY && saysNoBody(summary)) {
      throwIfCancelled();
      summary = await chat(messages, signal);
    }
    return summary;
  };
  const segments = input.long ? splitBodyIntoSegments(body) : [body];
  if (segments.length === 1) return one(body);
  const parts: string[] = [];
  for (let k = 0; k < segments.length; k++) {
    throwIfCancelled();
    const summary = await one(segments[k], { k: k + 1, n: segments.length });
    parts.push(`【本章第 ${k + 1} / ${segments.length} 段】\n${summary.trim()}`);
  }
  return parts.join('\n\n');
}

function arcSummaryMessages(summaries: string[]): ChatMessage[] {
  return [
    {
      role: 'system',
      content: '你是中文小说的摘要助手。请把多章的要点小结合并成一段更高层的"弧小结"，保留人物与主线，控制在 400 字内。',
    },
    { role: 'user', content: summaries.map((s, i) => `[${i + 1}] ${s}`).join('\n') },
  ];
}

export interface EnsureSummariesParams {
  book: BookRecord;
  chapters: ChapterRecord[];
  /** inclusive last fully-read chapter index (= currentChapter - 1). */
  cutoff: number;
  model: string;
  concurrency?: number;
  signal?: AbortSignal;
  onProgress?: (done: number, total: number) => void;
  /** Lower bound of the missing-chapter scan (inclusive). Default 0 (full scan). */
  fromIdx?: number;
  /**
   * When false, any cached summary — even one from a different model/promptVersion —
   * counts as "present" and is left alone (only truly-missing chapters are (re)summarized).
   * Default true (existing full-scan/arc behavior).
   */
  upgradeStale?: boolean | 'prompt';
  /**
   * 默认 true。false = 只重做「已经有、但过时了」的小结，缺的不补
   * （关了「自动整理已读章节」时重建图鉴用：不替用户补他没要的章）。
   */
  fillMissing?: boolean;
  /** 第 idx 章用什么「已知人物」背景。不传 = 读这本书已存的图鉴（当前版本才用）。 */
  background?: SummaryBackgroundFn;
  /** 调用方已经一次读好的章小结（level 0，覆盖 [fromIdx..cutoff]）：给了就不再读库。 */
  cached?: ReadonlyMap<number, SummaryRecord>;
  /** 每存下一条章小结就报一次。 */
  onSummary?: (record: SummaryRecord) => void;
  /** 要不要顺带并弧小结。默认：从头扫（fromIdx === 0）才并。 */
  arcs?: boolean;
}

interface Deps {
  chat: SummarizeFn;
  fs: FileGateway;
  repo: BookRepository;
}

export async function runPool<T>(items: T[], concurrency: number, worker: (item: T) => Promise<void>): Promise<void> {
  let next = 0;
  const runners = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (next < items.length) {
      const i = next++;
      await worker(items[i]);
    }
  });
  await Promise.all(runners);
}

export async function ensureSummaries(deps: Deps, params: EnsureSummariesParams): Promise<void> {
  const { chat, fs, repo } = deps;
  const { book, chapters, cutoff, model, concurrency = 4, signal, onProgress } = params;
  const { fromIdx = 0, upgradeStale = true, fillMissing = true } = params;
  if (cutoff < 0) return;

  // true = 模型或提示词版本不一致都算过时；'prompt' = 只看提示词版本（换模型不重做）；false = 有就行。
  // wantVersion：章小结按这一章该有的标记比（长章 v3s，其余 v3）；弧小结一律 v3。
  const isStale = (s: SummaryRecord, wantVersion: string = SUMMARY_PROMPT_VERSION): boolean =>
    upgradeStale === true
      ? s.model !== model || s.promptVersion !== wantVersion
      : upgradeStale === 'prompt'
        ? s.promptVersion !== wantVersion
        : false;

  const throwIfCancelled = () => {
    if (signal?.aborted) throw new AiError('cancelled', 'AI 已取消');
  };

  // 1) which chapters in [fromIdx..cutoff] need a fresh summary?
  // Bulk-fetch once (one native-bridge round-trip) instead of one getSummary()
  // call per chapter — with hundreds/thousands of chapters, the old sequential
  // per-chapter await loop starved the JS thread and froze the app on-device.
  const scanUpto = Math.min(cutoff, chapters.length - 1);
  let cachedByIdx: ReadonlyMap<number, SummaryRecord>;
  if (params.cached) {
    cachedByIdx = params.cached;
  } else {
    const fetched = new Map<number, SummaryRecord>();
    if (scanUpto >= fromIdx) {
      const cachedList = await repo.listSummaries(book.id, 0, scanUpto);
      for (const s of cachedList) fetched.set(s.idx, s);
    }
    cachedByIdx = fetched;
  }
  const missing: number[] = [];
  for (let i = fromIdx; i <= cutoff && i < chapters.length; i++) {
    const cached = cachedByIdx.get(i) ?? null;
    const isMissing = cached ? isStale(cached, summaryVersionFor(chapters[i])) : fillMissing;
    if (isMissing) missing.push(i);
  }

  const total = missing.length;
  let done = 0;
  const background: SummaryBackgroundFn =
    params.background ?? (total > 0 ? await storedSummaryBackground(repo, book.id) : () => undefined);
  await runPool(missing, concurrency, async (i) => {
    throwIfCancelled();
    const text = await readChapterText(fs, book.normalizedPath, chapters[i]); // i <= cutoff < cur → spoiler-safe
    const nl = text.indexOf('\n');
    const title = nl >= 0 ? text.slice(0, nl) : text;
    const body = nl >= 0 ? text.slice(nl + 1) : '';
    const summary = await summarizeChapterBody(chat, {
      title, body, background: background(i), long: isLongChapter(chapters[i]), signal,
    });
    throwIfCancelled();
    const record: SummaryRecord = {
      bookId: book.id, level: 0, idx: i, model, promptVersion: summaryVersionFor(chapters[i]), summary, createdAt: Date.now(),
    };
    await repo.putSummary(record);
    params.onSummary?.(record);
    done += 1;
    onProgress?.(done, total);
  });

  // 2) merge arc summaries for every COMPLETE arc (all its chapters <= cutoff).
  // Only when scanning from the start — a windowed (fromIdx > 0) auto-backfill
  // doesn't have the full chapter range in view, so it must not build arcs.
  if (params.arcs ?? fromIdx === 0) {
    const lastCompleteArc = Math.floor((cutoff + 1) / ARC_SIZE) - 1;
    // Same bulk-fetch-before-loop fix as phase 1 above: on a first-ever run
    // (no arc summaries yet) the old code did one getSummary() per arc PLUS
    // up to ARC_SIZE more getSummary() calls per arc needing a merge — for a
    // 2000-chapter book that's ~80 + ~2000 sequential native-bridge round
    // trips, which froze the app the same way phase 1 used to. Two bulk
    // listSummaries() calls replace all of that with synchronous Map lookups.
    // Must run AFTER phase 1's runPool so it sees chapter summaries phase 1
    // just wrote (fetching earlier would silently produce incomplete arcs).
    const cachedArcByIdx = new Map<number, SummaryRecord>();
    const chapterSummaryByIdx = new Map<number, SummaryRecord>();
    if (lastCompleteArc >= 0) {
      const cachedArcs = await repo.listSummaries(book.id, 1, lastCompleteArc);
      for (const s of cachedArcs) cachedArcByIdx.set(s.idx, s);
      const cachedChapters = await repo.listSummaries(book.id, 0, cutoff);
      for (const s of cachedChapters) chapterSummaryByIdx.set(s.idx, s);
    }
    for (let arc = 0; arc <= lastCompleteArc; arc++) {
      throwIfCancelled();
      const existing = cachedArcByIdx.get(arc) ?? null;
      // upgradeStale=false（全量按需保底路径）：任何已有弧小结都视为可用、不因
      // model/promptVersion 变化重合并——否则版本 bump 后深读用户首次问书会触发
      // cutoff/ARC_SIZE 次弧重合并（一次性但可观），与「版本容忍迁移」承诺相悖。
      if (existing ? !isStale(existing) : !fillMissing) continue;
      const parts: string[] = [];
      for (let c = arc * ARC_SIZE; c < (arc + 1) * ARC_SIZE; c++) {
        const s = chapterSummaryByIdx.get(c);
        if (s) parts.push(s.summary);
      }
      const merged = await chat(arcSummaryMessages(parts), signal);
      throwIfCancelled();
      await repo.putSummary({
        bookId: book.id, level: 1, idx: arc, model, promptVersion: SUMMARY_PROMPT_VERSION, summary: merged, createdAt: Date.now(),
      });
    }
  }
}
