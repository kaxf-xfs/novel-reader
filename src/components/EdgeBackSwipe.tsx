/**
 * 全屏页面外壳：从左边缘往右拖，整页跟着手指走；松手时拖够距离或够快就
 * 调 onBack，否则弹回。
 *
 * 手势在捕获阶段判定，只认左边缘起手、以横向为主的那一下：页面里的点按、
 * 纵向滚动、横向拖动（比如全书地图的天际线）都不受影响。
 * 系统开了「减弱动态效果」时不跟手，达标后直接 onBack。
 */

import { useEffect, useRef, type ReactNode } from 'react';
import {
  Animated,
  Easing,
  PanResponder,
  Platform,
  StyleSheet,
  View,
  useWindowDimensions,
  type StyleProp,
  type ViewStyle,
} from 'react-native';

import {
  clampEdgeBackDx,
  shouldClaimEdgeBack,
  shouldCompleteEdgeBack,
} from '../lib/gesture/edgeBack';
import { useReduceMotionRef } from './useReduceMotion';

const NATIVE_DRIVER = Platform.OS !== 'web';

export interface EdgeBackSwipeProps {
  onBack: () => void;
  children: ReactNode;
  /** 默认 true。关掉时完全不接管手势。 */
  enabled?: boolean;
  /** 页面滑开后露出的底色，一般传当前主题背景。 */
  backdropColor?: string;
  style?: StyleProp<ViewStyle>;
  testID?: string;
}

export function EdgeBackSwipe({
  onBack,
  children,
  enabled = true,
  backdropColor = '#000',
  style,
  testID = 'edge-back',
}: EdgeBackSwipeProps) {
  const { width } = useWindowDimensions();
  const tx = useRef(new Animated.Value(0)).current;
  const reduceMotion = useReduceMotionRef();
  const closing = useRef(false);
  const finishTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  // 手势回调里读最新的 props，不用因为回调变了重建 PanResponder。
  const latest = useRef({ onBack, enabled, width });
  latest.current = { onBack, enabled, width };

  useEffect(
    () => () => {
      if (finishTimer.current) clearTimeout(finishTimer.current);
    },
    [],
  );

  const pan = useRef(
    PanResponder.create({
      onMoveShouldSetPanResponderCapture: (_, g) =>
        latest.current.enabled && !closing.current && shouldClaimEdgeBack(g.x0, g.dx, g.dy),
      onPanResponderTerminationRequest: () => false,
      onPanResponderMove: (_, g) => {
        if (reduceMotion.current) return;
        tx.setValue(clampEdgeBackDx(g.dx, latest.current.width));
      },
      onPanResponderRelease: (_, g) => {
        const w = latest.current.width;
        if (shouldCompleteEdgeBack(g.dx, g.vx, w)) {
          closing.current = true;
          const fire = () => {
            if (finishTimer.current) {
              clearTimeout(finishTimer.current);
              finishTimer.current = null;
            }
            latest.current.onBack();
          };
          if (reduceMotion.current) {
            tx.setValue(0);
            fire();
            return;
          }
          Animated.timing(tx, {
            toValue: Math.max(w, 1),
            duration: 180,
            easing: Easing.out(Easing.quad),
            useNativeDriver: NATIVE_DRIVER,
          }).start(({ finished }) => finished && fire());
          // 动画被打断时完成回调可能不来，留个兜底，保证一定返回。
          finishTimer.current = setTimeout(fire, 260);
          return;
        }
        if (reduceMotion.current) tx.setValue(0);
        else
          Animated.spring(tx, {
            toValue: 0,
            damping: 24,
            stiffness: 280,
            mass: 0.9,
            useNativeDriver: NATIVE_DRIVER,
          }).start();
      },
      onPanResponderTerminate: () => {
        if (reduceMotion.current) {
          tx.setValue(0);
          return;
        }
        Animated.timing(tx, {
          toValue: 0,
          duration: 160,
          easing: Easing.out(Easing.quad),
          useNativeDriver: NATIVE_DRIVER,
        }).start();
      },
    }),
  ).current;

  return (
    <View testID={testID} style={[styles.root, { backgroundColor: backdropColor }, style]}>
      <Animated.View
        style={[styles.page, { transform: [{ translateX: tx }] }]}
        {...pan.panHandlers}
      >
        {children}
      </Animated.View>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  page: {
    flex: 1,
    shadowColor: '#000',
    shadowOpacity: 0.16,
    shadowRadius: 14,
    shadowOffset: { width: -4, height: 0 },
  },
});
