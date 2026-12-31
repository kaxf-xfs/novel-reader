/**
 * 增量 5: 章/弧小结 map-reduce。防剧透不变量：只小结 0..cutoff（读完的章），
 * 绝不读 index >= cur 的章。注入 chat/fs/repo 可测。有界并发、可中断、增量落库。
 */

import type { FileGateway } from '../import/importBook';
import type { BookRecord, BookRepository, ChapterRecord, SummaryRecord } from '../import/repository';
import { readChapterText } from '../reader/readChapter';
import { FallbackTracker } from './blockedFallback';
import { AiError, isBlockedEmpty, type ChatMessage } from './client';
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

/**
 * 占位（2026-12-30，内容审核挡章兜底）：这一章换了模型、去了背景还是没做出来，先记一条占位，整本接着往下做。
 * 照 `v3s` 的先例用一个专门的版本标记，不改表。规矩：
 *  - 自动整理不重试占位（不然每翻几页就再花一次钱）；用户点「重建图鉴」才重做（见 retryPlaceholdersBefore）；
 *  - 抽取、回顾、问书、弧小结都跳过占位（isPlaceholderSummary），不把这句话当成这一章的内容。
 */
export const SUMMARY_PLACEHOLDER_VERSION = 'v3x';
export const SUMMARY_PLACEHOLDER_TEXT = '（本章没有整理出来）';
/** 长章分段时，个别段没做出来写的那一句（别的段照常留下）。 */
const SEGMENT_MISSING_TEXT = '（这一段没有整理出来）';

export function isPlaceholderSummary(s: Pick<SummaryRecord, 'promptVersion'>): boolean {
  return s.promptVersion === SUMMARY_PLACEHOLDER_VERSION;
}

/** 这一章该有的小结版本标记（长章 `v3s`，其余 `v3`）。 */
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
/** 不读正文时拿字节数估「正文够长」：200 个汉字约 600 字节（偏松没关系，重做时还会按字数再判一次）。 */
const EMPTY_RETRY_MIN_BYTES = EMPTY_RETRY_MIN_BODY * 3;
/** 整条小结就是「（本章没有正文）」这一句（容忍括号、空白的出入）；正常小结里顺带提到这几个字不算。 */
function saysNoBody(summary: string): boolean {
  const s = summary.trim();
  return s.length <= 20 && s.includes('本章没有正文');
}


/**
 * 升级前存下的旧占位：正文够长、小结却只有「（本章没有正文）」这一句，版本标记还是普通的 `v3`。
 * 平时照旧当它是一条正常小结（不算过时）；重建图鉴时当成缺的重做一次。
 */
export function isLegacyNoBodySummary(
  s: Pick<SummaryRecord, 'summary'>,
  chapter: Pick<ChapterRecord, 'byteStart' | 'byteEnd'>,
): boolean {
  return saysNoBody(s.summary) && chapter.byteEnd - chapter.byteStart >= EMPTY_RETRY_MIN_BYTES;
}

export type SummarizeFn =(messages: ChatMessage[], signal?: AbortSignal) => Promise<string>;

/** 被挡之后怎么兜底（见 blockedFallback.ts 的 fallbackPlan）。不给 = 没有 Pro 可换，原模型重试一次。 */
export interface SummaryFallback {
  /** 换 Pro 用的 chat；没有 Pro 可换就不给。 */
  proChat?: SummarizeFn;
  /** 没有 proChat 时，原模型先原样重试一次。 */
  retrySame?: boolean;
  /** 换 Pro 的记账和上限；不给 = 这一次调用自己记（上限照旧）。 */
  tracker?: FallbackTracker;
}

const DEFAULT_FALLBACK: SummaryFallback = { retrySame: true };

