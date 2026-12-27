/**
 * 在测试里模拟一次单指拖动，喂给 PanResponder（它从 touchHistory 算 dx/dy/vx/vy）。
 *
 * 走 RN 真实的响应链顺序：start capture → move capture（返回值 = 有没有接管）→ grant → move… → release。
 * target 必须是自己挂着这些回调的元素（按 testID 找挂了 panHandlers 的那个 View）。
 * 只模拟一根手指；时间戳按 stepMs 递增，速度 = 最后一步的位移 / stepMs。
 */
import { act, type fireEvent } from '@testing-library/react-native';

type Target = Parameters<typeof fireEvent>[0];

/**
 * 直接调元素上的响应链回调（不用 fireEvent：RNTL 发事件前会先问 onStartShouldSetResponder()，
 * PanResponder 只认拖动、不认按下，会被当成「不响应触摸」而整串事件都不发）。
 */
function call(target: Target, name: string, e: unknown): unknown {
  const handler = target.props[name] as ((ev: unknown) => unknown) | undefined;
  let ret: unknown;
  act(() => {
    ret = handler?.(e);
  });
  return ret;
}

interface Point {
  x: number;
  y: number;
}

export interface DragOptions {
  from: Point;
  to: Point;
  /** 拖动分几步（越多越慢）。默认 10。 */
  steps?: number;
  /** 每一步隔多少毫秒。默认 16。 */
  stepMs?: number;
}

function history(prev: Point, cur: Point, start: Point, prevT: number, t: number) {
  return {
    numberActiveTouches: 1,
    indexOfSingleActiveTouch: 0,
    mostRecentTimeStamp: t,
    touchBank: [
      {
        touchActive: true,
        startPageX: start.x,
        startPageY: start.y,
        startTimeStamp: 0,
        currentPageX: cur.x,
        currentPageY: cur.y,
        currentTimeStamp: t,
        previousPageX: prev.x,
        previousPageY: prev.y,
        previousTimeStamp: prevT,
      },
    ],
  };
}

function event(prev: Point, cur: Point, start: Point, prevT: number, t: number) {
  const touch = { pageX: cur.x, pageY: cur.y, locationX: cur.x, locationY: cur.y, identifier: 0, timestamp: t };
  return {
    nativeEvent: { ...touch, touches: [touch], changedTouches: [touch] },
    touchHistory: history(prev, cur, start, prevT, t),
  };
}

/**
 * 在 target 上拖一下。target 要是挂了 PanResponder 的那个元素（按 testID 找）。
 * 返回 claimed：第一步移动时有没有接管；没接管就不再继续发 grant / move / release。
 */
export function drag(target: Target, { from, to, steps = 10, stepMs = 16 }: DragOptions): { claimed: boolean } {
  call(target, 'onStartShouldSetResponderCapture', event(from, from, from, 0, 0));
  call(target, 'onStartShouldSetResponder', event(from, from, from, 0, 0));
  const at = (i: number): Point => ({
    x: from.x + ((to.x - from.x) * i) / steps,
    y: from.y + ((to.y - from.y) * i) / steps,
  });
  const first = at(1);
  const claimed = !!call(target, 'onMoveShouldSetResponderCapture', event(from, first, from, 0, stepMs));
  if (!claimed) return { claimed };
  call(target, 'onResponderGrant', event(from, first, from, 0, stepMs));
  let prev = first;
  for (let i = 2; i <= steps; i++) {
    const cur = at(i);
    call(target, 'onResponderMove', event(prev, cur, from, (i - 1) * stepMs, i * stepMs));
    prev = cur;
  }
  call(target, 'onResponderRelease', event(prev, prev, from, steps * stepMs, steps * stepMs));
  return { claimed };
}
