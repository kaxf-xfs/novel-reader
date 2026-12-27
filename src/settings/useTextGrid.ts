import { useMemo } from 'react';
import { useWindowDimensions } from 'react-native';

import type { TextGrid } from '../lib/settings/textGrid';

/**
 * 当前屏幕的像素倍数和系统字号倍数，给 `computeReaderStyles` 算安全行高用（见 lib/settings/textGrid.ts）。
 * 用户在 iOS 设置里改「更大字体」时会跟着变。
 */
export function useTextGrid(): TextGrid {
  const { scale, fontScale } = useWindowDimensions();
  return useMemo(() => ({ pixelRatio: scale, fontScale }), [scale, fontScale]);
}
