/**
 * 增量 7 Task 5: 问书的查询感知检索。扩词（LLM）+ 章小结关键词打分（纯）+
 * 防剧透抽段（只读候选章、只碰 ≤cutoff）。不复用 searchBook（它扫全书含未读章）。
 *
 * 打磨（2026-12）：所有排序都按「词的稀有度」加权。真调时发现，按「命中几个词」排，
 * 主角的名字到处都是，会把名额全占掉，问一个只出场过一次的人反而检索不到。
 */

import type { FileGateway } from '../import/importBook';
import type { BookRecord, ChapterRecord, SummaryRecord } from '../import/repository';
import { splitBlocks } from '../reader/blocks';
import { readChapterText } from '../reader/readChapter';
import { makeSearchSnippet } from '../reader/search';
import type { ChatMessage } from './client';
import type { SummarizeFn } from './summarize';

const EXTRACT_SYS =
  '从问题中提取用于检索的关键词与人名/别名，只输出词，用逗号分隔，不要解释。' +
  '优先专有名词（人名、别名、地名、门派、物品、功法、事件名）；不要输出「主角」「关系」「后来」这类到处都有的泛词。' +
  '如果问题里有「他/她/那个人/这件事」之类的指代，请结合【上一轮对话】把指代的名字写出来。';

/** 追问时给扩词用的上一轮问答（让「那他后来呢」能检索到具体的人）。 */
export interface QueryHistoryTurn {
  question: string;
  answer: string;
}

/** 宽松解析 LLM 扩词输出：去序号前缀、去纯数字、去空、去重、cap。 */
function parseTerms(raw: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const rawPiece of raw.split(/[，,、\n]+/)) {
    const piece = rawPiece.trim().replace(/^\d+[.、)．）]+\s*/, '').trim();
    if (!piece || /^\d+$/.test(piece)) continue;
    if (!seen.has(piece)) {
      seen.add(piece);
      out.push(piece);
    }
  }
  return out.slice(0, 12);
}

/** 本地粗切（扩词失败/空时的回退）。 */
function localTokens(question: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const t of question.split(/[\s，。？、,?.!]+/)) {
    const w = t.trim();
    if (w && !seen.has(w)) {
      seen.add(w);
      out.push(w);
    }
  }
  return out.slice(0, 12);
}

/** 1 次廉价调用把问题扩成关键词+人名/别名；失败/空则回退本地切词。 */
export async function extractQueryTerms(
  deps: { chat: SummarizeFn },
  question: string,
  signal?: AbortSignal,
  previous?: QueryHistoryTurn | null,
): Promise<string[]> {
  const user = previous
    ? `【上一轮对话】\n读者：${previous.question}\n助手：${previous.answer.slice(0, 400)}\n\n【问题】${question}`
    : question;
  const messages: ChatMessage[] = [
    { role: 'system', content: EXTRACT_SYS },
    { role: 'user', content: user },
  ];
  try {
    const raw = await deps.chat(messages, signal);
    const parsed = parseTerms(raw ?? '');
    return parsed.length > 0 ? parsed : localTokens(question);
  } catch {
    return localTokens(question);
  }
}

/**
 * 稀有度权重：一个词命中的单位（章小结 / 原文段）越少，越能把相关内容和无关内容分开。
 * df=1 → 0.91，df=10 → 0.40，df=1000 → 0.14。主角名这种到处都有的词几乎不加分。
 */
export function rarityWeight(df: number): number {
  return 1 / Math.log(2 + Math.max(0, df));
}

/** 去空、去重（保持顺序）。 */
function cleanTerms(terms: string[]): string[] {
  return Array.from(new Set(terms.map((t) => (t ?? '').trim()).filter(Boolean)));
}

/**
 * 对已缓存章小结（level 0）打分，降序，只留命中的。
 * 分数 = Σ（该词在小结里出现次数的对数饱和 × 该词的稀有度权重），稀有度按「有多少篇小结提到它」算。
 */
export function scoreChapterSummaries(
  summaries: SummaryRecord[],
  terms: string[],
): { idx: number; score: number }[] {
  const clean = cleanTerms(terms);
  const chapters = summaries.filter((s) => s.level === 0);
  const counts = chapters.map((s) =>
    clean.map((t) => {
      let n = 0;
      let from = 0;
      for (;;) {
        const at = s.summary.indexOf(t, from);
        if (at === -1) break;
        n += 1;
        from = at + t.length;
      }
      return n;
    }),
  );
  const weights = clean.map((_, ti) => rarityWeight(counts.reduce((df, row) => df + (row[ti] > 0 ? 1 : 0), 0)));
  // 次数做对数饱和：一篇小结里把主角名提四遍，不该比「提到了那个稀有名字」更相关。
  const tf = (n: number) => (n > 0 ? 1 + Math.log(n) : 0);
  return chapters
    .map((s, si) => ({ idx: s.idx, score: counts[si].reduce((sum, n, ti) => sum + tf(n) * weights[ti], 0) }))
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score || a.idx - b.idx);
}

