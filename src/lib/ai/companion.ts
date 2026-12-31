/**
 * 增量 5: 伴读 prompt 构造（纯）+ buildReadContext / buildAskContext 编排（防剧透地拼上下文）。
 *
 * 打磨（2026-12）：
 *  - 问书变成多轮对话：askBookMessages 可带最近几轮问答；回答用〔N〕标出依据的章节序号，
 *    界面把它渲染成可点的出处。
 *  - 长篇不再「先整理完全书才能问」：已读章节缺的小结很多时，只同步补最近一小段
 *    （ASK_BACKFILL_LIMIT），其余靠 scanReadPassages 直接检索已读原文；返回 coverage 告诉
 *    界面这次回答的依据是否完整，由读者自己决定要不要整理全书。
 */

import type { BookRecord, BookRepository, ChapterRecord } from '../import/repository';
import type { FileGateway } from '../import/importBook';
import { splitBlocks } from '../reader/blocks';
import { readChapterText } from '../reader/readChapter';
import type { ChatMessage } from './client';
import { CONTEXT_BUDGET, selectContext } from './context';
import {
  extractQueryTerms,
  retrieveRelevantPassages,
  scanReadPassages,
  scoreChapterSummaries,
  type QueryHistoryTurn,
} from './retrieval';
import { ARC_SIZE, ensureSummaries, isPlaceholderSummary, type SummarizeFn, type SummaryFallback } from './summarize';

export type AiMode = 'recap' | 'ask' | 'character';

const SPOILER_RULE =
  '下面【已读内容】是读者到目前为止读过的部分（更早章节的要点小结 + 当前章已读原文）。' +
  '只能依据【已读内容】作答，绝不能透露或推测读者尚未读到的后续情节。' +
  '若【已读内容】不足以回答，就直说「目前读到的部分还没有相关内容」。用简洁中文。';

/** 问书回答的写法要求：先结论、标出处、只用两种轻格式（界面只渲染这两种）。 */
function answerStyle(currentChapterNo: number | undefined): string {
  return (
    '\n回答要求：' +
    '1) 先直接回答，再补必要的依据；像熟悉这本书的朋友在聊天，简洁自然，不客套、不复述问题。' +
    '2) 【已读内容】里的「第N章」是章节序号。凡是依据了某一章，就在那句话末尾用〔N〕标出，' +
    '例如「他拜入了七玄门〔3〕」，可连标〔3〕〔15〕；正文里不要另外写「第N章」「根据原文」这类话。' +
    (currentChapterNo != null ? `依据来自【当前章·已读】时标〔${currentChapterNo}〕。` : '') +
    '3) 格式只用两种：**加粗**标出重点人名或结论、「- 」开头的列表；不要用标题、表格、代码块。' +
    '4) 一般三到六句话；需要梳理时间线或多人关系时可以更长，并用列表。'
  );
}

export interface AskHistoryTurn {
  question: string;
  answer: string;
}

export interface AskMessageOptions {
  bookTitle?: string;
  /** 当前正在读的章的序号（idx + 1），用于引用当前章已读原文。 */
  currentChapterNo?: number;
  /** 最近几轮问答（旧 → 新）。只带问题和回答本身，不带当时的上下文。 */
  history?: AskHistoryTurn[];
}

/** 带进请求的历史轮数 / 每条回答的截断长度——够接住追问，又不挤占已读内容的预算。 */
export const ASK_HISTORY_TURNS = 3;
const HISTORY_ANSWER_CHARS = 600;

export function askBookMessages(context: string, question: string, opts: AskMessageOptions = {}): ChatMessage[] {
  const title = opts.bookTitle ? `《${opts.bookTitle}》` : '这本小说';
  const history = (opts.history ?? []).slice(-ASK_HISTORY_TURNS);
  const messages: ChatMessage[] = [
    {
      role: 'system',
      content: `你是读者的「已读伴读」助手，陪读者聊正在读的${title}。${SPOILER_RULE}${answerStyle(opts.currentChapterNo)}`,
    },
  ];
  for (const h of history) {
    messages.push({ role: 'user', content: h.question });
    messages.push({ role: 'assistant', content: h.answer.slice(0, HISTORY_ANSWER_CHARS) });
  }
  messages.push({ role: 'user', content: `【已读内容】\n${context}\n\n【问题】${question}` });
  return messages;
}

