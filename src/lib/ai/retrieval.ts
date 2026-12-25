/**
 * 增量 7 Task 5: 问书的查询感知检索。扩词（LLM）+ 章小结关键词打分（纯）+
 * 防剧透抽段（只读候选章、只碰 ≤cutoff）。不复用 searchBook（它扫全书含未读章）。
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

/** 对已缓存章小结（level 0）按关键词命中次数打分，降序，只留命中的。 */
export function scoreChapterSummaries(
  summaries: SummaryRecord[],
  terms: string[],
): { idx: number; score: number }[] {
  return summaries
    .filter((s) => s.level === 0)
    .map((s) => {
      let score = 0;
      for (const t of terms) {
        if (!t) continue;
        let from = 0;
        for (;;) {
          const at = s.summary.indexOf(t, from);
          if (at === -1) break;
          score += 1;
          from = at + t.length;
        }
      }
      return { idx: s.idx, score };
    })
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score);
}

/**
 * 只对候选章（先过滤到 idx ≤ cutoff，防剧透）读原文、抽含任一 term 的正文段，
 * 用 makeSearchSnippet 大窗口裁剪。绝不读 idx > cutoff 的章。I/O 有界（≤ 候选数）。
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
): Promise<{ chapterIdx: number; blockIndex: number; text: string }[]> {
  const { fs } = deps;
  const { book, chapters, candidateIdx, terms, cutoff, maxBlocks = 12 } = params;
  const safe = candidateIdx.filter((i) => i <= cutoff); // 防剧透硬边界
  const out: { chapterIdx: number; blockIndex: number; text: string }[] = [];

  for (const i of safe) {
    if (out.length >= maxBlocks) break;
    const chapter = chapters.find((c) => c.index === i);
    if (!chapter) continue;
    const raw = await readChapterText(fs, book.normalizedPath, chapter); // i ≤ cutoff → spoiler-safe
    const blocks = splitBlocks(raw);
    // 从 block1 起（跳过标题块 0）
    for (let bi = 1; bi < blocks.length; bi++) {
      const block = blocks[bi];
      const hit = terms.find((t) => t && block.includes(t));
      if (!hit) continue;
      out.push({ chapterIdx: i, blockIndex: bi, text: makeSearchSnippet(block, hit, { before: 80, after: 200 }) });
      if (out.length >= maxBlocks) break;
    }
  }
  return out;
}

export interface ScannedPassage {
  chapterIdx: number;
  blockIndex: number;
  text: string;
  /** 这一段命中了几个不同的检索词（越多越相关）。 */
  score: number;
}

/**
 * 不依赖摘要的原文检索：从 cutoff 往回逐章读「已读」原文，找含检索词的段落。
 *
 * 为什么需要它：章小结要先花一轮模型调用才有；一本已经读到几百章、却从没整理过的长篇，
 * 不该让读者先等全书整理完才能问「墨大夫是谁」。这条路只读本地文件，立刻可用。
 *
 * 防剧透：只读 idx ≤ cutoff 的章（循环上界就是 cutoff，另有逐条断言兜底）。
 * 有界：最多扫 maxChapters 章、最多花 budgetMs 毫秒（15–20MB 的长篇不会卡住提问）；
 * 从最近读过的章往回扫，所以预算不够时丢的是最久远的部分。
 * 选段：按「命中不同检索词的个数」降序，同分取更近的章；输出按章节顺序排。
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
  const terms = Array.from(new Set(params.terms.map((t) => t.trim()).filter((t) => t.length >= 2)));
  const skip = new Set(params.skipIdx ?? []);
  const last = Math.min(cutoff, chapters.length - 1);
  if (terms.length === 0 || last < 0) return { passages: [], scannedChapters: 0, exhausted: true };

  const started = now();
  const found: ScannedPassage[] = [];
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
    for (let bi = 1; bi < blocks.length; bi++) {
      const block = blocks[bi];
      let score = 0;
      let firstHit: string | null = null;
      for (const t of terms) {
        if (block.includes(t)) {
          score += 1;
          if (!firstHit) firstHit = t;
        }
      }
      if (!firstHit) continue;
      found.push({
        chapterIdx: chapter.index,
        blockIndex: bi,
        text: makeSearchSnippet(block, firstHit, { before: 80, after: 200 }),
        score,
      });
    }
  }

  const picked = found
    .sort((a, b) => b.score - a.score || b.chapterIdx - a.chapterIdx || a.blockIndex - b.blockIndex)
    .slice(0, maxBlocks)
    .filter((p) => p.chapterIdx <= cutoff)
    .sort((a, b) => a.chapterIdx - b.chapterIdx || a.blockIndex - b.blockIndex);
  return { passages: picked, scannedChapters: scanned, exhausted };
}
