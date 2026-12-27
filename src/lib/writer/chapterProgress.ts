/**
 * 创作区章节页顶栏的「本章阅读进度」：纯函数，和界面分开，方便单测。
 *
 * 进度按本章正文在列表里的滚动位置算：
 *  - 正文顶部贴到屏幕顶 = 0%；
 *  - 往下滚，百分比线性增长；
 *  - 正文最后一行滚到屏幕底（滚到正文底部）= 100%，再往下是章末的行动卡区域，保持不变；
 *  - 一章短到一屏放得下：一打开就能看全，直接 100%。
 *
 * 正文范围（bodyStart / bodyEnd）是列表内容坐标里的纵向位置，由章节页量出来传进来。
 * 还没量到（刚切章、列表还没排版）时返回 null，界面先显示 0%。
 */

export interface ChapterReadInput {
  /** 列表当前滚动位置（contentOffset.y）。 */
  scrollY: number;
  /** 列表可视区高度（layoutMeasurement.height）。 */
  viewportH: number;
  /** 本章正文起点（章名行顶部）在列表内容坐标里的 y。 */
  bodyStart: number;
  /** 本章正文终点（最后一个正文块底部，不含章末行动卡）在列表内容坐标里的 y。 */
  bodyEnd: number;
}

export function chapterReadPercent({ scrollY, viewportH, bodyStart, bodyEnd }: ChapterReadInput): number | null {
  if (![scrollY, viewportH, bodyStart, bodyEnd].every((n) => Number.isFinite(n))) return null;
  if (!(viewportH > 0) || !(bodyEnd > bodyStart)) return null;
  const span = bodyEnd - bodyStart;
  if (span <= viewportH) return 100;
  const maxScroll = bodyEnd - viewportH;
  if (scrollY <= bodyStart) return 0;
  if (scrollY >= maxScroll) return 100;
  return Math.round(((scrollY - bodyStart) / (maxScroll - bodyStart)) * 100);
}

/** 列表里一章的分组：`c<章号>`（已存好的章节 / 已知章号的草稿）或 `draft`（还不知道章号的草稿）。 */
export interface StoryGroup {
  key: string;
  /** 章号；还不知道章号的草稿是 null。 */
  number: number | null;
  /** 这一组第一项的 key（通常是章名行），用来量正文起点。 */
  startKey: string;
}

/** 列表项属于哪一组；`intent` 这类不属于任何一章的项返回 null。 */
export function groupKeyOf(itemKey: string): string | null {
  if (itemKey.startsWith('draft-')) return 'draft';
  const m = /^(c\d+)-/.exec(itemKey);
  return m ? m[1] : null;
}

/**
 * 按列表顺序把故事页的项分成一章一组。章名行、正文段、分割线都在自己那一章里；
 * 「这一章的走向」（key 为 `intent`）跳过，不算正文。
 */
export function storyGroups(items: ReadonlyArray<{ key: string }>): StoryGroup[] {
  const out: StoryGroup[] = [];
  for (const it of items) {
    const key = groupKeyOf(it.key);
    if (!key) continue;
    const last = out[out.length - 1];
    if (last && last.key === key) continue;
    out.push({ key, number: key === 'draft' ? null : Number(key.slice(1)), startKey: it.key });
  }
  return out;
}
