/**
 * 存档列表怎么排、默认露几个（纯函数，界面和测试共用）。
 *
 * 用户的习惯是一个存档读一两章就开新档，旧档基本不会再点进去：默认只露最近的几个，
 * 其余收进「更早的存档（N 个）」，要看再展开。搜索时不折叠，在全部存档里找。
 */

import type { NovelSession } from './types';

/** 默认露出来的存档个数。 */
export const RECENT_SAVES = 5;

/**
 * 一个存档「最近」到什么程度：在手机上打开过的按打开时间，没打开过的按创建时间，取较新的。
 * 后端的存档列表没有「最后写过」的时间（见 2026-12-24 报告第 6 节），只能这样凑。
 */
export function saveRecency(s: NovelSession, openedAt: number | undefined): number {
  const created = Date.parse(s.createdAt);
  return Math.max(Number.isFinite(created) ? created : 0, openedAt ?? 0);
}

export function sortSaves(sessions: NovelSession[], openedAt: (id: string) => number | undefined): NovelSession[] {
  return [...sessions].sort((a, b) => saveRecency(b, openedAt(b.id)) - saveRecency(a, openedAt(a.id)));
}

export interface SaveListView {
  shown: NovelSession[];
  /** 收起来的个数（0 = 没有收起来的）。 */
  hidden: number;
}

/** 按「最近」排好后决定露哪些：搜索中或已展开就全露。 */
export function visibleSaves(sorted: NovelSession[], opts: { expanded: boolean; query: string; known?: (id: string) => string }): SaveListView {
  const q = opts.query.trim().toLowerCase();
  if (q) {
    const shown = sorted.filter((s) => s.name.toLowerCase().includes(q) || (opts.known?.(s.id) ?? '').toLowerCase().includes(q));
    return { shown, hidden: 0 };
  }
  if (opts.expanded || sorted.length <= RECENT_SAVES) return { shown: sorted, hidden: 0 };
  return { shown: sorted.slice(0, RECENT_SAVES), hidden: sorted.length - RECENT_SAVES };
}
