/**
 * 底部面板「往下拖就关」，阅读页的各个底部面板共用（判定阈值在 lib/gesture/sheetDismiss）。
 *
 * 用法：
 *   const drag = useSheetDrag({ visible, onDismiss: onClose });
 *   <Animated.View style={[styles.backdrop, drag.backdropStyle]}>…</Animated.View>
 *   <Animated.View onLayout={drag.onSheetLayout} style={[styles.sheet, drag.sheetStyle]}>
 *     <View {...drag.handlers}>把手 / 标题行（或整张不滚动的面板）</View>
 *     <FlatList {...drag.scrollProps()} />   ← 列表滚到顶后继续下拉也能关
 *   </Animated.View>
 *
 * - handlers：捕获阶段判定，只认明确往下的拖动，里面的按钮照常能点；起拖先收键盘，面板跟手，
 *   松手够远 / 够快就滑出去再 onDismiss，不够弹回。
 * - softHandlers：给输入栏那一块用：键盘弹着时往下划只收键盘（和系统习惯一样），键盘收着时同 handlers。
 * - 面板滑出去时遮罩跟着变淡，外层 Modal 自己的退场动画就看不见了，不会出现一条暗带往下滑。
 * - 系统开了「减弱动态效果」时不跟手，达标直接关。
 */
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  Animated,
  Easing,
  Keyboard,
  PanResponder,
  Platform,
  type GestureResponderHandlers,
  type LayoutChangeEvent,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
} from 'react-native';

import {
  clampSheetDy,
  pullDownOverscroll,
  shouldClaimSheetDrag,
  shouldDismissFromOverscroll,
  shouldDismissSheet,
} from '../lib/gesture/sheetDismiss';
import { useReduceMotionRef } from './useReduceMotion';

const NATIVE_DRIVER = Platform.OS !== 'web';

export interface SheetDragOptions {
  /** 面板现在开着没有（每次打开时把位置复原）。 */
  visible: boolean;
  onDismiss: () => void;
  /** 默认 true。关掉时完全不接管手势。 */
  enabled?: boolean;
  /** softHandlers 这一次要不要让开（比如手指是在输入框里起手的：移光标、滚输入框里的字）。 */
  isSoftBlocked?: () => boolean;
}

export interface SheetDrag {
  /** 套在面板（Animated.View）上：跟手往下的位移。 */
  sheetStyle: { transform: { translateY: Animated.Value }[] };
  /** 套在遮罩（Animated.View）上：面板往下走时跟着变淡。 */
  backdropStyle: { opacity: Animated.AnimatedInterpolation<number> };
  /** 面板的 onLayout：量高度，用来算「拖多远才关」。 */
  onSheetLayout: (e: LayoutChangeEvent) => void;
  /** 铺在把手 / 标题行（或整张不滚动的面板）上。 */
  handlers: GestureResponderHandlers;
  /** 铺在输入栏那一块：键盘弹着时只收键盘，不动面板。 */
  softHandlers: GestureResponderHandlers;
  /** 铺在面板里的滚动列表上：在顶端继续下拉、松手就关。inverted 列表传 true。 */
  scrollProps: (inverted?: boolean) => {
    onScrollEndDrag: (e: NativeSyntheticEvent<NativeScrollEvent>) => void;
  };
  /** 用动画把面板滑出去再 onDismiss（给代码里主动关用；点按钮直接 onClose 也行）。 */
  dismiss: () => void;
}