export interface RetrievedPassage {
  chapterIdx: number;
  blockIndex: number;
  text: string;
}

/** 一个命中段：原文 + 它命中了哪些检索词。 */
interface Candidate {
  chapterIdx: number;
  blockIndex: number;
  block: string;
  hits: string[];
}

/** 把选中的段落裁成片段：以它命中的最稀有的那个词为中心。按章节顺序输出。 */
function toPassages<T extends Candidate>(
  picked: T[],
  dfOf: (term: string) => number,
): (RetrievedPassage & { score: number })[] {
  return picked
    .slice()
    .sort((a, b) => a.chapterIdx - b.chapterIdx || a.blockIndex - b.blockIndex)
    .map((c) => {
      const rarest = c.hits.reduce((best, t) => (dfOf(t) < dfOf(best) ? t : best), c.hits[0]);
      return {
        chapterIdx: c.chapterIdx,
        blockIndex: c.blockIndex,
        text: makeSearchSnippet(c.block, rarest, { before: 80, after: 200 }),
        score: c.hits.reduce((sum, t) => sum + rarityWeight(dfOf(t)), 0),
      };
    });
}

/**
 * 只对候选章（先过滤到 idx ≤ cutoff，防剧透）读原文、抽含任一 term 的正文段，
 * 用 makeSearchSnippet 大窗口裁剪。绝不读 idx > cutoff 的章。I/O 有界（≤ 候选数）。
 * 段落多于 maxBlocks 时按稀有度加权的分数取前几名（稀有度在候选章范围内统计）。
 */
export async function retrieveRelevantPassages(
  deps: { fs: FileGateway },
  params: {
    book: BookRecord;
    chapters: ChapterRecord[];
    candidateIdx: number[];
    terms: string[];
    cutoff: number;
    maxBlocks?: number;
  },
): Promise<RetrievedPassage[]> {
  const { fs } = deps;
  const { book, chapters, candidateIdx, cutoff, maxBlocks = 12 } = params;
  const terms = cleanTerms(params.terms);
  const safe = candidateIdx.filter((i) => i <= cutoff); // 防剧透硬边界
  if (terms.length === 0) return [];

  const df = new Map<string, number>();
  const found: Candidate[] = [];
  for (const i of safe) {
    const chapter = chapters.find((c) => c.index === i);
    if (!chapter) continue;
    const raw = await readChapterText(fs, book.normalizedPath, chapter); // i ≤ cutoff → spoiler-safe
    const blocks = splitBlocks(raw);
    // 从 block1 起（跳过标题块 0）
    for (let bi = 1; bi < blocks.length; bi++) {
      const hits = terms.filter((t) => blocks[bi].includes(t));
      if (hits.length === 0) continue;
      for (const t of hits) df.set(t, (df.get(t) ?? 0) + 1);
      found.push({ chapterIdx: i, blockIndex: bi, block: blocks[bi], hits });
    }
  }
  const dfOf = (t: string) => df.get(t) ?? 0;
  const scoreOf = (c: Candidate) => c.hits.reduce((sum, t) => sum + rarityWeight(dfOf(t)), 0);
  const picked = found
    .map((c, order) => ({ c, order, score: scoreOf(c) }))
    .sort((a, b) => b.score - a.score || a.order - b.order)
    .slice(0, maxBlocks)
    .map((x) => x.c);
  return toPassages(picked, dfOf).map(({ chapterIdx, blockIndex, text }) => ({ chapterIdx, blockIndex, text }));
}

export interface ScannedPassage extends RetrievedPassage {
  /** 稀有度加权后的相关度（越大越相关）。 */
  score: number;
}

/** 每个检索词额外保留的「最早出现」的段数——人物、设定初次登场的那段往往最能回答「这是谁 / 这是什么」。 */
const KEEP_EARLIEST = 3;

/**
 * 不依赖摘要的原文检索：从 cutoff 往回逐章读「已读」原文，找含检索词的段落。
 *
 * 为什么需要它：章小结要先花一轮模型调用才有；一本已经读到几百章、却从没整理过的长篇，
 * 不该让读者先等全书整理完才能问「墨大夫是谁」。这条路只读本地文件，立刻可用。
 *
 * 防剧透：只读 idx ≤ cutoff 的章（循环上界就是 cutoff，另有逐条断言兜底）。
 * 有界：最多扫 maxChapters 章、最多花 budgetMs 毫秒（15–20MB 的长篇不会卡住提问）；
 * 从最近读过的章往回扫，所以预算不够时丢的是最久远的部分。内存也有界：每个词只留
 * 最近的 maxBlocks 段 + 最早的几段，不会把整本已读原文攥在手里。
 *
 * 选段（都按稀有度加权）：
 *  1. 先保证每个检索词至少有一段——从最稀有的词开始，各取它分数最高的一段
 *     （同分取最早的：初次登场）。这样只出现过一次的人不会被主角的名字挤掉；
 *  2. 剩下的名额按分数从高到低补，同分取更近的章。
 * 输出按章节顺序。
 */