export function storySoFarMessages(context: string): ChatMessage[] {
  return [
    {
      role: 'system',
      content:
        `你是「剧情回顾」助手。请根据【已读内容】写一段到当前进度为止的「前情提要」，${SPOILER_RULE} 控制在 200–400 字。` +
        '按时间顺序写成两三个自然段，重点人名可以用**加粗**；不要用标题、列表、表格，也不要标章节序号。',
    },
    { role: 'user', content: `【已读内容】\n${context}` },
  ];
}

export function characterMessages(context: string, name: string): ChatMessage[] {
  return [
    {
      role: 'system',
      content: `你是「人物档案」助手。请介绍读者指定的人物：他是谁、目前为止做过什么、与谁是什么关系。${SPOILER_RULE} 若还没出现，就说「目前读到的部分还没出现这个人物」。`,
    },
    { role: 'user', content: `【已读内容】\n${context}\n\n【人物】${name}` },
  ];
}

// ───────────────────────────── 小结保底（有上限） ─────────────────────────────

/** 已读章节里缺的小结不超过这个数，就顺手一次补齐（等待可接受）。 */
export const FULL_BACKFILL_THRESHOLD = 30;
/** 缺得更多时，一次提问最多只同步补最近这么多章，其余靠原文检索。 */
export const ASK_BACKFILL_LIMIT = 12;

export type SummaryCoverage = 'full' | 'partial';

export interface CoverageInfo {
  /** full = 已读章节的小结齐了；partial = 只有一部分（回答主要靠原文检索 + 最近几章）。 */
  coverage: SummaryCoverage;
  /** 还有多少章已读内容没有小结（partial 时 > 0）。 */
  missingChapters: number;
}

/** 已读范围 [0..cutoff] 里还有多少章没有任何版本的小结。只读库，不调模型。 */
export async function countMissingSummaries(
  repo: BookRepository,
  bookId: string,
  chapterCount: number,
  cutoff: number,
): Promise<number> {
  const last = Math.min(cutoff, chapterCount - 1);
  if (last < 0) return 0;
  const cached = await repo.listSummaries(bookId, 0, last);
  const have = new Set<number>();
  for (const s of cached) if (s.idx >= 0 && s.idx <= last) have.add(s.idx);
  return last + 1 - have.size;
}

/**
 * 小结保底，带上限：
 *  - backfill='all'：补齐全部已读章（读者明确点了「整理全部」）。
 *  - backfill='auto'（默认）：缺口小就补齐；缺口大只补最近 ASK_BACKFILL_LIMIT 章，
 *    不建弧（窗口式回填看不到完整章节范围）。
 * 一律 upgradeStale=false：旧版本小结照用，绝不在一次提问里重刷全书。
 */
async function ensureSummariesBounded(
  deps: { chat: SummarizeFn; fs: FileGateway; repo: BookRepository; fallback?: SummaryFallback },
  p: {
    book: BookRecord;
    chapters: ChapterRecord[];
    cutoff: number;
    model: string;
    backfill?: 'auto' | 'all';
    signal?: AbortSignal;
    onProgress?: (done: number, total: number) => void;
  },
): Promise<CoverageInfo> {
  const { book, chapters, cutoff, model, signal, onProgress } = p;
  if (cutoff < 0) return { coverage: 'full', missingChapters: 0 };
  const missingBefore = await countMissingSummaries(deps.repo, book.id, chapters.length, cutoff);
  const all = p.backfill === 'all' || missingBefore <= FULL_BACKFILL_THRESHOLD;
  if (all) {
    await ensureSummaries(deps, { book, chapters, cutoff, model, signal, onProgress, upgradeStale: false });
    return { coverage: 'full', missingChapters: 0 };
  }
  const fromIdx = Math.max(0, cutoff - ASK_BACKFILL_LIMIT + 1);
  await ensureSummaries(deps, { book, chapters, cutoff, model, signal, onProgress, upgradeStale: false, fromIdx });
  const missingAfter = await countMissingSummaries(deps.repo, book.id, chapters.length, cutoff);
  return { coverage: missingAfter > 0 ? 'partial' : 'full', missingChapters: missingAfter };
}

