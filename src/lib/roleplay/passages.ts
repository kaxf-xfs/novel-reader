/**
 * 入戏：从「读过的原文」里把一个人物找出来。
 *
 * 图鉴的人物卡是从章节梗概里抽的，只剩事实；相貌、腔调、身子、两个人之间的那点意思，
 * 都留在原文里。这里不调模型，只做一件事：扫读者读过的段落，把写到这个人的地方按
 * 「连着的一小段」取出来，挑最有用的那些——第一次出场（相貌通常在这）、和对方同场的、
 * 写到身子和情事的、最近的。
 *
 * 防剧透：readChapterBlocksUpTo 是唯一的读原文入口。当前章按读到的段落截断，之后的章
 * 一个字节都不读。
 */

import type { FileGateway } from '../import/importBook';
import type { BookRecord, ChapterRecord } from '../import/repository';
import { splitBlocks } from '../reader/blocks';
import { readChapterText } from '../reader/readChapter';
import type { ReadPos } from './position';

export interface NameSet {
  name: string;
  aliases?: string[];
}

/** 一段连着的原文（同一章里相邻的几个段落）。 */
export interface PassageRun {
  chapterIdx: number;
  startBlock: number;
  endBlock: number;
  text: string;
  score: number;
  /** 这一段里对方也在。 */
  together: boolean;
  /** 读过的部分里，这个人第一次出现的地方。 */
  first?: boolean;
  /** 读过的部分里，这个人最近一次出现的地方。 */
  latest?: boolean;
}

/**
 * 某一章里读者已经读过的段落。当前章只到 pos.blockIdx（含）；之后的章返回空，并且不读文件。
 */
export async function readChapterBlocksUpTo(
  fs: FileGateway,
  book: BookRecord,
  chapters: ChapterRecord[],
  chapterIdx: number,
  pos: ReadPos,
): Promise<string[]> {
  if (chapterIdx < 0 || chapterIdx >= chapters.length || chapterIdx > pos.chapterIdx) return [];
  const blocks = splitBlocks(await readChapterText(fs, book.normalizedPath, chapters[chapterIdx]));
  return chapterIdx === pos.chapterIdx ? blocks.slice(0, pos.blockIdx + 1) : blocks;
}

const CJK = /^[㐀-鿿]+$/;

/**
 * 用来在原文里找这个人的写法：本名、别名，以及三四个字的汉字名的后两个字
 *（「柳琴儿」在书里常被叫作「琴儿」）。一个字的不要，误伤太多。
 */
export function nameVariants(who: NameSet | null | undefined): string[] {
  if (!who) return [];
  const out = new Set<string>();
  const add = (s: string | undefined) => {
    const t = (s ?? '').trim();
    if (t.length >= 2) out.add(t);
  };
  add(who.name);
  for (const a of who.aliases ?? []) add(a);
  const n = who.name.trim();
  if ((n.length === 3 || n.length === 4) && CJK.test(n)) add(n.slice(-2));
  return [...out];
}

function hasAny(text: string, variants: string[]): boolean {
  for (const v of variants) if (text.includes(v)) return true;
  return false;
}

/** 这一段是不是在写身子和情事——粗粗数一下，只用来排先后。 */
const BODY_WORDS = [
  '肉棒', '阳具', '龟头', '小穴', '蜜穴', '肉穴', '花心', '阴', '乳', '奶', '臀', '屁股', '菊', '呻吟', '娇喘',
  '泄', '高潮', '抽插', '精液', '淫', '舔', '吮', '赤裸', '一丝不挂', '胴体', '玉腿', '酥胸', '吻', '爱抚', '春药',
];
export function bodyScore(text: string): number {
  let n = 0;
  for (const w of BODY_WORDS) if (text.includes(w)) n += 1;
  return n;
}

const RUN_MAX_CHARS = 3200;
const KEEP_PER_CHAPTER = 8;
const KEEP_TOTAL = 600;