export async function scanReadPassages(
  deps: { fs: FileGateway; now?: () => number },
  params: {
    book: BookRecord;
    chapters: ChapterRecord[];
    terms: string[];
    cutoff: number;
    /** 已经由别的途径取过原文的章，跳过不重复读。 */
    skipIdx?: Iterable<number>;
    maxBlocks?: number;
    maxChapters?: number;
    budgetMs?: number;
    signal?: AbortSignal;
  },
): Promise<{ passages: ScannedPassage[]; scannedChapters: number; exhausted: boolean }> {
  const { fs } = deps;
  const now = deps.now ?? Date.now;
  const { book, chapters, cutoff, maxBlocks = 12, maxChapters = 4000, budgetMs = 2500, signal } = params;
  // 单字词在原文里到处都是，只会带来噪音。
  const terms = cleanTerms(params.terms).filter((t) => t.length >= 2);
  const skip = new Set(params.skipIdx ?? []);
  const last = Math.min(cutoff, chapters.length - 1);
  if (terms.length === 0 || last < 0 || maxBlocks <= 0) return { passages: [], scannedChapters: 0, exhausted: true };

  const perTerm = new Map<string, { df: number; recent: Candidate[]; earliest: Candidate[] }>();
  for (const t of terms) perTerm.set(t, { df: 0, recent: [], earliest: [] });

  const started = now();
  let scanned = 0;
  let exhausted = true;
  for (let i = last; i >= 0; i--) {
    if (signal?.aborted) break;
    if (scanned >= maxChapters || now() - started > budgetMs) {
      exhausted = false;
      break;
    }
    if (skip.has(i)) continue;
    const chapter = chapters[i];
    if (!chapter || chapter.index > cutoff) continue; // 防剧透兜底
    const raw = await readChapterText(fs, book.normalizedPath, chapter); // i ≤ cutoff → spoiler-safe
    scanned += 1;
    // 先整章粗筛：一个词都不含就不用切段。
    if (!terms.some((t) => raw.includes(t))) continue;
    const blocks = splitBlocks(raw);
    // 章内倒着走：整体就是严格的「从新到旧」，recent 先装满的一定是最近的，earliest 最后留下的一定是最早的。
    for (let bi = blocks.length - 1; bi >= 1; bi--) {
      const hits = terms.filter((t) => blocks[bi].includes(t));
      if (hits.length === 0) continue;
      const cand: Candidate = { chapterIdx: chapter.index, blockIndex: bi, block: blocks[bi], hits };
      for (const t of hits) {
        const st = perTerm.get(t)!;
        st.df += 1;
        if (st.recent.length < maxBlocks) st.recent.push(cand);
        else {
          st.earliest.push(cand);
          if (st.earliest.length > KEEP_EARLIEST) st.earliest.shift();
        }
      }
    }
  }

  const dfOf = (t: string) => perTerm.get(t)?.df ?? 0;
  const scoreOf = (c: Candidate) => c.hits.reduce((sum, t) => sum + rarityWeight(dfOf(t)), 0);
  const older = (a: Candidate, b: Candidate) => a.chapterIdx - b.chapterIdx || a.blockIndex - b.blockIndex;

  const picked = new Set<Candidate>();
  // 1) 每个词保底一段，稀有的词先挑。
  const byRarity = terms.filter((t) => dfOf(t) > 0).sort((a, b) => dfOf(a) - dfOf(b));
  for (const t of byRarity) {
    if (picked.size >= maxBlocks) break;
    const st = perTerm.get(t)!;
    const pool = [...st.recent, ...st.earliest];
    if (pool.some((c) => picked.has(c))) continue; // 这个词已经被别的词选中的段落覆盖了
    const best = pool.reduce((a, b) => (scoreOf(b) > scoreOf(a) || (scoreOf(b) === scoreOf(a) && older(b, a) < 0) ? b : a));
    picked.add(best);
  }
  // 2) 余下名额按分数补，同分取更近的。
  const rest = new Set<Candidate>();
  for (const st of perTerm.values()) for (const c of [...st.recent, ...st.earliest]) if (!picked.has(c)) rest.add(c);
  const ranked = [...rest].sort((a, b) => scoreOf(b) - scoreOf(a) || older(b, a));
  for (const c of ranked) {
    if (picked.size >= maxBlocks) break;
    picked.add(c);
  }

  const passages = toPassages([...picked].filter((c) => c.chapterIdx <= cutoff), dfOf);
  return { passages, scannedChapters: scanned, exhausted };
}