/** 读者点「整理全部已读章节」：补齐全部小结 + 弧小结。可中断、可续（已完成的章已落库）。 */
export async function backfillAllSummaries(
  deps: { chat: SummarizeFn; fs: FileGateway; repo: BookRepository; fallback?: SummaryFallback },
  p: {
    book: BookRecord;
    chapters: ChapterRecord[];
    currentChapterIndex: number;
    model: string;
    signal?: AbortSignal;
    onProgress?: (done: number, total: number) => void;
  },
): Promise<void> {
  await ensureSummariesBounded(deps, {
    book: p.book,
    chapters: p.chapters,
    cutoff: p.currentChapterIndex - 1,
    model: p.model,
    backfill: 'all',
    signal: p.signal,
    onProgress: p.onProgress,
  });
}

// ───────────────────────────── 上下文编排 ─────────────────────────────

export interface BuildContextParams {
  book: BookRecord;
  chapters: ChapterRecord[];
  currentChapterIndex: number;
  currentBlockIndex: number;
  model: string;
  /** 'auto'（默认）= 缺口大时只补最近一小段；'all' = 补齐全部。 */
  backfill?: 'auto' | 'all';
  signal?: AbortSignal;
  onProgress?: (done: number, total: number) => void;
}

export interface BuiltContext extends CoverageInfo {
  contextText: string;
  includedChapterIdx: number[];
}

/** 当前章「读到的位置为止」的原文（防剧透：只切到已读段）。 */
async function readCurrentChapterSoFar(
  fs: FileGateway,
  book: BookRecord,
  chapters: ChapterRecord[],
  currentChapterIndex: number,
  currentBlockIndex: number,
): Promise<string> {
  if (currentChapterIndex < 0 || currentChapterIndex >= chapters.length) return '';
  const raw = await readChapterText(fs, book.normalizedPath, chapters[currentChapterIndex]);
  return splitBlocks(raw).slice(0, currentBlockIndex + 1).join('\n');
}

export async function buildReadContext(
  deps: { chat: SummarizeFn; fs: FileGateway; repo: BookRepository; fallback?: SummaryFallback },
  params: BuildContextParams,
): Promise<BuiltContext> {
  const { chat, fs, repo } = deps;
  const { book, chapters, currentChapterIndex, currentBlockIndex, model, signal, onProgress } = params;
  const cutoff = currentChapterIndex - 1;

  // 保底但有上限，且 upgradeStale=false：旧版本摘要照用、只补真缺，绝不在一次
  // 回顾/人物调用里同步重刷全书（与 buildAskContext 一致的版本容忍迁移）。
  const cov = await ensureSummariesBounded(
    { chat, fs, repo, fallback: deps.fallback },
    { book, chapters, cutoff, model, backfill: params.backfill, signal, onProgress },
  );

  // 占位（没整理出来的章 / 弧）不是内容，不进上下文。
  const chapterSummaries = (await repo.listSummaries(book.id, 0, cutoff)).filter((s) => !isPlaceholderSummary(s));
  const lastArc = Math.floor((cutoff + 1) / ARC_SIZE) - 1;
  const arcSummaries = (await repo.listSummaries(book.id, 1, lastArc)).filter((s) => !isPlaceholderSummary(s));

  const currentChapterText = await readCurrentChapterSoFar(fs, book, chapters, currentChapterIndex, currentBlockIndex);

  const { contextText, includedChapterIdx } = selectContext({
    arcSummaries,
    chapterSummaries,
    currentChapterText,
    cutoff,
  });
  return { contextText, includedChapterIdx, ...cov };
}

/** 检索段的子预算（字符数）；从 CONTEXT_BUDGET 里先扣这部分，剩余给 selectContext。 */
const PASSAGE_BUDGET = 8000;
/** 检索段总数上限（小结命中章抽段 + 原文扫描合计）。 */
const MAX_PASSAGES = 16;

export interface BuildAskContextParams extends BuildContextParams {
  question: string;
  /** 上一轮问答，帮扩词把「他/后来」这类指代还原成具体名字。 */
  previous?: QueryHistoryTurn | null;
  /** 进入「在已读原文里找依据」阶段时回调（界面据此换提示语）。 */
  onSearchStart?: () => void;
  /** 原文扫描的时间预算（毫秒）；测试可调小/调大。 */
  scanBudgetMs?: number;
}

/**
 * 增量 7 Task 6a: 问书的查询感知编排。在 buildReadContext 的防剧透基座（章/弧小结 +
 * 当前章已读原文）之上，先用 extractQueryTerms 扩词，再从两条路取相关原文段拼在最前面：
 *  a) 对已缓存章小结打分选出候选章，retrieveRelevantPassages 只在候选章里抽段；
 *  b) scanReadPassages 直接扫已读原文（不依赖小结，没整理过的长篇也能立刻答具体问题）。
 * 两条路都只碰 idx ≤ cutoff。
 */
