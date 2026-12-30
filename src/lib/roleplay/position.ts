/**
 * 入戏：阅读位置（防剧透的唯一尺子）。
 *
 * 读者「读到哪」= 第 chapterIdx 章的第 blockIdx 段（含）。这之前的全部算已读，之后的一个字
 * 都不许进入任何请求。入戏里所有带时间性的东西（人物小传、原文摘录、存档里的每一轮）都盖着
 * 一个 ReadPos；能不能用，只看它和读者当前位置的先后。
 */

export interface ReadPos {
  /** 正在读的章（0-based）。 */
  chapterIdx: number;
  /** 这一章里读到的段落序号（含；0 = 只看到章名）。 */
  blockIdx: number;
}

export function comparePos(a: ReadPos, b: ReadPos): number {
  if (a.chapterIdx !== b.chapterIdx) return a.chapterIdx - b.chapterIdx;
  return a.blockIdx - b.blockIdx;
}

/** a 不晚于 b。 */
export function posLE(a: ReadPos, b: ReadPos): boolean {
  return comparePos(a, b) <= 0;
}

export function samePos(a: ReadPos, b: ReadPos): boolean {
  return comparePos(a, b) === 0;
}

/** 几个位置里最靠后的那个（null / undefined 跳过）；一个都没有返回 null。 */
export function maxPos(...list: (ReadPos | null | undefined)[]): ReadPos | null {
  let best: ReadPos | null = null;
  for (const p of list) if (p && (!best || comparePos(p, best) > 0)) best = p;
  return best ? { ...best } : null;
}

/**
 * 图鉴、读书笔记给到第几章（含）：时间点所在的那一章通常还没读完，只给到前一章；
 * 时间点正好是这一章的最后一段（wholeChapter）时，这一章已经整章读过，给到这一章。
 */
export function codexCutoff(pos: ReadPos, wholeChapter = false): number {
  return wholeChapter ? pos.chapterIdx : pos.chapterIdx - 1;
}

/** 把任意来源的位置收成合法值（负数、小数、越界章号都夹回去）。 */
export function clampPos(pos: ReadPos, chapterCount: number): ReadPos {
  const last = Math.max(0, chapterCount - 1);
  const chapterIdx = Math.min(last, Math.max(0, Math.floor(Number.isFinite(pos.chapterIdx) ? pos.chapterIdx : 0)));
  const blockIdx = Math.max(0, Math.floor(Number.isFinite(pos.blockIdx) ? pos.blockIdx : 0));
  return { chapterIdx, blockIdx };
}

/** 从磁盘读回来的位置：不是合法对象就返回 null。 */
export function sanitizePos(raw: unknown): ReadPos | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  if (typeof r.chapterIdx !== 'number' || typeof r.blockIdx !== 'number') return null;
  if (!Number.isFinite(r.chapterIdx) || !Number.isFinite(r.blockIdx)) return null;
  return { chapterIdx: Math.max(0, Math.floor(r.chapterIdx)), blockIdx: Math.max(0, Math.floor(r.blockIdx)) };
}
