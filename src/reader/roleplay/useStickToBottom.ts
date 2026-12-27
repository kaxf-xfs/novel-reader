/**
 * 滚动列表的「贴底跟随」：读者本来就在最下面，新出的字才带着他往下走；他往上翻了，
 * 就一下都不动他。不用 maintainVisibleContentPosition（它在 iOS 上每次刷新都会按自己
 * 挑的锚点挪位置，会和手指抢）。
 *
 * 另有两个只在读者刚做完动作时用的滚动：jumpToEnd（发出一轮，结果就在最下面）、
 * keepPlace（点了「看更早的」，上面加了内容，把眼前这一屏留在原处）。
 */
import { useCallback, useMemo, useRef } from 'react';
import type { LayoutChangeEvent, NativeScrollEvent, NativeSyntheticEvent, ScrollView } from 'react-native';

/** 离底部这么近就算「贴着底」。 */
const NEAR_BOTTOM = 56;

export interface StickToBottom {
  ref: React.RefObject<ScrollView | null>;
  onScroll: (e: NativeSyntheticEvent<NativeScrollEvent>) => void;
  onContentSizeChange: (w: number, h: number) => void;
  onLayout: (e: LayoutChangeEvent) => void;
  /** 读者刚发出一轮：滚到最下面，之后跟着新出的字走。 */
  jumpToEnd: () => void;
  /** 接下来上面要加内容：加完把眼前这一屏留在原处。 */
  keepPlace: () => void;
}

/** @param follow false = 不自动跟（长文：读者从头读，字在下面长，不拽他）。 */
export function useStickToBottom(follow = true): StickToBottom {
  const ref = useRef<ScrollView | null>(null);
  const atBottom = useRef(true);
  const offsetY = useRef(0);
  const contentH = useRef(0);
  const keepFrom = useRef<number | null>(null);
  const followRef = useRef(follow);
  followRef.current = follow;

  const onScroll = useCallback((e: NativeSyntheticEvent<NativeScrollEvent>) => {
    const { contentOffset, contentSize, layoutMeasurement } = e.nativeEvent;
    offsetY.current = contentOffset.y;
    atBottom.current = contentSize.height - (contentOffset.y + layoutMeasurement.height) < NEAR_BOTTOM;
  }, []);

  const onContentSizeChange = useCallback((_w: number, h: number) => {
    const before = keepFrom.current;
    contentH.current = h;
    if (before !== null) {
      keepFrom.current = null;
      ref.current?.scrollTo({ y: offsetY.current + (h - before), animated: false });
      return;
    }
    if (followRef.current && atBottom.current) ref.current?.scrollToEnd({ animated: false });
  }, []);

  // 键盘弹起、输入框长高会让列表变矮：本来贴着底的，接着贴着
  const onLayout = useCallback((_e: LayoutChangeEvent) => {
    if (followRef.current && atBottom.current) ref.current?.scrollToEnd({ animated: false });
  }, []);

  const jumpToEnd = useCallback(() => {
    atBottom.current = true;
    setTimeout(() => ref.current?.scrollToEnd({ animated: true }), 60);
  }, []);

  const keepPlace = useCallback(() => {
    keepFrom.current = contentH.current;
  }, []);

  return useMemo(() => ({ ref, onScroll, onContentSizeChange, onLayout, jumpToEnd, keepPlace }), [onScroll, onContentSizeChange, onLayout, jumpToEnd, keepPlace]);
}