export async function buildAskContext(
  deps: { chat: SummarizeFn; fs: FileGateway; repo: BookRepository; fallback?: SummaryFallback },
  params: BuildAskContextParams,
): Promise<BuiltContext> {
  const { chat, fs, repo } = deps;
  const { book, chapters, currentChapterIndex, currentBlockIndex, model, question, signal, onProgress } = params;
  const cutoff = currentChapterIndex - 1;

  // 1) 小结保底（有上限）：缺口小就补齐，缺口大只补最近一小段——绝不重刷已缓存的旧版本小结。
  const cov = await ensureSummariesBounded(
    { chat, fs, repo, fallback: deps.fallback },
    { book, chapters, cutoff, model, backfill: params.backfill, signal, onProgress },
  );

  params.onSearchStart?.();

  // 2) query-aware term extraction (1 cheap LLM call, falls back to local tokens).
  const terms = await extractQueryTerms({ chat }, question, signal, params.previous ?? null);

  // 3) cached summaries, hard-clamped to ≤ cutoff (defense in depth on top of the
  // repo's own uptoIdx contract).
  const chapterSummaries = (await repo.listSummaries(book.id, 0, cutoff)).filter((s) => s.idx <= cutoff && !isPlaceholderSummary(s));
  const lastArc = Math.floor((cutoff + 1) / ARC_SIZE) - 1;
  const arcSummaries = (await repo.listSummaries(book.id, 1, lastArc)).filter((s) => !isPlaceholderSummary(s));

  // 4) rank candidate chapters by keyword hits in their cached summaries, top 10.
  const ranked = scoreChapterSummaries(chapterSummaries, terms).slice(0, 10);
  const candidateIdx = ranked.map((r) => r.idx).filter((i) => i <= cutoff);

  // 5a) pull relevant original-text passages from those candidates only (spoiler-safe:
  // retrieveRelevantPassages itself never reads past cutoff).
  const fromSummaries = await retrieveRelevantPassages(
    { fs },
    { book, chapters, candidateIdx, terms, cutoff, maxBlocks: 12 },
  );

  // 5b) 直接扫已读原文补足（跳过 5a 已经读过的章）。小结齐全且 5a 已经取够时不必再扫。
  let passages: { chapterIdx: number; blockIndex: number; text: string }[] = fromSummaries;
  if (cov.coverage === 'partial' || fromSummaries.length < 6) {
    const scan = await scanReadPassages(
      { fs },
      {
        book,
        chapters,
        terms,
        cutoff,
        skipIdx: candidateIdx,
        maxBlocks: MAX_PASSAGES - Math.min(fromSummaries.length, MAX_PASSAGES - 4),
        budgetMs: params.scanBudgetMs,
        signal,
      },
    );
    passages = [...fromSummaries, ...scan.passages].sort(
      (a, b) => a.chapterIdx - b.chapterIdx || a.blockIndex - b.blockIndex,
    );
  }

  // 6) assemble the retrieved-passage block, capped at its own sub-budget.
  let used = 0;
  const passLines: string[] = [];
  const passageChapters: number[] = [];
  for (const p of passages.slice(0, MAX_PASSAGES)) {
    if (p.chapterIdx > cutoff) continue; // defense-in-depth, mirrors the retrievers' own guards
    const line = `【相关原文·第${p.chapterIdx + 1}章】${p.text}`;
    if (used + line.length + 1 > PASSAGE_BUDGET) break;
    passLines.push(line);
    passageChapters.push(p.chapterIdx);
    used += line.length + 1;
  }

  // 7) current chapter's read-so-far text (same slicing rule as buildReadContext).
  const currentChapterText = await readCurrentChapterSoFar(fs, book, chapters, currentChapterIndex, currentBlockIndex);

  // 8) reuse selectContext for the summary/current-chapter backbone, with the
  // remaining budget after the retrieved passages.
  const sel = selectContext({
    arcSummaries,
    chapterSummaries,
    currentChapterText,
    cutoff,
    budgetChars: CONTEXT_BUDGET - used,
  });

  const contextText = [passLines.join('\n'), sel.contextText].filter(Boolean).join('\n\n');
  const includedChapterIdx = Array.from(new Set([...passageChapters, ...sel.includedChapterIdx])).filter(
    (i) => i <= cutoff,
  );

  return { contextText, includedChapterIdx, ...cov };
}
