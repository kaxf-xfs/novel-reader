/**
 * AI 写作功能区的设计变量：颜色、字号、间距、圆角、动效。
 *
 * 两套配色，各管一摊：
 *  - 外壳（创作首页、存档列表）：和书架同一套浅色纸感（书架的色值原样搬过来），
 *    这样在「书架 / 创作」两个 tab 之间切换是同一个地方。
 *  - 阅读面（读章节、点行动卡）：跟着读者在「排版」里选的阅读主题走（暗夜 / 纯黑 /
 *    纸白 / 暖白 / 米黄 / 护眼），所有浮层、卡片的颜色都从那 6 个主题色推出来，
 *    不在组件里写死色值。
 *
 * 界面上的每个数字只在这里定义一次。
 */

import type { Theme } from '../lib/settings/styles';

// ── 颜色工具 ───────────────────────────────────────────────────────────────

function parseHex(hex: string): [number, number, number] {
  let h = hex.replace('#', '');
  if (h.length === 3) h = h.split('').map((c) => c + c).join('');
  const n = parseInt(h.slice(0, 6), 16);
  if (Number.isNaN(n)) return [0, 0, 0];
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

function toHex([r, g, b]: [number, number, number]): string {
  const c = (v: number) => Math.round(Math.min(255, Math.max(0, v))).toString(16).padStart(2, '0');
  return `#${c(r)}${c(g)}${c(b)}`;
}

/** 把 b 按 t（0～1）混进 a。 */
export function mix(a: string, b: string, t: number): string {
  const [ar, ag, ab] = parseHex(a);
  const [br, bg, bb] = parseHex(b);
  return toHex([ar + (br - ar) * t, ag + (bg - ag) * t, ab + (bb - ab) * t]);
}

export function alpha(hex: string, a: number): string {
  const [r, g, b] = parseHex(hex);
  return `rgba(${r}, ${g}, ${b}, ${a})`;
}

/** 相对亮度（0 黑～1 白）。 */
export function luminance(hex: string): number {
  const [r, g, b] = parseHex(hex).map((v) => {
    const c = v / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

export function contrastRatio(a: string, b: string): number {
  const la = luminance(a);
  const lb = luminance(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

/**
 * 把 color 一点点往 toward 靠，直到它和 against 的对比度够 min 为止。
 * 阅读主题里的强调色、次要文字色是给大块正文配的，直接拿来做小字和按钮
 * 在个别主题下不够清楚（米黄、护眼的次要文字只有 2.8:1），用它补到够。
 */
export function ensureContrast(color: string, against: string, min: number, toward: string): string {
  let c = color;
  for (let i = 0; i < 20 && contrastRatio(c, against) < min; i += 1) c = mix(c, toward, 0.08);
  return c;
}

// ── 配色 ───────────────────────────────────────────────────────────────────

export interface Palette {
  dark: boolean;
  /** 页面底色 */
  bg: string;
  /** 卡片、输入框：比底色浮起一层 */
  surface: string;
  /** 按下、选中的卡片：再浮一层 */
  surfaceRaised: string;
  /** 输入框的底：浅色主题下比页面更亮（像一张白纸），深色主题下和卡片一样 */
  field: string;
  /** 正文 */
  text: string;
  /** 标题：比正文更实 */
  heading: string;
  /** 次要文字 */
  muted: string;
  /** 更淡的辅助文字、占位符 */
  faint: string;
  /** 发丝分隔线 */
  hair: string;
  /** 卡片描边：比发丝线略实，保证未选中的卡在底色上看得见 */
  outline: string;
  /** 主色 */
  accent: string;
  /** 主色的浅底 */
  accentSoft: string;
  /** 压在主色上的文字 */
  onAccent: string;
  danger: string;
  dangerSoft: string;
  warn: string;
  warnSoft: string;
  /** 浮层背后的遮罩 */
  scrim: string;
  /** 骨架屏的底色 */
  skeleton: string;
}

/** 外壳：书架那套浅色纸感。色值与 LibraryScreen 的常量一一对应。 */
export const SHELL: Palette = {
  dark: false,
  bg: '#f5f4f0',
  surface: '#ffffff',
  surfaceRaised: '#fbfaf7',
  field: '#ffffff',
  text: '#1f1d19',
  heading: '#1f1d19',
  muted: '#7c766a',
  faint: '#a8a293',
  hair: '#eae7df',
  outline: '#dcd8cd',
  accent: '#2c7a6b',
  accentSoft: '#eaf3f0',
  onAccent: '#ffffff',
  danger: '#b23b2e',
  dangerSoft: '#f8ebe8',
  warn: '#9a6a1c',
  warnSoft: '#f7efdf',
  scrim: 'rgba(22, 20, 16, 0.38)',
  skeleton: '#ebe8e0',
};

/** 阅读面：从阅读主题推出一整套。 */
export function paletteFromTheme(theme: Theme): Palette {
  const dark = luminance(theme.background) < 0.3;
  const { background: bg, text, heading, subtle, border } = theme;
  const surface = mix(bg, text, dark ? 0.07 : 0.045);
  const surfaceRaised = mix(bg, text, dark ? 0.12 : 0.08);
  // 往「更实」的方向补对比度：深色主题往亮处走，浅色主题往暗处走
  const stronger = dark ? '#ffffff' : '#000000';
  // 强调色既当小字（压在卡片上）又当按钮底色（上面压字），两头都要够
  const onAccentLight = '#ffffff';
  const onAccentDark = mix(bg, '#000000', dark ? 0.2 : 0.75);
  let accent = ensureContrast(theme.accent, surfaceRaised, 4.5, stronger);
  const pickOn = (a: string) => (contrastRatio(a, onAccentLight) >= contrastRatio(a, onAccentDark) ? onAccentLight : onAccentDark);
  accent = ensureContrast(accent, pickOn(accent), 4.5, stronger);
  const dangerBase = dark ? '#e08a7c' : '#b23b2e';
  const warnBase = dark ? '#d9b06a' : '#8f6418';
  const dangerSoft = mix(bg, dangerBase, 0.13);
  const warnSoft = mix(bg, warnBase, 0.13);
  const muted = ensureContrast(subtle, surfaceRaised, 3.6, text);
  return {
    dark,
    bg,
    surface,
    surfaceRaised,
    field: dark ? surface : mix(bg, '#ffffff', 0.6),
    text,
    heading,
    muted,
    faint: mix(muted, bg, 0.35),
    hair: border,
    outline: mix(bg, text, dark ? 0.2 : 0.16),
    accent,
    accentSoft: mix(bg, accent, dark ? 0.2 : 0.14),
    onAccent: pickOn(accent),
    danger: ensureContrast(dangerBase, dangerSoft, 4.5, stronger),
    dangerSoft,
    warn: ensureContrast(warnBase, warnSoft, 4.5, stronger),
    warnSoft,
    scrim: dark ? 'rgba(0, 0, 0, 0.55)' : 'rgba(22, 20, 16, 0.38)',
    skeleton: mix(bg, text, dark ? 0.1 : 0.07),
  };
}

/** 四种场景的小圆点颜色（只用在圆点上，文字仍是次要文字色）。 */
export function sceneDotColor(type: string, p: Palette): string {
  switch (type) {
    case 'intimate':
      return p.dark ? '#d98a9c' : '#b8566e';
    case 'daily':
      return p.dark ? '#d9b06a' : '#a97a24';
    case 'perspective_switch':
      return p.dark ? '#9aa6dc' : '#5562a8';
    case 'plot':
    default:
      return p.accent;
  }
}

// ── 尺寸 ───────────────────────────────────────────────────────────────────

/** 4 的倍数。 */
export const space = { xs: 4, sm: 8, md: 12, lg: 16, xl: 20, xxl: 24, xxxl: 32 } as const;

export const radius = { sm: 8, md: 12, lg: 16, xl: 22, pill: 999 } as const;

/** 可点区域的最小边长。 */
export const HIT = 44;

/**
 * 安全区。项目没有装 safe-area 库（它是原生模块，加了要重出安装包），
 * 沿用 App 现有的做法：按带刘海 / 灵动岛的 iPhone 写死，和书架、阅读页同一组数。
 */
export const insets = { top: 54, bottom: 34 } as const;

/** 导航栏内容区高度（不含顶部安全区）。 */
export const NAV_HEIGHT = 44;
/** 底部 tab 栏内容区高度（不含底部安全区）。 */
export const TAB_HEIGHT = 50;
/** 页面左右留白。 */
export const GUTTER = 20;

/** 书名、章名用的衬线体（和书架封面同一款）。 */
export const SERIF = 'Songti SC';

export const type = {
  /** 页面大标题 */
  largeTitle: { fontSize: 28, lineHeight: 34, fontWeight: '700', letterSpacing: 1 },
  /** 书名、空状态的主句 */
  display: { fontSize: 22, lineHeight: 30, fontWeight: '600' },
  title: { fontSize: 18, lineHeight: 25, fontWeight: '600' },
  headline: { fontSize: 16, lineHeight: 22, fontWeight: '600' },
  body: { fontSize: 15, lineHeight: 22, fontWeight: '400' },
  callout: { fontSize: 14, lineHeight: 20, fontWeight: '400' },
  footnote: { fontSize: 13, lineHeight: 18, fontWeight: '400' },
  caption: { fontSize: 12, lineHeight: 16, fontWeight: '400' },
  /** 小号眉题：加字距的小字 */
  eyebrow: { fontSize: 11, lineHeight: 14, fontWeight: '700', letterSpacing: 1.6 },
} as const;

export const motion = {
  fast: 160,
  base: 240,
  slow: 360,
} as const;