/** 把一章的段落切成「写到这个人的连着的小段」。纯函数。 */
export function runsInChapter(
  chapterIdx: number,
  blocks: string[],
  target: string[],
  focus: string[],
): PassageRun[] {
  const n = blocks.length;
  if (n === 0 || target.length === 0) return [];
  const tHit = blocks.map((b) => hasAny(b, target));
  if (!tHit.some(Boolean)) return [];
  const fHit = focus.length ? blocks.map((b) => hasAny(b, focus)) : blocks.map(() => false);
  const body = blocks.map(bodyScore);

  // 点到名字的段落，前带一段、后带两段；后面接着的情事段落（常常只写「她」不写名字）顺势带上。
  const marked = new Array<boolean>(n).fill(false);
  for (let i = 0; i < n; i++) {
    if (!tHit[i]) continue;
    for (let j = Math.max(0, i - 1); j <= Math.min(n - 1, i + 2); j++) marked[j] = true;
    let k = i + 3;
    let extended = 0;
    while (k < n && extended < 6 && body[k] >= 2 && !marked[k]) {
      marked[k] = true;
      k += 1;
      extended += 1;
    }
  }

  const runs: PassageRun[] = [];
  let start = -1;
  const flush = (end: number) => {
    if (start < 0) return;
    // 太长的在段落边界切开，免得一段独占预算。
    let s = start;
    while (s <= end) {
      let e = s;
      let len = blocks[s].length;
      while (e + 1 <= end && len + blocks[e + 1].length + 1 <= RUN_MAX_CHARS) {
        e += 1;
        len += blocks[e].length + 1;
      }
      let tCount = 0;
      let together = false;
      let bodySum = 0;
      for (let i = s; i <= e; i++) {
        if (tHit[i]) tCount += 1;
        if (fHit[i]) together = true;
        bodySum += Math.min(body[i], 4);
      }
      if (tCount > 0) {
        runs.push({
          chapterIdx,
          startBlock: s,
          endBlock: e,
          text: blocks.slice(s, e + 1).join('\n'),
          score: tCount + (together ? 4 : 0) + Math.min(bodySum, 20) * 0.4,
          together,
        });
      }
      s = e + 1;
    }
    start = -1;
  };
  for (let i = 0; i < n; i++) {
    if (marked[i]) {
      if (start < 0) start = i;
    } else {
      flush(i - 1);
    }
  }
  flush(n - 1);
  return runs;
}

export interface ScanResult {
  runs: PassageRun[];
  /** 实际扫过的章数。 */
  scannedChapters: number;
  /** 时间不够、中间有章没扫到。 */
  truncated: boolean;
}

/**
 * 扫读过的全部章节，取出写到 target 的小段。
 *
 * 很长的书按时间上限来：从两头往中间交替扫（最早的出场和最近的出场最要紧），
 * 到点就停，中间没扫到的章如实标 truncated。每章只留分数最高的几段，内存里不堆全书。
 */
export async function scanCharacterRuns(
  deps: { fs: FileGateway; now?: () => number },
  p: {
    book: BookRecord;
    chapters: ChapterRecord[];
    pos: ReadPos;
    target: NameSet;
    focus?: NameSet | null;
    /** 只扫这个位置之后的部分（不含）；用来取「上次立传之后新读到的」。 */
    after?: ReadPos | null;
    budgetMs?: number;
    signal?: AbortSignal;
  },
): Promise<ScanResult> {
  const now = deps.now ?? Date.now;
  const { book, chapters, pos, signal } = p;
  const target = nameVariants(p.target);
  const focus = nameVariants(p.focus ?? null);
  const last = Math.min(pos.chapterIdx, chapters.length - 1);
  const firstChapter = p.after ? Math.max(0, p.after.chapterIdx) : 0;
  if (last < firstChapter || target.length === 0) return { runs: [], scannedChapters: 0, truncated: false };

  const deadline = now() + (p.budgetMs ?? 8000);
  const byChapter = new Map<number, PassageRun[]>();
  let lo = firstChapter;
  let hi = last;
  let fromLow = true;
  let scanned = 0;
  let truncated = false;
  while (lo <= hi) {
    if (signal?.aborted) break;
    if (scanned > 0 && now() > deadline) {
      truncated = true;
      break;
    }
    const idx = fromLow ? lo++ : hi--;
    fromLow = !fromLow;
    let blocks = await readChapterBlocksUpTo(deps.fs, book, chapters, idx, pos);
    let offset = 0;
    if (p.after && idx === p.after.chapterIdx) {
      // 上次读到的那一段之后才算新内容。
      offset = p.after.blockIdx + 1;
      blocks = blocks.slice(offset);
    }
    scanned += 1;
    let runs = runsInChapter(idx, blocks, target, focus);
    if (offset > 0) runs = runs.map((r) => ({ ...r, startBlock: r.startBlock + offset, endBlock: r.endBlock + offset }));
    if (runs.length > KEEP_PER_CHAPTER) {
      // 留分数高的，但每章的头一段和末一段一定留（可能是全书的首次 / 最近一次出场）。
      const head = runs[0];
      const tail = runs[runs.length - 1];
      const mid = runs.slice(1, -1).sort((a, b) => b.score - a.score).slice(0, KEEP_PER_CHAPTER - 2);
      runs = [head, ...mid, tail].sort((a, b) => a.startBlock - b.startBlock);
    }
    if (runs.length) byChapter.set(idx, runs);
  }

  const all = [...byChapter.keys()].sort((a, b) => a - b).flatMap((k) => byChapter.get(k) ?? []);
  if (all.length) {
    all[0] = { ...all[0], first: true };
    all[all.length - 1] = { ...all[all.length - 1], latest: true };
  }
  // 越近的越要紧一点：人会变，眼下的样子比几百章前的更该照着写。
  const span = Math.max(1, last - firstChapter);
  let out = all.map((r) => ({ ...r, score: r.score * (0.7 + 0.3 * ((r.chapterIdx - firstChapter) / span)) }));
  if (out.length > KEEP_TOTAL) {
    const pinned = out.filter((r) => r.first || r.latest);
    const rest = out.filter((r) => !r.first && !r.latest).sort((a, b) => b.score - a.score).slice(0, KEEP_TOTAL - pinned.length);
    out = [...pinned, ...rest].sort((a, b) => a.chapterIdx - b.chapterIdx || a.startBlock - b.startBlock);
  }
  return { runs: out, scannedChapters: scanned, truncated };
}