export function useSheetDrag({ visible, onDismiss, enabled = true, isSoftBlocked }: SheetDragOptions): SheetDrag {
  const ty = useRef(new Animated.Value(0)).current;
  const reduceMotion = useReduceMotionRef();
  const [height, setHeight] = useState(0);
  const heightRef = useRef(0);
  const closing = useRef(false);
  const keyboardUp = useRef(false);
  // 这一次拖动只是在收键盘（softHandlers 在键盘弹着时起手）。
  const keyboardOnly = useRef(false);
  const finishTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const latest = useRef({ onDismiss, enabled, isSoftBlocked });
  latest.current = { onDismiss, enabled, isSoftBlocked };

  // 每次打开都从原位开始（上次是拖下去关的，位移还停在屏幕外）。在绘制前复原，不会闪一帧。
  useLayoutEffect(() => {
    if (visible) {
      ty.setValue(0);
      closing.current = false;
    }
  }, [visible, ty]);

  useEffect(() => {
    const showEvent = Platform.OS === 'ios' ? 'keyboardWillShow' : 'keyboardDidShow';
    const hideEvent = Platform.OS === 'ios' ? 'keyboardWillHide' : 'keyboardDidHide';
    const a = Keyboard.addListener(showEvent, () => {
      keyboardUp.current = true;
    });
    const b = Keyboard.addListener(hideEvent, () => {
      keyboardUp.current = false;
    });
    return () => {
      a.remove();
      b.remove();
      if (finishTimer.current) clearTimeout(finishTimer.current);
    };
  }, []);

  const api = useMemo(() => {
    const springBack = () => {
      if (reduceMotion.current) {
        ty.setValue(0);
        return;
      }
      Animated.spring(ty, { toValue: 0, damping: 24, stiffness: 280, mass: 0.9, useNativeDriver: NATIVE_DRIVER }).start();
    };

    const dismiss = () => {
      if (closing.current) return;
      closing.current = true;
      Keyboard.dismiss();
      let fired = false;
      const fire = () => {
        if (fired) return;
        fired = true;
        if (finishTimer.current) {
          clearTimeout(finishTimer.current);
          finishTimer.current = null;
        }
        latest.current.onDismiss();
      };
      if (reduceMotion.current) {
        fire();
        return;
      }
      // 滑到面板高度再多一点（遮罩同时淡到 0），然后交给外面关掉。
      const to = (heightRef.current > 0 ? heightRef.current : 600) + 40;
      Animated.timing(ty, { toValue: to, duration: 200, easing: Easing.out(Easing.quad), useNativeDriver: NATIVE_DRIVER }).start(
        ({ finished }) => finished && fire(),
      );
      // 动画被打断时完成回调可能不来，留个兜底，保证一定关掉。
      finishTimer.current = setTimeout(fire, 300);
    };

    const make = (soft: boolean) =>
      PanResponder.create({
        onMoveShouldSetPanResponderCapture: (_, g) =>
          latest.current.enabled &&
          !closing.current &&
          !(soft && latest.current.isSoftBlocked?.()) &&
          shouldClaimSheetDrag(g.dx, g.dy),
        onPanResponderGrant: () => {
          keyboardOnly.current = soft && keyboardUp.current;
          Keyboard.dismiss();
        },
        onPanResponderTerminationRequest: () => false,
        onPanResponderMove: (_, g) => {
          if (keyboardOnly.current || reduceMotion.current) return;
          ty.setValue(clampSheetDy(g.dy));
        },
        onPanResponderRelease: (_, g) => {
          if (keyboardOnly.current) {
            keyboardOnly.current = false;
            return;
          }
          if (shouldDismissSheet(g.dy, g.vy, heightRef.current)) dismiss();
          else springBack();
        },
        onPanResponderTerminate: () => {
          keyboardOnly.current = false;
          springBack();
        },
      });

    const scrollProps = (inverted = false) => ({
      onScrollEndDrag: (e: NativeSyntheticEvent<NativeScrollEvent>) => {
        if (!latest.current.enabled) return;
        const n = e.nativeEvent;
        const pull = pullDownOverscroll(
          {
            contentOffsetY: n.contentOffset?.y ?? 0,
            contentHeight: n.contentSize?.height ?? 0,
            layoutHeight: n.layoutMeasurement?.height ?? 0,
          },
          inverted,
        );
        if (shouldDismissFromOverscroll(pull)) dismiss();
      },
    });

    return {
      handlers: make(false).panHandlers,
      softHandlers: make(true).panHandlers,
      scrollProps,
      dismiss,
    };
  }, [ty, reduceMotion]);

  const onSheetLayout = (e: LayoutChangeEvent) => {
    const h = e.nativeEvent.layout.height;
    heightRef.current = h;
    if (Math.abs(h - height) > 1) setHeight(h);
  };

  const backdropStyle = useMemo(
    () => ({
      opacity: ty.interpolate({ inputRange: [0, Math.max(height, 1)], outputRange: [1, 0], extrapolate: 'clamp' }),
    }),
    [ty, height],
  );

  return {
    sheetStyle: { transform: [{ translateY: ty }] },
    backdropStyle,
    onSheetLayout,
    ...api,
  };
}
