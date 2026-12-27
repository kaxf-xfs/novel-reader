// react-native-svg 的网页替身：直接画成浏览器自己的 <svg>。只接了界面里用到的那几个属性。
import { createElement, type ReactNode } from 'react';

type Props = Record<string, unknown> & { children?: ReactNode };

/** RN 的属性名 → SVG 的属性名（React 的 DOM 属性本来就是驼峰，绝大多数原样传）。 */
function el(tag: string) {
  return function SvgEl({ children, testID, ...rest }: Props) {
    return createElement(tag, { ...rest, 'data-testid': testID }, children);
  };
}

export const Svg = el('svg');
export const Circle = el('circle');
export const Line = el('line');
export const G = el('g');
export const Text = el('text');
export const Path = el('path');
export const Rect = el('rect');
export default Svg;
