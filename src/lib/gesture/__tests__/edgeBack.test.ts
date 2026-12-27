import {
  EDGE_BACK,
  clampEdgeBackDx,
  isEdgeBackStart,
  shouldClaimEdgeBack,
  shouldCompleteEdgeBack,
} from '../edgeBack';

describe('左边缘右滑返回：起手判定', () => {
  it('左边缘 28pt 以内（含边界）才算边缘起手', () => {
    expect(isEdgeBackStart(0)).toBe(true);
    expect(isEdgeBackStart(12)).toBe(true);
    expect(isEdgeBackStart(EDGE_BACK.edgeWidth)).toBe(true);
    expect(isEdgeBackStart(EDGE_BACK.edgeWidth + 0.1)).toBe(false);
    expect(isEdgeBackStart(-1)).toBe(false);
    expect(isEdgeBackStart(Number.NaN)).toBe(false);
  });

  it('边缘起手、横向明显往右拖才接管', () => {
    expect(shouldClaimEdgeBack(10, 12, 2)).toBe(true);
    // 横向不够明显：更像上下滚动
    expect(shouldClaimEdgeBack(10, 12, 12)).toBe(false);
    // 还没拖出抖动范围
    expect(shouldClaimEdgeBack(10, 8, 0)).toBe(false);
    expect(shouldClaimEdgeBack(10, -30, 0)).toBe(false);
  });

  it('非边缘起手不触发，哪怕拖得又长又横', () => {
    expect(shouldClaimEdgeBack(40, 200, 2)).toBe(false);
    expect(shouldClaimEdgeBack(120, 200, 2)).toBe(false);
    expect(shouldClaimEdgeBack(Number.NaN, 200, 0)).toBe(false);
  });

  it('非有限位移不接管', () => {
    expect(shouldClaimEdgeBack(10, Number.NaN, 0)).toBe(false);
    expect(shouldClaimEdgeBack(10, 30, Number.POSITIVE_INFINITY)).toBe(false);
  });
});

describe('左边缘右滑返回：松手判定', () => {
  const width = 300; // 三分之一 = 100

  it('拖过约三分之一屏宽就返回，不用快', () => {
    expect(shouldCompleteEdgeBack(100, 0, width)).toBe(true);
    expect(shouldCompleteEdgeBack(160, 0, width)).toBe(true);
    expect(shouldCompleteEdgeBack(99, 0, width)).toBe(false);
  });

  it('速度够快并且确实拖出了一段距离，也返回', () => {
    expect(shouldCompleteEdgeBack(40, 0.6, width)).toBe(true);
    expect(shouldCompleteEdgeBack(40, 0.59, width)).toBe(false);
    // 速度再快，只抖了 10pt 也不关，避免误触
    expect(shouldCompleteEdgeBack(10, 3, width)).toBe(false);
  });

  it('距离和速度都不够就弹回', () => {
    expect(shouldCompleteEdgeBack(60, 0.2, width)).toBe(false);
    expect(shouldCompleteEdgeBack(0, 5, width)).toBe(false);
    expect(shouldCompleteEdgeBack(-40, 5, width)).toBe(false);
    expect(shouldCompleteEdgeBack(Number.NaN, 1, width)).toBe(false);
  });

  it('跟手位移夹在 0～屏宽之间', () => {
    expect(clampEdgeBackDx(-20, width)).toBe(0);
    expect(clampEdgeBackDx(80, width)).toBe(80);
    expect(clampEdgeBackDx(500, width)).toBe(width);
  });
});