export interface ChapterSummaryResult {
  /** 小结正文；placeholder 时是 SUMMARY_PLACEHOLDER_TEXT。 */
  summary: string;
  /** 没做出来，只是占位（存的时候版本标记用 SUMMARY_PLACEHOLDER_VERSION）。 */
  placeholder: boolean;
  /** 这一章（或其中一段）是换 Pro 做成的。 */
  viaPro: boolean;
}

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
 * 做一章的小结。普通章一次请求；长章（`long`）按段落切开，每段用同一份提示词各做一份，
 * 标上「本章第 k / n 段」拼起来，不再合并一遍。
 *
 * 被挡的兜底（每段各走一遍）：空回复（isBlockedEmpty），或者正文够长却说「没有正文」→
 *  - 有 Pro 可换：直接换 Pro（带背景）→ 还不行就去掉背景再用 Pro 一次（不原样重发）；
 *  - 没有 Pro 可换：原模型重试一次（`retrySame`）→ 去掉背景再试一次；
 *  - 都不行（或者换 Pro 的次数到了上限）→ 占位，不抛错，调用方接着做下一章。
 * 「只写了一句」算做出来了，不重试。「正文够长却说没正文」不一定是被审核挡的（上架通知、卷末感言），
 * 所以这里和界面都只说「没整理出来」。别的错（断网、超时、思考把长度用完）照常抛出。
 *
 * ensureSummaries 和续读回顾（recap.ts）共用，保证同一章不管谁做，做法和版本标记都一致。
 */
export async function summarizeChapterBody(
  chat: SummarizeFn,
  input: { title: string; body: string; background?: string; long: boolean; signal?: AbortSignal; fallback?: SummaryFallback },
): Promise<ChapterSummaryResult> {
  const { title, body, background, signal } = input;
  const fallback = input.fallback ?? DEFAULT_FALLBACK;
  const takePro = () => (fallback.tracker ? fallback.tracker.take('summary') : true);
  const throwIfCancelled = () => {
    if (signal?.aborted) throw new AiError('cancelled', 'AI 已取消');
  };
  let viaPro = false;
  /** 一段的小结；null = 兜底走完还是没做出来。 */
  const one = async (text: string, segment?: { k: number; n: number }): Promise<string | null> => {
    const longEnough = text.trim().length >= EMPTY_RETRY_MIN_BODY;
    const attempt = async (fn: SummarizeFn, bg: string | undefined): Promise<string | null> => {
      throwIfCancelled();
      let summary: string;
      try {
        summary = await fn(chapterSummaryMessages(title, text, bg, segment), signal);
      } catch (e) {
        if (isBlockedEmpty(e)) return null;
        throw e;
      }
      return longEnough && saysNoBody(summary) ? null : summary;
    };
    let summary = await attempt(chat, background);
    if (summary !== null) return summary;
    const pro = fallback.proChat;
    if (pro) {
      if (!takePro()) return null;
      summary = await attempt(pro, background);
      if (summary === null && background) {
        if (!takePro()) return null;
        summary = await attempt(pro, undefined);
      }
      if (summary !== null) viaPro = true;
      return summary;
    }
    if (fallback.retrySame) summary = await attempt(chat, background);
    if (summary === null && background) summary = await attempt(chat, undefined);
    return summary;
  };
  const done = (summary: string | null): ChapterSummaryResult =>
    summary === null ? { summary: SUMMARY_PLACEHOLDER_TEXT, placeholder: true, viaPro: false } : { summary, placeholder: false, viaPro };
  const segments = input.long ? splitBodyIntoSegments(body) : [body];
  if (segments.length === 1) return done(await one(body));
  const parts: string[] = [];
  let made = 0;
  for (let k = 0; k < segments.length; k++) {
    throwIfCancelled();
    const summary = await one(segments[k], { k: k + 1, n: segments.length });
    if (summary !== null) made += 1;
    // 只有个别段没做出来：留下做出来的段，这一段写明没整理出来（整章都没做出来才算占位）。
    parts.push(`【本章第 ${k + 1} / ${segments.length} 段】\n${(summary ?? SEGMENT_MISSING_TEXT).trim()}`);
  }
  return made === 0 ? done(null) : done(parts.join('\n\n'));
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
  /**
   * 重做占位：这个时间点之前存下的占位（含旧版的「正文够长却只有（本章没有正文）」）当成缺的重做一次。
   * 只有用户点「重建图鉴」时才给（值 = 那次重建开始的时间；重建中途停下再续跑，这次重建里新记的占位不会再做一遍）。
   * 不给 = 不重试占位（自动整理、回顾、问书都不给）。
   */
  retryPlaceholdersBefore?: number;
}

