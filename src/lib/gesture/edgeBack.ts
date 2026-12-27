/**
 * 左边缘右滑返回的判定（纯逻辑，方便单测）。
 *
 * 和 iOS 系统返回手势一致：只认从屏幕左边缘起手、以横向为主的手势；
 * 松手时拖过约三分之一屏宽，或者速度够快（且确实拖出了一段距离），就返回，
 * 否则弹回。所有阈值只在这里定义一次，全屏页面和创作区页面栈共用。
 */

export interface EdgeBackOptions {
  /** 起手点离左边缘多远以内才算（pt）。 */
  readonly edgeWidth: number;
  /** 手指横向挪过这么多才算开始拖（过滤点按的轻微抖动）。 */
  readonly claimSlop: number;
  /** 横向位移至少是纵向位移的几倍，避免和上下滚动抢手势。 */
  readonly horizontalRatio: number;
  /** 拖过屏宽的这个比例就返回。 */
  readonly distanceRatio: number;
  /** 快速一划的判定速度（pt/ms）。 */
  readonly flingVelocity: number;
  /** 按速度判定时至少要有这么多位移，避免只抖了一下就关闭。 */
  readonly flingMinDistance: number;
}

export const EDGE_BACK: EdgeBackOptions = {
  edgeWidth: 28,
  claimSlop: 8,
  horizontalRatio: 1.5,
  distanceRatio: 1 / 3,
  flingVelocity: 0.6,
  flingMinDistance: 24,
};

/** 手指是不是从左边缘起手的。 */
export function isEdgeBackStart(startX: number, edgeWidth: number = EDGE_BACK.edgeWidth): boolean {
  return Number.isFinite(startX) && startX >= 0 && startX <= edgeWidth;
}

/** 要不要接管这次手势：必须左边缘起手，而且正在明确地往右横拖。 */
export function shouldClaimEdgeBack(
  startX: number,
  dx: number,
  dy: number,
  options: EdgeBackOptions = EDGE_BACK,
): boolean {
  if (!isEdgeBackStart(startX, options.edgeWidth)) return false;
  if (!Number.isFinite(dx) || !Number.isFinite(dy)) return false;
  return dx > options.claimSlop && dx > Math.abs(dy) * options.horizontalRatio;
}

/** 松手时算不算「返回」：拖够距离，或者拖出一小段而且够快。 */
export function shouldCompleteEdgeBack(
  dx: number,
  vx: number,
  width: number,
  options: EdgeBackOptions = EDGE_BACK,
): boolean {
  if (!Number.isFinite(dx) || dx <= 0) return false;
  if (Number.isFinite(width) && width > 0 && dx >= width * options.distanceRatio) return true;
  return dx >= options.flingMinDistance && Number.isFinite(vx) && vx >= options.flingVelocity;
}

/** 跟手位移夹在 0～屏宽之间（不往左拖、不拖出屏幕）。 */
export function clampEdgeBackDx(dx: number, width: number): number {
  if (!Number.isFinite(dx) || dx <= 0) return 0;
  if (Number.isFinite(width) && width > 0) return Math.min(dx, width);
  return dx;
}

// ── 右边缘左滑（右手拇指）────────────────────────────────────────────────
// 左手拇指顺手的是左边缘往右划；右手拿手机时拇指在右边，往左划才顺。两边是同一套阈值，镜像判定。

export type EdgeSide = 'left' | 'right';
/** 'left'：只认左边缘（原来的行为）；'both'：左右边缘都认。 */
export type EdgeSides = 'left' | 'both';

/** 起手点在哪一侧的边缘；都不是返回 null。不知道屏宽时只认左边。 */
export function edgeBackSideOf(
  startX: number,
  width: number,
  edgeWidth: number = EDGE_BACK.edgeWidth,
): EdgeSide | null {
  if (isEdgeBackStart(startX, edgeWidth)) return 'left';
  if (!Number.isFinite(startX) || !Number.isFinite(width) || width <= 0) return null;
  return startX <= width && startX >= width - edgeWidth ? 'right' : null;
}

/** 朝「返回」方向的位移 / 速度：左边缘往右为正，右边缘往左为正。 */
export function towardBack(side: EdgeSide, d: number): number {
  return side === 'left' ? d : -d;
}

/** 要不要接管、从哪一侧接管：边缘起手，而且明确地朝屏幕中间横拖。 */
export function claimEdgeBackSide(
  startX: number,
  dx: number,
  dy: number,
  width: number,
  sides: EdgeSides = 'both',
  options: EdgeBackOptions = EDGE_BACK,
): EdgeSide | null {
  const side = edgeBackSideOf(startX, width, options.edgeWidth);
  if (side === null || (side === 'right' && sides === 'left')) return null;
  if (!Number.isFinite(dx) || !Number.isFinite(dy)) return null;
  const d = towardBack(side, dx);
  return d > options.claimSlop && d > Math.abs(dy) * options.horizontalRatio ? side : null;
}

/** 跟手的 translateX：左边缘往右跟（0～屏宽），右边缘往左跟（-屏宽～0）。 */
export function edgeBackTranslate(side: EdgeSide, dx: number, width: number): number {
  const d = clampEdgeBackDx(towardBack(side, dx), width);
  return side === 'left' ? d : d === 0 ? 0 : -d;
}

/**
 * 阅读页自己的边缘划（松手才判定、不跟手，阈值是阅读页原来就有的）：
 * 左边缘 x<40 往右划过 60，或右边缘 x>屏宽-40 往左划过 60，横向至少是纵向的 2 倍。
 */
export const READER_EDGE_SWIPE = { edgeWidth: 40, minDistance: 60, horizontalRatio: 2 } as const;

export function isReaderEdgeSwipeBack(startX: number, dx: number, dy: number, width: number): boolean {
  if (![startX, dx, dy].every(Number.isFinite)) return false;
  const { edgeWidth, minDistance, horizontalRatio } = READER_EDGE_SWIPE;
  const passes = (d: number) => d > minDistance && d > Math.abs(dy) * horizontalRatio;
  if (startX < edgeWidth) return passes(dx);
  if (Number.isFinite(width) && width > 0 && startX > width - edgeWidth && startX <= width) return passes(-dx);
  return false;
}
