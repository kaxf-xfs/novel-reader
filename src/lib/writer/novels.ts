/**
 * 「创作」首页的书怎么排（纯函数，界面和测试共用）：默认按「最近活动」，最近动过的在最上面。
 *
 * 一本书的最近活动 = 下面几样里最新的那个：
 *  - 这本书在电脑上建好的时间（`/api/novels` 的 createdAt）；
 *  - 这本书下最新一个存档的建立时间（存档列表的 createdAt；手机缓存里有就用）；
 *  - 手机上对这本书任何存档的最近一次打开 / 写章（本地记的 openedAt / activeAt）。
 * 电脑端的接口没有「最后写过」的时间（见 2026-12-25 报告），所以只能这样凑；不改 ai-writer。
 */

import type { Novel, NovelSession } from './types';

const time = (iso: string | undefined): number => {
  const t = iso ? Date.parse(iso) : NaN;
  return Number.isFinite(t) ? t : 0;
};

export interface NovelActivityInput {
  /** 本地记的每个存档：所属的书、最近打开时间、最近写章时间。 */
  saves: Array<{ novelId: string; openedAt: number; activeAt?: number }>;
  /** 手机缓存里各本书的存档列表（没取过的书没有）。 */
  sessions: Record<string, NovelSession[] | undefined>;
}

export function novelActivity(novel: Novel, input: NovelActivityInput): number {
  let t = time(novel.createdAt);
  for (const s of input.sessions[novel.id] ?? []) t = Math.max(t, time(s.createdAt));
  for (const s of input.saves) if (s.novelId === novel.id) t = Math.max(t, s.openedAt || 0, s.activeAt || 0);
  return t;
}

/** 按最近活动排，新的在前；一样新的保持电脑给的顺序。 */
export function sortNovelsByActivity(novels: Novel[], input: NovelActivityInput): Novel[] {
  return novels
    .map((n, i) => ({ n, i, t: novelActivity(n, input) }))
    .sort((a, b) => b.t - a.t || a.i - b.i)
    .map((x) => x.n);
}
