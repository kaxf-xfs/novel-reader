/**
 * 功能区内部的页面栈：新页面从右边滑进来，下面那页稍微左移变暗；
 * 返回时反过来；从屏幕左缘往右拖可以跟手返回（和 iOS 系统手势一致），
 * 从右缘往左拖也一样返回（右手单手拿手机时拇指在右边，页面跟着手指往左滑出去）。
 *
 * 不引入导航库（它们依赖的手势 / 屏幕原生模块安装包里没有），用 RN 自带的
 * Animated + PanResponder 实现，够用且可以走 OTA。
 */

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Animated, Easing, PanResponder, StyleSheet, View, useWindowDimensions } from 'react-native';

import { useReduceMotionRef } from '../components/useReduceMotion';
import { claimEdgeBackSide, shouldCompleteEdgeBack, towardBack, type EdgeSide } from '../lib/gesture/edgeBack';
import type { DataContext, Novel } from '../lib/writer/types';
import { NATIVE_DRIVER } from './ui';

export type Route =
  | { name: 'home' }
  | { name: 'saves'; novel: Novel }
  | { name: 'story'; ctx: DataContext; novelName: string; sessionName: string }
  | { name: 'directHome' }
  | { name: 'direct'; id: string; cardName: string; opening?: string };

interface Nav {
  push: (route: Route) => void;
  pop: () => void;
  /** 用新页面顶替当前页（比如建完存档直接进去，返回时不回到建档那步）。 */
  replace: (route: Route) => void;
  depth: number;
}

const NavContext = createContext<Nav | null>(null);

export function useNav(): Nav {
  const v = useContext(NavContext);
  if (!v) throw new Error('useNav must be used inside <Stack>');
  return v;
}

/** 当前页面是不是栈顶（不是栈顶时可以暂停轮询之类的活）。 */
const FocusContext = createContext(true);
export function useIsFocused(): boolean {
  return useContext(FocusContext);
}

interface Entry {
  key: number;
  route: Route;
  /** 0 = 完全进场，1 = 完全在屏幕右侧之外，-1 = 完全在屏幕左侧之外（右缘左滑返回时往这边走）。 */
  x: Animated.Value;
}

const PARALLAX = 0.28;

interface StackProps {
  initial: Route;
  render: (route: Route) => ReactNode;
  onDepthChange?: (depth: number) => void;
}

