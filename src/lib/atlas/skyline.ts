/**
 * 长卷 · 章节天际线：一卷里每章画成一根小柱子，高矮代表这一章的长短。
 *
 * 这里只算几何：每章几档高、一行放几根、手指落点是第几章。
 * 所有尺寸只在 SKYLINE 这一处定义，组件和测试都从这里取。
 * 纯函数，不依赖 react / react-native。
 */

export const SKYLINE = {
  /** 柱宽、柱间距。 */
  cell: 7,
  gap: 3,
  /** 三档柱高：短章 / 一般 / 长章。 */
  heights: [8, 14, 20] as const,
  /** 一行的高度（最高的柱子）和行间距。 */
  rowHeight: 20,
  rowGap: 9,
} as const;

/** 比中位数短这么多算短章，长这么多算长章。 */
const SHORT_RATIO = 0.6;
const LONG_RATIO = 1.6;

export function medianOf(values: readonly number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

/** 一章的篇幅档位：0 短、1 一般、2 长（相对全书章节篇幅的中位数）。 */
export function heightTier(bytes: number, median: number): 0 | 1 | 2 {
  if (!(median > 0)) return 1;
  if (bytes < median * SHORT_RATIO) return 0;
  if (bytes > median * LONG_RATIO) return 2;
  return 1;
}

/** 给定可用宽度，一行能放几根柱子（至少 1）。 */
export function columnsFor(width: number): number {
  const step = SKYLINE.cell + SKYLINE.gap;
  return Math.max(1, Math.floor((width + SKYLINE.gap) / step));
}

export function rowsFor(count: number, columns: number): number {
  return count > 0 ? Math.ceil(count / columns) : 0;
}

/** 整块天际线的高度。 */
export function skylineHeight(count: number, columns: number): number {
  const rows = rowsFor(count, columns);
  return rows > 0 ? rows * SKYLINE.rowHeight + (rows - 1) * SKYLINE.rowGap : 0;
}

/**
 * 手指落在 (x, y) 时指的是这一段里的第几根柱子（0 起）；落在最后一行的空白处返回 null。
 * 柱子很细，落在间隙里就归给左边那根，上下行之间的空隙归给上面一行。
 */
export function cellAt(x: number, y: number, count: number, columns: number): number | null {
  if (count <= 0) return null;
  const rows = rowsFor(count, columns);
  const col = Math.min(columns - 1, Math.max(0, Math.floor(x / (SKYLINE.cell + SKYLINE.gap))));
  const row = Math.min(rows - 1, Math.max(0, Math.floor(y / (SKYLINE.rowHeight + SKYLINE.rowGap))));
  const i = row * columns + col;
  return i < count ? i : null;
}

/** 第 i 根柱子左上角所在的格子位置（x 为柱子左边，y 为所在行的顶）。 */
export function cellOrigin(i: number, columns: number): { x: number; y: number } {
  return {
    x: (i % columns) * (SKYLINE.cell + SKYLINE.gap),
    y: Math.floor(i / columns) * (SKYLINE.rowHeight + SKYLINE.rowGap),
  };
}
