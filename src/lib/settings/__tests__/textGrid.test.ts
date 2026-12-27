/**
 * 回归：iOS 上长段落「最后一行被挤到上一行、超出右边被切掉、下面空一行」（2026-12-26 创作区 #168 第 2 章）。
 *
 * 这里照 RN 0.86 的源码把出错的两步复刻成算术模型（见 docs/reports/2026-12-26-text-clip.md）：
 *  1. Yoga `roundLayoutResultsToPixelGrid`：段落框的高度 = 取整后的下边 − 取整后的上边，两个数都先变成 float
 *     再相减。框跨过 2048 / 4096 / … / 32768 这些 2 的幂时，上下两边的 float 精度不同，高度会少一点点
 *     （例如该是 256，给了 255.998）。
 *  2. `RCTParagraphComponentView` 拿这个高度当 TextKit 的容器高度画字；N 行需要 N×行高，差一丝就放不下最后一行，
 *     容器又是 NSLineBreakByClipping，于是剩下的字全挤到上一行、被右边切掉。
 * 测量那一步（容器高度无限、结果向上取到像素格）不受影响，所以框本身留够了 N 行的位置——截图里那行空白。
 */

import { DEFAULT_SETTINGS } from '../settings';
import { computeReaderStyles } from '../styles';
import { gridSafeLineHeight } from '../textGrid';

const f32 = Math.fround;

/** RN `_measureTextStorage`：N 行 × 实际行高，向上取到像素格。实际行高 = 样式行高 × 系统字号倍数。 */
function measuredHeight(lines: number, styleLineHeight: number, fontScale: number, scale: number): number {
  const used = lines * (styleLineHeight * fontScale);
  return f32(Math.ceil(used * scale) / scale);
}

function inexactEquals(a: number, b: number): boolean {
  return Math.abs(a - b) < 0.0001;
}

/** Yoga `roundValueToPixelGrid`（返回 float）。 */
function roundToGrid(value: number, scale: number, forceCeil: boolean, forceFloor: boolean): number {
  let scaled = value * scale;
  let frac = scaled % 1;
  if (frac < 0) frac += 1;
  if (inexactEquals(frac, 0)) scaled -= frac;
  else if (inexactEquals(frac, 1)) scaled = scaled - frac + 1;
  else if (forceCeil) scaled = scaled - frac + 1;
  else if (forceFloor) scaled -= frac;
  else scaled = scaled - frac + (frac >= 0.5 || inexactEquals(frac, 0.5) ? 1 : 0);
  return f32(scaled / scale);
}

/** Yoga 给文字节点（有 measure 函数）算出来的最终高度：两个 float 相减，结果再存成 float。 */
function yogaTextHeight(absTop: number, height: number, scale: number): number {
  const scaledH = height * scale;
  const fractional = !inexactEquals(Math.round(scaledH), scaledH);
  const bottom = roundToGrid(absTop + height, scale, fractional, !fractional);
  const top = roundToGrid(absTop, scale, false, true);
  return f32(bottom - top);
}

/** TextKit 能不能在这个高度里放下全部 N 行（放不下就丢最后一行）。 */
function drawsAllLines(absTop: number, lines: number, styleLineHeight: number, fontScale: number, scale: number): boolean {
  const h = yogaTextHeight(absTop, measuredHeight(lines, styleLineHeight, fontScale, scale), scale);
  return h >= lines * (styleLineHeight * fontScale);
}

const SCALE = 3; // iPhone 是 3x
const BOUNDARIES = [2048, 4096, 8192, 16384, 32768, 65536];
const FONT_SCALES = [1, 0.823, 0.882, 0.941, 1.118, 1.235, 1.353];

/** 跨过某个 2 的幂、且上边在 1/3 或 2/3 像素格上的段落位置（创作区章名下的发丝线是 1/3pt，会把整章挪到这种位置）。 */
function topsAcross(boundary: number, boxHeight: number, maxSamples = 120): number[] {
  const out: number[] = [];
  const first = Math.ceil((boundary - boxHeight) * SCALE);
  const last = boundary * SCALE - 1;
  const stride = Math.max(1, Math.floor((last - first) / maxSamples));
  for (let k = first; k <= last; k += stride) {
    // 每个取样点前后的 1/3、2/3 都试（只有上边不在整点上才会出错）
    for (const kk of [k, k + 1, k + 2]) if (kk <= last && kk % SCALE !== 0) out.push(kk / SCALE);
  }
  return out;
}