interface Deps {
  chat: SummarizeFn;
  fs: FileGateway;
  repo: BookRepository;
  /** 被挡之后怎么兜底；不给 = 原模型重试一次、去背景、占位。 */
  fallback?: SummaryFallback;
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
  // 占位：平时不算过时（不自动重试）；只有重建（retryPlaceholdersBefore）或者换了模型（upgradeStale === true）才重做。
  // 旧版的「正文够长却只有（本章没有正文）」：平时照普通小结判，重建时也重做一次。
  const retryBefore = params.retryPlaceholdersBefore;
  const isStale = (s: SummaryRecord, wantVersion: string = SUMMARY_PROMPT_VERSION, chapter?: ChapterRecord): boolean => {
    const placeholder = isPlaceholderSummary(s);
    // 长章里个别段没做出来的（整章按正常小结存的）：重建时也重做一次。
    const hole = s.level === 0 && s.summary.includes(SEGMENT_MISSING_TEXT);
    if (placeholder || hole || (chapter && isLegacyNoBodySummary(s, chapter))) {
      if (retryBefore != null && s.createdAt < retryBefore) return true;
      if (placeholder) return upgradeStale === true && s.model !== model;
    }
    return upgradeStale === true
      ? s.model !== model || s.promptVersion !== wantVersion
      : upgradeStale === 'prompt'
        ? s.promptVersion !== wantVersion
        : false;
  };
  // 换 Pro 的记账：调用方（ensureCodex）给了就用它的（整次整理共用一个上限），没给就这一次自己记。
  const fallback: SummaryFallback = { ...(deps.fallback ?? DEFAULT_FALLBACK) };
  const tracker = (fallback.tracker ??= new FallbackTracker());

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
    const isMissing = cached ? isStale(cached, summaryVersionFor(chapters[i]), chapters[i]) : fillMissing;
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
    const made = await summarizeChapterBody(chat, {
      title, body, background: background(i), long: isLongChapter(chapters[i]), signal, fallback,
    });
    throwIfCancelled();
    // model 一律存用户设的那个，Pro 做成的也是：回顾和自动整理拿它比对，存成 Pro 会被当成过时反复重做。
    const record: SummaryRecord = {
      bookId: book.id, level: 0, idx: i, model, summary: made.summary, createdAt: Date.now(),
      promptVersion: made.placeholder ? SUMMARY_PLACEHOLDER_VERSION : summaryVersionFor(chapters[i]),
    };
    await repo.putSummary(record);
    if (made.viaPro) tracker.proIdx.add(i);
    else tracker.proIdx.delete(i);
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
      // 重建时：这一弧里有章小结比弧小结新（占位刚补做出来），弧也重并一次，不然那几章永远不在弧里。
      const outdated =
        !!existing && retryBefore != null &&
        Array.from({ length: ARC_SIZE }, (_, k) => chapterSummaryByIdx.get(arc * ARC_SIZE + k))
          .some((s) => !!s && !isPlaceholderSummary(s) && s.createdAt > existing.createdAt);
      if (!outdated && (existing ? !isStale(existing) : !fillMissing)) continue;
      const parts: string[] = [];
      for (let c = arc * ARC_SIZE; c < (arc + 1) * ARC_SIZE; c++) {
        const s = chapterSummaryByIdx.get(c);
        if (s && !isPlaceholderSummary(s)) parts.push(s.summary); // 占位不是这一章的内容，不并进弧
      }
      if (parts.length === 0) continue;
      // 弧小结被挡：换 Pro 一次；还不行（或没有 Pro 可换）就记占位跳过这一弧，后面的润色照常做。
      const messages = arcSummaryMessages(parts);
      const tryArc = async (fn: SummarizeFn): Promise<string | null> => {
        try {
          return await fn(messages, signal);
        } catch (e) {
          if (isBlockedEmpty(e)) return null;
          throw e;
        }
      };
      let merged = await tryArc(chat);
      if (merged === null && fallback.proChat && tracker.take('summary')) {
        throwIfCancelled();
        merged = await tryArc(fallback.proChat);
      }
      throwIfCancelled();
      await repo.putSummary({
        bookId: book.id, level: 1, idx: arc, model, createdAt: Date.now(),
        promptVersion: merged === null ? SUMMARY_PLACEHOLDER_VERSION : SUMMARY_PROMPT_VERSION,
        summary: merged ?? SUMMARY_PLACEHOLDER_TEXT,
      });
    }
  }
}
