import {
  EDGE_BACK,
  claimEdgeBackSide,
  clampEdgeBackDx,
  edgeBackSideOf,
  edgeBackTranslate,
  isReaderEdgeSwipeBack,
  towardBack,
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

describe('右边缘左滑返回（右手拇指）', () => {
  const W = 390;

  it('起手在哪一侧：左 28pt / 右 28pt 以内，中间不算', () => {
    expect(edgeBackSideOf(10, W)).toBe('left');
    expect(edgeBackSideOf(W - 10, W)).toBe('right');
    expect(edgeBackSideOf(W - EDGE_BACK.edgeWidth, W)).toBe('right');
    expect(edgeBackSideOf(W - EDGE_BACK.edgeWidth - 0.1, W)).toBeNull();
    expect(edgeBackSideOf(W, W)).toBe('right');
    expect(edgeBackSideOf(W + 1, W)).toBeNull();
    expect(edgeBackSideOf(200, W)).toBeNull();
    // 不知道屏宽时只认左边
    expect(edgeBackSideOf(380, 0)).toBeNull();
    expect(edgeBackSideOf(Number.NaN, W)).toBeNull();
  });

  it('右边缘起手、横向往左拖才接管；往右拖不算', () => {
    expect(claimEdgeBackSide(W - 10, -12, 2, W)).toBe('right');
    expect(claimEdgeBackSide(W - 10, 30, 0, W)).toBeNull();
    expect(claimEdgeBackSide(W - 10, -12, 12, W)).toBeNull();
    expect(claimEdgeBackSide(W - 10, -8, 0, W)).toBeNull();
  });

  it('左边缘的判定和原来完全一样', () => {
    expect(claimEdgeBackSide(10, 12, 2, W)).toBe('left');
    expect(claimEdgeBackSide(10, -30, 0, W)).toBeNull();
    expect(claimEdgeBackSide(40, 200, 2, W)).toBeNull();
  });

  it('只开左边时右边缘不接管', () => {
    expect(claimEdgeBackSide(W - 10, -40, 0, W, 'left')).toBeNull();
    expect(claimEdgeBackSide(10, 40, 0, W, 'left')).toBe('left');
  });

  it('朝返回方向的位移：左边往右为正，右边往左为正', () => {
    expect(towardBack('left', 30)).toBe(30);
    expect(towardBack('right', -30)).toBe(30);
    expect(towardBack('right', 30)).toBe(-30);
  });

  it('右边缘松手判定和左边镜像', () => {
    expect(shouldCompleteEdgeBack(towardBack('right', -W / 3), towardBack('right', 0), W)).toBe(true);
    expect(shouldCompleteEdgeBack(towardBack('right', -40), towardBack('right', -0.8), W)).toBe(true);
    expect(shouldCompleteEdgeBack(towardBack('right', 40), towardBack('right', 0.8), W)).toBe(false);
  });

  it('跟手位移：右边缘往左跟，夹在 -屏宽～0', () => {
    expect(edgeBackTranslate('right', -50, W)).toBe(-50);
    expect(edgeBackTranslate('right', 50, W)).toBe(0);
    expect(edgeBackTranslate('right', -999, W)).toBe(-W);
    expect(edgeBackTranslate('left', 50, W)).toBe(50);
  });
});

describe('阅读页的快速边缘划（松手判定，不跟手）', () => {
  const W = 390;
  it('左边缘：保持原来的 x<40、dx>60、横向是纵向 2 倍', () => {
    expect(isReaderEdgeSwipeBack(20, 80, 10, W)).toBe(true);
    expect(isReaderEdgeSwipeBack(40, 80, 10, W)).toBe(false);
    expect(isReaderEdgeSwipeBack(20, 60, 0, W)).toBe(false);
    expect(isReaderEdgeSwipeBack(20, 80, 41, W)).toBe(false);
  });

  it('右边缘镜像：x>屏宽-40、往左 >60', () => {
    expect(isReaderEdgeSwipeBack(W - 20, -80, 10, W)).toBe(true);
    expect(isReaderEdgeSwipeBack(W - 40, -80, 10, W)).toBe(false);
    expect(isReaderEdgeSwipeBack(W - 20, 80, 10, W)).toBe(false);
    expect(isReaderEdgeSwipeBack(W - 20, -80, 41, W)).toBe(false);
    expect(isReaderEdgeSwipeBack(W - 20, -80, 10, 0)).toBe(false);
  });

  it('屏幕中间起手不算', () => {
    expect(isReaderEdgeSwipeBack(200, -150, 0, W)).toBe(false);
    expect(isReaderEdgeSwipeBack(200, 150, 0, W)).toBe(false);
  });
});