describe('iOS 段落丢最后一行（Yoga float 取整）', () => {
  it('模型能复现截图：8 行、行高 32、框跨过 32768 时最后一行放不下', () => {
    const top = 32768 - 100 + 1 / 3;
    expect(yogaTextHeight(top, 256, SCALE)).toBeLessThan(256);
    expect(drawsAllLines(top, 8, 32, 1, SCALE)).toBe(false);
    // 不跨 2 的幂就没事
    expect(drawsAllLines(30000 + 1 / 3, 8, 32, 1, SCALE)).toBe(true);
  });

  it('改之前：整数行高在边界附近确实会丢行（证明下面的扫描有意义）', () => {
    let dropped = 0;
    for (const b of BOUNDARIES) {
      for (const top of topsAcross(b, 8 * 32)) if (!drawsAllLines(top, 8, 32, 1, SCALE)) dropped++;
    }
    expect(dropped).toBeGreaterThan(0);
  });

  it('改之后：各种字号、行高倍数、系统字号、行数、边界位置都不丢行', () => {
    const failures: string[] = [];
    for (const fontSize of [14, 18, 20, 26]) {
      for (const mul of [1.4, 1.6, 1.8, 2.2]) {
        const base = Math.round(fontSize * mul);
        for (const fs of FONT_SCALES) {
          const lh = gridSafeLineHeight(base, { pixelRatio: SCALE, fontScale: fs });
          for (const lines of [1, 2, 8, 25, 60]) {
            const box = measuredHeight(lines, lh, fs, SCALE);
            for (const b of BOUNDARIES) {
              for (const top of topsAcross(b, box)) {
                if (!drawsAllLines(top, lines, lh, fs, SCALE)) failures.push(`${fontSize}/${mul}/${fs}/${lines}@${top}`);
              }
            }
          }
        }
      }
    }
    expect(failures).toEqual([]);
  });

  it('2x 屏同样不丢行', () => {
    const lh = gridSafeLineHeight(29, { pixelRatio: 2, fontScale: 1 });
    for (const b of BOUNDARIES) {
      for (let k = Math.ceil((b - 400) * 2); k < b * 2; k++) {
        const top = k / 2;
        const h = yogaTextHeight(top, measuredHeight(12, lh, 1, 2), 2);
        expect(h).toBeGreaterThanOrEqual(12 * lh);
      }
    }
  });
});

describe('gridSafeLineHeight', () => {
  it('整数行高只多 0.001pt，看不出来', () => {
    expect(gridSafeLineHeight(32, { pixelRatio: 3, fontScale: 1 })).toBeCloseTo(32.001, 6);
  });

  it('实际行高（乘上系统字号倍数后）落在像素格上方一点点', () => {
    for (const fs of FONT_SCALES) {
      const lh = gridSafeLineHeight(32, { pixelRatio: 3, fontScale: fs });
      const effective = lh * fs;
      const onGrid = Math.ceil(32 * fs * 3 - 1e-6) / 3;
      expect(effective).toBeCloseTo(onGrid + 0.001, 9);
    }
  });

  it('参数不合法时原样返回', () => {
    expect(gridSafeLineHeight(32, { pixelRatio: 0, fontScale: 1 })).toBe(32);
    expect(gridSafeLineHeight(32, { pixelRatio: 3, fontScale: NaN })).toBe(32);
  });
});

describe('computeReaderStyles 用的是安全行高', () => {
  it('正文和章名的行高都在像素格上方一点点', () => {
    const s = computeReaderStyles({ ...DEFAULT_SETTINGS, fontSize: 20, lineHeightMul: 1.6 });
    expect(s.paragraph.lineHeight).toBeCloseTo(32.001, 6);
    expect(s.heading.lineHeight).toBeCloseTo(Math.round(24 * 1.6) + 0.001, 6);
  });

  it('跟着系统字号倍数调整', () => {
    const s = computeReaderStyles({ ...DEFAULT_SETTINGS, fontSize: 20, lineHeightMul: 1.6 }, { pixelRatio: 3, fontScale: 1.118 });
    expect(s.paragraph.lineHeight * 1.118).toBeCloseTo(Math.ceil(32 * 1.118 * 3) / 3 + 0.001, 9);
  });
});
