/**
 * 功能区内部的页面栈：新页面从右边滑进来，下面那页稍微左移变暗；
 * 返回时反过来；从屏幕左缘往右拖可以跟手返回（和 iOS 系统手势一致）。
 *
 * 不引入导航库（它们依赖的手势 / 屏幕原生模块安装包里没有），用 RN 自带的
 * Animated + PanResponder 实现，够用且可以走 OTA。
 */

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Animated, Easing, PanResponder, StyleSheet, View, useWindowDimensions } from 'react-native';

import { useReduceMotionRef } from '../components/useReduceMotion';
import { EDGE_BACK, shouldClaimEdgeBack, shouldCompleteEdgeBack } from '../lib/gesture/edgeBack';
import type { DataContext, Novel } from '../lib/writer/types';
import { NAV_HEIGHT, insets } from './theme';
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
  /** 0 = 完全进场，1 = 完全在屏幕右侧之外。 */
  x: Animated.Value;
}

/** 左缘手势条宽度和全屏页面的边缘返回判定共用同一套数字。 */
const EDGE_WIDTH = EDGE_BACK.edgeWidth;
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

  // 左缘右滑返回（手势条本身就在左缘，所以起手点按 0 算；判定阈值和全屏页面共用）
  const pan = useMemo(
    () =>
      PanResponder.create({
        onMoveShouldSetPanResponder: (_, g) =>
          entriesRef.current.length > 1 && !busy.current && shouldClaimEdgeBack(0, g.dx, g.dy),
        onPanResponderMove: (_, g) => {
          if (reduceMotion.current) return;
          const top = entriesRef.current[entriesRef.current.length - 1];
          top.x.setValue(Math.min(1, Math.max(0, g.dx / width)));
        },
        onPanResponderRelease: (_, g) => {
          const top = entriesRef.current[entriesRef.current.length - 1];
          if (shouldCompleteEdgeBack(g.dx, g.vx, width)) {
            if (reduceMotion.current) {
              removeTop(top.key);
              return;
            }
            busy.current = true;
            animate(top.x, 1, () => removeTop(top.key));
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
          const translateX = Animated.add(
            entry.x.interpolate({ inputRange: [0, 1], outputRange: [0, width] }),
            above ? above.x.interpolate({ inputRange: [0, 1], outputRange: [-width * PARALLAX, 0] }) : new Animated.Value(0),
          );
          return (
            <Animated.View
              key={entry.key}
              style={[StyleSheet.absoluteFill, i > 0 && styles.shadow, hidden && styles.hidden, { transform: [{ translateX }] }]}
              pointerEvents={isTop ? 'auto' : 'none'}
              accessibilityElementsHidden={!isTop}
              importantForAccessibility={isTop ? 'auto' : 'no-hide-descendants'}
            >
              <FocusContext.Provider value={isTop}>{render(entry.route)}</FocusContext.Provider>
              {above && (
                <Animated.View
                  pointerEvents="none"
                  style={[StyleSheet.absoluteFill, styles.dim, { opacity: above.x.interpolate({ inputRange: [0, 1], outputRange: [0.1, 0] }) }]}
                />
              )}
              {isTop && i > 0 && <View style={styles.edge} {...pan.panHandlers} />}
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
  // 从导航栏下面开始：这条看不见的边会挡住它底下的点击，不能压在返回按钮上
  edge: { position: 'absolute', left: 0, top: insets.top + NAV_HEIGHT, bottom: 0, width: EDGE_WIDTH },
});