export function Stack({ initial, render, onDepthChange }: StackProps) {
  const { width } = useWindowDimensions();
  const nextKey = useRef(1);
  const [entries, setEntries] = useState<Entry[]>(() => [{ key: 0, route: initial, x: new Animated.Value(0) }]);
  const entriesRef = useRef(entries);
  entriesRef.current = entries;
  const busy = useRef(false);
  const reduceMotion = useReduceMotionRef();

  useEffect(() => {
    onDepthChange?.(entries.length);
  }, [entries.length, onDepthChange]);

  const animate = (v: Animated.Value, toValue: number, done?: () => void) => {
    Animated.timing(v, {
      toValue,
      duration: 340,
      easing: Easing.bezier(0.22, 0.8, 0.26, 1),
      useNativeDriver: NATIVE_DRIVER,
    }).start(({ finished }) => finished && done?.());
  };

  const push = useCallback((route: Route) => {
    if (busy.current) return;
    busy.current = true;
    const entry: Entry = { key: nextKey.current++, route, x: new Animated.Value(1) };
    setEntries((prev) => [...prev, entry]);
    // 等新页面挂上去再动，第一帧就是在屏幕外
    requestAnimationFrame(() =>
      animate(entry.x, 0, () => {
        busy.current = false;
      }),
    );
    // 动画被打断时也别把导航锁死
    setTimeout(() => {
      busy.current = false;
    }, 500);
  }, []);

  const removeTop = useCallback((key: number) => {
    setEntries((prev) => (prev.length > 1 && prev[prev.length - 1].key === key ? prev.slice(0, -1) : prev));
    busy.current = false;
  }, []);

  const pop = useCallback(() => {
    const list = entriesRef.current;
    if (list.length <= 1 || busy.current) return;
    busy.current = true;
    const top = list[list.length - 1];
    animate(top.x, 1, () => removeTop(top.key));
    setTimeout(() => removeTop(top.key), 500);
  }, [removeTop]);

  const replace = useCallback((route: Route) => {
    setEntries((prev) => {
      const top = prev[prev.length - 1];
      return [...prev.slice(0, -1), { key: nextKey.current++, route, x: top.x }];
    });
  }, []);

  const nav = useMemo<Nav>(() => ({ push, pop, replace, depth: entries.length }), [push, pop, replace, entries.length]);

  // 边缘横划返回：左缘往右、右缘往左都认（判定和全屏页面的 EdgeBackSwipe 共用同一套阈值）。
  // 在捕获阶段判定，只认边缘起手、朝屏幕中间横拖的那一下：页面里的点按、上下滚动不受影响，
  // 也不用在边上压一条看不见的手势条去挡住底下的按钮。
  const side = useRef<EdgeSide>('left');
  const pan = useMemo(
    () =>
      PanResponder.create({
        onMoveShouldSetPanResponderCapture: (_, g) => {
          if (entriesRef.current.length <= 1 || busy.current) return false;
          // 起手点 = 手指现在的位置 - 已经挪过的距离（接管之前 g.x0 还是 0，不能用）。
          const claimed = claimEdgeBackSide(g.moveX - g.dx, g.dx, g.dy, width);
          if (claimed === null) return false;
          side.current = claimed;
          return true;
        },
        onPanResponderTerminationRequest: () => false,
        onPanResponderMove: (_, g) => {
          if (reduceMotion.current) return;
          const top = entriesRef.current[entriesRef.current.length - 1];
          const d = Math.min(1, Math.max(0, towardBack(side.current, g.dx) / width));
          top.x.setValue(side.current === 'left' ? d : -d);
        },
        onPanResponderRelease: (_, g) => {
          const top = entriesRef.current[entriesRef.current.length - 1];
          const s = side.current;
          if (shouldCompleteEdgeBack(towardBack(s, g.dx), towardBack(s, g.vx), width)) {
            if (reduceMotion.current) {
              removeTop(top.key);
              return;
            }
            busy.current = true;
            animate(top.x, s === 'left' ? 1 : -1, () => removeTop(top.key));
            setTimeout(() => removeTop(top.key), 500);
          } else if (!reduceMotion.current) {
            animate(top.x, 0);
          }
        },
        onPanResponderTerminate: () => {
          if (reduceMotion.current) return;
          const top = entriesRef.current[entriesRef.current.length - 1];
          animate(top.x, 0);
        },
      }),
    [width, removeTop, reduceMotion],
  );

  return (
    <NavContext.Provider value={nav}>
      <View style={styles.root}>
        {entries.map((entry, i) => {
          const above = entries[i + 1];
          const isTop = i === entries.length - 1;
          // 只渲染最上面两层：再下面的页面保持挂载但不参与绘制
          const hidden = i < entries.length - 2;
          // 上面那页往哪边滑出去（x 走到 1 或 -1），底下这页都是从稍微偏左的位置回到原位、由暗变亮。
          const translateX = Animated.add(
            entry.x.interpolate({ inputRange: [-1, 0, 1], outputRange: [-width, 0, width] }),
            above
              ? above.x.interpolate({ inputRange: [-1, 0, 1], outputRange: [0, -width * PARALLAX, 0] })
              : new Animated.Value(0),
          );
          const swipeable = isTop && i > 0;
          return (
            <Animated.View
              key={entry.key}
              style={[StyleSheet.absoluteFill, i > 0 && styles.shadow, hidden && styles.hidden, { transform: [{ translateX }] }]}
              pointerEvents={isTop ? 'auto' : 'none'}
              accessibilityElementsHidden={!isTop}
              importantForAccessibility={isTop ? 'auto' : 'no-hide-descendants'}
              testID={swipeable ? 'stack-top-page' : undefined}
              {...(swipeable ? pan.panHandlers : null)}
            >
              <FocusContext.Provider value={isTop}>{render(entry.route)}</FocusContext.Provider>
              {above && (
                <Animated.View
                  pointerEvents="none"
                  style={[StyleSheet.absoluteFill, styles.dim, { opacity: above.x.interpolate({ inputRange: [-1, 0, 1], outputRange: [0, 0.1, 0] }) }]}
                />
              )}
            </Animated.View>
          );
        })}
      </View>
    </NavContext.Provider>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, overflow: 'hidden' },
  hidden: { opacity: 0 },
  dim: { backgroundColor: '#000' },
  shadow: {
    shadowColor: '#000',
    shadowOpacity: 0.12,
    shadowRadius: 16,
    shadowOffset: { width: -4, height: 0 },
  },
});
