// react-native-svg 的网页替身：直接画成浏览器自己的 <svg>，图标、关系图在截图里看得见。
// 只接了界面里用到的几种元素；onPress → onClick，testID → data-testid。
import { createElement, type ReactNode } from 'react';

type Props = Record<string, unknown> & { children?: ReactNode };

function make(tag: string) {
  return function SvgNode({ onPress, testID, children, ...rest }: Props) {
    const extra: Record<string, unknown> = {};
    if (onPress) extra.onClick = onPress;
    if (testID) extra['data-testid'] = testID;
    return createElement(tag, { ...rest, ...extra }, children);
  };
}

export const Svg = make('svg');
export const Circle = make('circle');
export const Line = make('line');
export const G = make('g');
export const Text = make('text');
export const Path = make('path');
export const Rect = make('rect');
export default Svg;
