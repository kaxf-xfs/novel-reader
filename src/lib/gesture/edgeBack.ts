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
