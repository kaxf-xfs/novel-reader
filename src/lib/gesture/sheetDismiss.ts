/**
 * 底部面板「往下拖关掉」的判定（纯逻辑，方便单测）。
 *
 * 两条路都能关：
 * 1. 按住面板顶部（把手 / 标题行，或整张不滚动的面板）往下拖：面板跟手，松手时拖够一段距离
 *    或者往下一甩就关，不够就弹回；往上回甩算反悔。
 * 2. 面板里的列表已经在最顶上，继续往下拉（iOS 列表顶端回弹那一下）拉过一段，松手就关。
 *
 * 所有阈值只在这里定义一次，阅读页的各个底部面板共用。
 */

export interface SheetDismissOptions {
  /** 手指往下挪过这么多才算开始拖（过滤点按的轻微抖动）。 */
  readonly claimSlop: number;
  /** 纵向位移至少是横向的几倍，避免和横向操作（拖动条、横滑列表）抢手势。 */
  readonly verticalRatio: number;
  /** 拖过面板高度的这个比例就关…… */
  readonly distanceRatio: number;
  /** ……但不少于这么多（矮面板别一碰就关）…… */
  readonly minDistance: number;
  /** ……也不多于这么多（高面板不用拖半屏）。 */
  readonly maxDistance: number;
  /** 还没量到面板高度时用的距离阈值。 */
  readonly fallbackDistance: number;
  /** 往下一甩的速度（pt/ms）。 */
  readonly flingVelocity: number;
  /** 按速度判定时至少要有这么多位移。 */
  readonly flingMinDistance: number;
  /** 松手时还在往上甩（速度不小于这个值）就算反悔，不关。 */
  readonly cancelVelocity: number;
  /** 列表在顶端继续往下拉、回弹拉出这么多（pt）松手就关。 */
  readonly overscrollDistance: number;
}

export const SHEET_DISMISS: SheetDismissOptions = {
  claimSlop: 6,
  verticalRatio: 1.2,
  distanceRatio: 0.25,
  minDistance: 80,
  maxDistance: 160,
  fallbackDistance: 120,
  flingVelocity: 0.8,
  flingMinDistance: 16,
  cancelVelocity: 0.4,
  overscrollDistance: 56,
};

/** 要不要接管这次手势：明确在往下拖（不是点按、不是横拖、不是往上推）。 */
export function shouldClaimSheetDrag(dx: number, dy: number, options: SheetDismissOptions = SHEET_DISMISS): boolean {
  if (!Number.isFinite(dx) || !Number.isFinite(dy)) return false;
  return dy > options.claimSlop && dy > Math.abs(dx) * options.verticalRatio;
}

/** 这么高的面板，拖多远才关。 */
export function sheetDismissDistance(height: number, options: SheetDismissOptions = SHEET_DISMISS): number {
  if (!Number.isFinite(height) || height <= 0) return options.fallbackDistance;
  return Math.min(options.maxDistance, Math.max(options.minDistance, height * options.distanceRatio));
}

/** 松手时关不关：拖够距离，或者拖出一小段而且往下甩得够快；往上回甩算反悔。 */
export function shouldDismissSheet(
  dy: number,
  vy: number,
  height: number,
  options: SheetDismissOptions = SHEET_DISMISS,
): boolean {
  if (!Number.isFinite(dy) || dy <= 0) return false;
  if (Number.isFinite(vy) && vy <= -options.cancelVelocity) return false;
  if (dy >= sheetDismissDistance(height, options)) return true;
  return dy >= options.flingMinDistance && Number.isFinite(vy) && vy >= options.flingVelocity;
}

/** 跟手位移：只往下跟，往上推不动（面板不离开底边）。 */
export function clampSheetDy(dy: number): number {
  if (!Number.isFinite(dy) || dy <= 0) return 0;
  return dy;
}

export interface ScrollMetrics {
  contentOffsetY: number;
  contentHeight: number;
  layoutHeight: number;
}

/**
 * 列表在「视觉上的顶端」被往下拉过头了多少（pt，没拉过头是 0）。
 * 普通列表：顶端回弹时 contentOffset.y 是负的。
 * 倒置列表（inverted，最新的在最下面）：视觉顶端是列表的末尾，往下拉过头时 offset 超过最大可滚距离。
 */
export function pullDownOverscroll(m: ScrollMetrics, inverted = false): number {
  const y = m.contentOffsetY;
  if (!Number.isFinite(y)) return 0;
  if (!inverted) return Math.max(0, -y);
  const content = Number.isFinite(m.contentHeight) ? m.contentHeight : 0;
  const layout = Number.isFinite(m.layoutHeight) ? m.layoutHeight : 0;
  return Math.max(0, y - Math.max(0, content - layout));
}

/** 顶端往下拉过头这么多，松手关不关。 */
export function shouldDismissFromOverscroll(pull: number, options: SheetDismissOptions = SHEET_DISMISS): boolean {
  return Number.isFinite(pull) && pull >= options.overscrollDistance;
}
