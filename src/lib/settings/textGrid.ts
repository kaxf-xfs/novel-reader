/**
 * 正文行高的「安全值」：放在像素格上方一点点，防 iOS 丢段落最后一行。
 *
 * RN 0.86（Expo SDK 57）的 iOS 新架构有个已知 bug（react/react-native#58970，上游 Yoga 已修，
 * 0.88.1 起带上；0.86 的补丁请求 reactwg/react-native-releases#1455 还没合）：
 *  - Yoga 把段落框对齐到像素格时，「下边 − 上边」是两个 float 相减。框跨过 2048、4096、…、32768
 *    这些 2 的幂时，两边的 float 精度不同，高度会比测出来的少一点点（如 256 → 255.998）。
 *  - iOS 画字时把这个高度直接当 TextKit 容器高度。N 行需要 N×行高，差一丝就放不下最后一行；
 *    容器的换行方式又是 NSLineBreakByClipping，结果是剩下的字全挤在上一行、被右边切掉，下面空一行。
 *
 * 办法（上游 issue 里两个生产 App 验证过的 JS 侧绕法）：让「实际行高」= 像素格上的值 + 0.001pt。
 * RN 测量时把 N 行的总高向上取到下一个像素格，于是框比 N 行实际需要的多出将近 1 像素
 * （1/3pt，减去 N×0.001），足够吃掉 Yoga 那一丝误差。肉眼看不出差别。
 * 实际行高 = 样式行高 × 系统字号倍数（iOS「更大字体」），所以要先乘上再取格、再除回去。
 * 一个 Text 里不超过约 300 行时都有余量（3x 屏，N×0.003 像素 < 1 像素）。
 *
 * 等项目升到带修复的 RN 版本，这个函数可以退回原值。
 */

export interface TextGrid {
  /** 屏幕像素倍数（iPhone 3x）。 */
  pixelRatio: number;
  /** 系统字号倍数（iOS 动态字体；RN 会把字号和行高都乘上它）。 */
  fontScale: number;
}

/** 默认按 3x 屏、系统字号不放大算。整数行高在任何像素倍数下都在格上，所以 2x 屏用默认值也安全。 */
export const DEFAULT_TEXT_GRID: TextGrid = { pixelRatio: 3, fontScale: 1 };

/** 多出来的那一点点。要比 Yoga 的 float 误差（32768 附近约 0.002pt 以内）小得多地「推上格」，又不能大到让多行累计超过 1 像素。 */
const SLACK = 0.001;

export function gridSafeLineHeight(lineHeight: number, grid: TextGrid = DEFAULT_TEXT_GRID): number {
  const { pixelRatio, fontScale } = grid;
  if (!(lineHeight > 0) || !(pixelRatio > 0) || !(fontScale > 0)) return lineHeight;
  const effective = lineHeight * fontScale;
  // 减一个极小值：本来就在格上的（如 32×3=96）不要因为浮点误差被推到下一格
  const onGrid = Math.ceil(effective * pixelRatio - 1e-6) / pixelRatio;
  return (onGrid + SLACK) / fontScale;
}
