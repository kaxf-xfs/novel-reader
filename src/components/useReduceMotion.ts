/**
 * 系统「减弱动态效果」开关（读一次 + 监听变化）。
 * 返回 ref，手势回调里可以直接同步读，不用等下一次渲染。
 */

import { useEffect, useRef, type RefObject } from 'react';
import { AccessibilityInfo } from 'react-native';

export function useReduceMotionRef(): RefObject<boolean> {
  const reduceMotion = useRef(false);
  useEffect(() => {
    let alive = true;
    try {
      AccessibilityInfo.isReduceMotionEnabled?.()
        ?.then((on) => {
          if (alive) reduceMotion.current = !!on;
        })
        .catch(() => {});
      const sub = AccessibilityInfo.addEventListener?.('reduceMotionChanged', (on) => {
        reduceMotion.current = !!on;
      });
      return () => {
        alive = false;
        sub?.remove?.();
      };
    } catch {
      // 拿不到这个开关就按「没开」处理，不影响手势本身。
      return () => {
        alive = false;
      };
    }
  }, []);
  return reduceMotion;
}
