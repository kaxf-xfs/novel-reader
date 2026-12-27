/**
 * AI 写作功能区的图标：一套 1.6 线宽的线性图标，用 react-native-svg 画
 * （App 里已有这个原生模块）。统一 24 视框、圆头圆角，颜色由外面传。
 */

import Svg, { Circle, Path } from 'react-native-svg';

export type IconName =
  | 'back'
  | 'chevronRight'
  | 'chevronUp'
  | 'chevronDown'
  | 'close'
  | 'plus'
  | 'search'
  | 'more'
  | 'list'
  | 'refresh'
  | 'link'
  | 'linkOff'
  | 'check'
  | 'alert'
  | 'pen'
  | 'quill'
  | 'book'
  | 'type'
  | 'send'
  | 'arrowDown'
  | 'arrowUp'
  | 'trash'
  | 'sparkle'
  | 'undo'
  | 'chat'
  | 'bookmark'
  | 'people'
  | 'toEnd'
  | 'toStart';

const PATHS: Record<IconName, string[]> = {
  back: ['M15 5l-7 7 7 7'],
  chevronRight: ['M9 5l7 7-7 7'],
  chevronUp: ['M5 15l7-7 7 7'],
  chevronDown: ['M5 9l7 7 7-7'],
  close: ['M6 6l12 12', 'M18 6L6 18'],
  plus: ['M12 5v14', 'M5 12h14'],
  search: ['M11 18a7 7 0 1 0 0-14 7 7 0 0 0 0 14z', 'M20 20l-3.6-3.6'],
  more: [],
  list: ['M8 6.5h12', 'M8 12h12', 'M8 17.5h12', 'M4 6.5h.01', 'M4 12h.01', 'M4 17.5h.01'],
  refresh: ['M19.5 12a7.5 7.5 0 1 1-2.3-5.4', 'M19.5 4.5v4h-4'],
  link: ['M10 14a4.5 4.5 0 0 0 6.4 0l2.8-2.8a4.5 4.5 0 0 0-6.4-6.4L11.6 6', 'M14 10a4.5 4.5 0 0 0-6.4 0l-2.8 2.8a4.5 4.5 0 0 0 6.4 6.4l1.2-1.2'],
  linkOff: ['M14 10a4.5 4.5 0 0 0-6.4 0l-2.8 2.8a4.5 4.5 0 0 0 5 7.3', 'M10 14a4.5 4.5 0 0 0 6.4 0l2.8-2.8a4.5 4.5 0 0 0-5-7.3', 'M4 4l16 16'],
  check: ['M5 12.5l4.5 4.5L19 7.5'],
  alert: ['M12 8.5v4.5', 'M12 16.5h.01', 'M10.3 4.3L2.9 17a2 2 0 0 0 1.7 3h14.8a2 2 0 0 0 1.7-3L13.7 4.3a2 2 0 0 0-3.4 0z'],
  pen: ['M4 20l1-4.5L16.5 4a2.1 2.1 0 0 1 3 0l.5.5a2.1 2.1 0 0 1 0 3L8.5 19 4 20z', 'M14.5 6l3.5 3.5'],
  quill: ['M20 4c-7 0-12 4-13.5 11L5 20', 'M20 4c0 6-3 10.5-9 12H7.2', 'M10.5 12.5h4.2'],
  book: ['M12 6.5C10.4 5.2 8 4.6 4.5 4.6v13.2c3.5 0 5.9.6 7.5 1.9 1.6-1.3 4-1.9 7.5-1.9V4.6c-3.5 0-5.9.6-7.5 1.9z', 'M12 6.5v13.2'],
  type: ['M5 7V5h14v2', 'M12 5v14', 'M9 19h6'],
  send: ['M12 19V5', 'M6 11l6-6 6 6'],
  arrowDown: ['M12 5v14', 'M6 13l6 6 6-6'],
  arrowUp: ['M12 19V5', 'M6 11l6-6 6 6'],
  trash: ['M5 7h14', 'M10 7V5h4v2', 'M7 7l.8 12h8.4L17 7', 'M10.5 11v5', 'M13.5 11v5'],
  sparkle: ['M12 4l1.6 4.4L18 10l-4.4 1.6L12 16l-1.6-4.4L6 10l4.4-1.6L12 4z', 'M18.5 15.5l.7 1.8 1.8.7-1.8.7-.7 1.8-.7-1.8-1.8-.7 1.8-.7.7-1.8z'],
  undo: ['M9 7L4.5 11.5 9 16', 'M4.5 11.5H14a5.5 5.5 0 0 1 0 11h-2'],
  chat: ['M5 6.5A2.5 2.5 0 0 1 7.5 4h9A2.5 2.5 0 0 1 19 6.5v6a2.5 2.5 0 0 1-2.5 2.5H11l-4.5 4v-4A2.5 2.5 0 0 1 5 12.5v-6z', 'M9 8.5h6', 'M9 11.5h3.5'],
  bookmark: ['M7.5 4.5h9a1 1 0 0 1 1 1V20l-5.5-4-5.5 4V5.5a1 1 0 0 1 1-1z'],
  people: ['M9.2 11.2a3.3 3.3 0 1 0 0-6.6 3.3 3.3 0 0 0 0 6.6z', 'M3.4 19.4c.3-3 2.7-4.9 5.8-4.9s5.5 1.9 5.8 4.9', 'M15.6 4.9a3.3 3.3 0 0 1 0 6', 'M17.6 14.9c1.7.7 2.8 2.3 3 4.5'],
  toEnd: ['M12 4.5v10.5', 'M7 10.5l5 5 5-5', 'M5.5 19.5h13'],
  toStart: ['M12 19.5V9', 'M7 13.5l5-5 5 5', 'M5.5 4.5h13'],
};

interface IconProps {
  name: IconName;
  size?: number;
  color: string;
  strokeWidth?: number;
}

export function Icon({ name, size = 22, color, strokeWidth = 1.6 }: IconProps) {
  if (name === 'more') {
    return (
      <Svg width={size} height={size} viewBox="0 0 24 24">
        <Circle cx={5.5} cy={12} r={1.6} fill={color} />
        <Circle cx={12} cy={12} r={1.6} fill={color} />
        <Circle cx={18.5} cy={12} r={1.6} fill={color} />
      </Svg>
    );
  }
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill="none">
      {PATHS[name].map((d, i) => (
        <Path key={i} d={d} stroke={color} strokeWidth={strokeWidth} strokeLinecap="round" strokeLinejoin="round" />
      ))}
    </Svg>
  );
}