/**
 * 在字数预算里挑小段：第一次出场和最近一次出场一定在，其余按分数从高到低放，最后按原文先后排。
 * 纯函数。
 */
export function chooseExcerpts(runs: PassageRun[], budgetChars: number): PassageRun[] {
  if (runs.length === 0 || budgetChars <= 0) return [];
  const picked = new Set<PassageRun>();
  let used = 0;
  const take = (r: PassageRun): boolean => {
    if (picked.has(r)) return true;
    if (used + r.text.length > budgetChars) return false;
    picked.add(r);
    used += r.text.length + 1;
    return true;
  };
  for (const r of runs) if (r.first) take(r);
  for (const r of runs) if (r.latest) take(r);
  const rest = runs.filter((r) => !picked.has(r)).sort((a, b) => b.score - a.score);
  for (const r of rest) take(r);
  return [...picked].sort((a, b) => a.chapterIdx - b.chapterIdx || a.startBlock - b.startBlock);
}

/** 拼成给模型看的一块文字：每段前面标章名，段和段之间空一行。 */
export function formatExcerpts(runs: PassageRun[], chapters: ChapterRecord[]): string {
  const parts: string[] = [];
  let lastChapter = -1;
  for (const r of runs) {
    if (r.chapterIdx !== lastChapter) {
      parts.push(`〔${chapters[r.chapterIdx]?.title ?? `第${r.chapterIdx + 1}章`}〕`);
      lastChapter = r.chapterIdx;
    } else {
      parts.push('……');
    }
    parts.push(r.text);
  }
  return parts.join('\n');
}

/** 把磁盘上读回来的小段收成合法值；坏的丢掉。 */
export function sanitizeRuns(raw: unknown): PassageRun[] {
  if (!Array.isArray(raw)) return [];
  const out: PassageRun[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const r = item as Record<string, unknown>;
    if (typeof r.text !== 'string' || !r.text) continue;
    if (typeof r.chapterIdx !== 'number' || typeof r.startBlock !== 'number' || typeof r.endBlock !== 'number') continue;
    if (!Number.isFinite(r.chapterIdx) || !Number.isFinite(r.startBlock) || !Number.isFinite(r.endBlock)) continue;
    const run: PassageRun = {
      chapterIdx: Math.max(0, Math.floor(r.chapterIdx)),
      startBlock: Math.max(0, Math.floor(r.startBlock)),
      endBlock: Math.max(0, Math.floor(r.endBlock)),
      text: r.text,
      score: typeof r.score === 'number' && Number.isFinite(r.score) ? r.score : 0,
      together: r.together === true,
    };
    if (r.first === true) run.first = true;
    if (r.latest === true) run.latest = true;
    out.push(run);
  }
  return out;
}
