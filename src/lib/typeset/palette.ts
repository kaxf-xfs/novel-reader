/**
 * 精排用到的派生色。阅读主题只有 6 个基础色（见 lib/settings/styles.ts），
 * 这里从它们算出对话色，不往主题里加新字段，也不在组件里散落色值。
 */

import type { Theme } from '../settings/styles';

function channel(hex: string, i: number): number {
  return parseInt(hex.replace('#', '').slice(i * 2, i * 2 + 2), 16);
}

/** 按比例混合两个 #rrggbb：t=0 得 a，t=1 得 b。 */
export function mixHex(a: string, b: string, t: number): string {
  const k = Math.min(Math.max(t, 0), 1);
  const out = [0, 1, 2].map((i) => {
    const v = Math.round(channel(a, i) * (1 - k) + channel(b, i) * k);
    return v.toString(16).padStart(2, '0');
  });
  return `#${out.join('')}`;
}

/** 相对亮度（WCAG 定义），0 最暗、1 最亮。 */
export function luminance(hex: string): number {
  const lin = (i: number) => {
    const c = channel(hex, i) / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * lin(0) + 0.7152 * lin(1) + 0.0722 * lin(2);
}

/** 两个颜色的对比度（WCAG），1–21。 */
export function contrastRatio(a: string, b: string): number {
  const la = luminance(a);
  const lb = luminance(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

/** 两个 #rrggbb 在 RGB 空间里的距离，0–441。 */
export function colorDistance(a: string, b: string): number {
  return Math.hypot(...[0, 1, 2].map((i) => channel(a, i) - channel(b, i)));
}

/**
 * 强调色掺进标题色的起始比例。浅色纸面上强调色（赭、靛）比深色底上显得浓，起点低一些。
 */
const MIX_START = { dark: 0.6, light: 0.48 } as const;
const MIX_STEP = 0.06;
const MIX_MAX = 0.9;
/** 和正文至少隔这么远，肉眼才认得出是两种字色。 */
const MIN_DISTANCE_FROM_BODY = 30;
/** 对背景的对比度下限（WCAG AA 的正文标准）。 */
const MIN_CONTRAST = 4.5;

const cache = new WeakMap<Theme, string>();

/**
 * 对话的字色：标题色和主题强调色各取一部分。
 * 叙述是正文色，对话带上强调色的色相（墨隐主题下是青瓷色，米黄主题下是赭色），
 * 靠色相分开而不是靠明暗——两者亮度接近，读久了不累。
 *
 * 比例不写死：有的主题强调色和正文本来就是一个色相（护眼绿），固定比例混出来和正文
 * 分不开。所以从起始比例往上加，加到和正文分得开为止；对比度不够了就停在上一档。
 */
export function dialogueColor(theme: Theme): string {
  const hit = cache.get(theme);
  if (hit) return hit;

  const onLight = luminance(theme.background) > 0.5;
  const start = onLight ? MIX_START.light : MIX_START.dark;
  let best = mixHex(theme.heading, theme.accent, start);
  for (let t = start; t <= MIX_MAX + 1e-9; t += MIX_STEP) {
    const c = mixHex(theme.heading, theme.accent, t);
    if (contrastRatio(c, theme.background) < MIN_CONTRAST) break;
    best = c;
    if (colorDistance(c, theme.text) >= MIN_DISTANCE_FROM_BODY) break;
  }
  cache.set(theme, best);
  return best;
}
