import {
  SHEET_DISMISS,
  clampSheetDy,
  pullDownOverscroll,
  sheetDismissDistance,
  shouldClaimSheetDrag,
  shouldDismissFromOverscroll,
  shouldDismissSheet,
} from '../sheetDismiss';

describe('底部面板下拉关闭：接管判定', () => {
  it('明确往下拖才接管', () => {
    expect(shouldClaimSheetDrag(0, 12)).toBe(true);
    expect(shouldClaimSheetDrag(5, 12)).toBe(true);
  });

  it('点按的抖动、往上推、横拖都不接管', () => {
    expect(shouldClaimSheetDrag(0, SHEET_DISMISS.claimSlop)).toBe(false);
    expect(shouldClaimSheetDrag(0, -30)).toBe(false);
    // 横向为主：留给拖动条 / 横滑列表 / 边缘返回
    expect(shouldClaimSheetDrag(20, 20)).toBe(false);
    expect(shouldClaimSheetDrag(-40, 30)).toBe(false);
  });

  it('非有限值不接管', () => {
    expect(shouldClaimSheetDrag(Number.NaN, 30)).toBe(false);
    expect(shouldClaimSheetDrag(0, Number.POSITIVE_INFINITY)).toBe(false);
  });
});

describe('底部面板下拉关闭：距离阈值', () => {
  it('按面板高度的 1/4，夹在 80～160 之间', () => {
    expect(sheetDismissDistance(480)).toBe(120);
    expect(sheetDismissDistance(200)).toBe(SHEET_DISMISS.minDistance);
    expect(sheetDismissDistance(780)).toBe(SHEET_DISMISS.maxDistance);
  });

  it('还没量到高度时用兜底值', () => {
    expect(sheetDismissDistance(0)).toBe(SHEET_DISMISS.fallbackDistance);
    expect(sheetDismissDistance(Number.NaN)).toBe(SHEET_DISMISS.fallbackDistance);
  });
});

describe('底部面板下拉关闭：松手判定', () => {
  it('拖够距离就关', () => {
    expect(shouldDismissSheet(160, 0, 780)).toBe(true);
    expect(shouldDismissSheet(159, 0, 780)).toBe(false);
    expect(shouldDismissSheet(80, 0, 200)).toBe(true);
    expect(shouldDismissSheet(79, 0, 200)).toBe(false);
  });

  it('往下一甩：短距离也关，但要真的拖出一小段', () => {
    expect(shouldDismissSheet(30, 1.2, 780)).toBe(true);
    expect(shouldDismissSheet(SHEET_DISMISS.flingMinDistance, SHEET_DISMISS.flingVelocity, 780)).toBe(true);
    expect(shouldDismissSheet(10, 2, 780)).toBe(false);
    expect(shouldDismissSheet(30, 0.5, 780)).toBe(false);
  });

  it('拖够了但松手前往上回甩，算反悔', () => {
    expect(shouldDismissSheet(200, -0.6, 780)).toBe(false);
    expect(shouldDismissSheet(200, -0.2, 780)).toBe(true);
  });

  it('没往下拖、非有限值都不关', () => {
    expect(shouldDismissSheet(0, 3, 780)).toBe(false);
    expect(shouldDismissSheet(-100, 3, 780)).toBe(false);
    expect(shouldDismissSheet(Number.NaN, 3, 780)).toBe(false);
    expect(shouldDismissSheet(30, Number.NaN, 780)).toBe(false);
    // 速度未知但距离够，照样关
    expect(shouldDismissSheet(200, Number.NaN, 780)).toBe(true);
  });

  it('跟手位移只往下', () => {
    expect(clampSheetDy(40)).toBe(40);
    expect(clampSheetDy(-40)).toBe(0);
    expect(clampSheetDy(Number.NaN)).toBe(0);
  });
});

describe('列表顶端继续下拉', () => {
  it('普通列表：offset 为负就是拉过头', () => {
    expect(pullDownOverscroll({ contentOffsetY: -70, contentHeight: 2000, layoutHeight: 600 })).toBe(70);
    expect(pullDownOverscroll({ contentOffsetY: 0, contentHeight: 2000, layoutHeight: 600 })).toBe(0);
    expect(pullDownOverscroll({ contentOffsetY: 300, contentHeight: 2000, layoutHeight: 600 })).toBe(0);
  });

  it('倒置列表：视觉顶端是列表末尾，offset 超过最大可滚距离才算', () => {
    const m = { contentHeight: 2000, layoutHeight: 600 };
    expect(pullDownOverscroll({ ...m, contentOffsetY: 1400 }, true)).toBe(0);
    expect(pullDownOverscroll({ ...m, contentOffsetY: 1470 }, true)).toBe(70);
    // 往视觉底部拉过头（offset 为负）不算
    expect(pullDownOverscroll({ ...m, contentOffsetY: -80 }, true)).toBe(0);
  });

  it('倒置列表内容不满一屏：offset 为正就是在视觉顶端拉过头', () => {
    expect(pullDownOverscroll({ contentOffsetY: 60, contentHeight: 300, layoutHeight: 600 }, true)).toBe(60);
  });

  it('非有限值当没拉', () => {
    expect(pullDownOverscroll({ contentOffsetY: Number.NaN, contentHeight: 1, layoutHeight: 1 })).toBe(0);
  });

  it('拉过 56pt 松手就关', () => {
    expect(shouldDismissFromOverscroll(SHEET_DISMISS.overscrollDistance)).toBe(true);
    expect(shouldDismissFromOverscroll(55)).toBe(false);
    expect(shouldDismissFromOverscroll(Number.NaN)).toBe(false);
  });
});
