/**
 * 全屏页面外壳：从左边缘往右拖（左手拇指），或者从右边缘往左拖（右手拇指），
 * 整页跟着手指走；松手时拖够距离或够快就调 onBack，否则弹回。
 *
 * 手势在捕获阶段判定，只认边缘起手、朝屏幕中间横拖的那一下：页面里的点按、
 * 纵向滚动、横向拖动（比如全书地图的天际线）都不受影响。两侧是同一套阈值，一次只认一侧。
 * 系统开了「减弱动态效果」时不跟手，达标后直接 onBack。
 */

import { useEffect, useRef, useState, type ReactNode } from 'react';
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
  claimEdgeBackSide,
  edgeBackTranslate,
  shouldCompleteEdgeBack,
  towardBack,
  type EdgeSide,
  type EdgeSides,
} from '../lib/gesture/edgeBack';
import { useReduceMotionRef } from './useReduceMotion';

const NATIVE_DRIVER = Platform.OS !== 'web';

/** 返回之后这一页还没被关掉，过这么久就移回原位（见 fire 里的说明）。 */
export const EDGE_BACK_RESTORE_MS = 400;

export interface EdgeBackSwipeProps {
  onBack: () => void;
  children: ReactNode;
  /** 默认 true。关掉时完全不接管手势。 */
  enabled?: boolean;
  /** 页面滑开后露出的底色。默认透明：外层 Modal 开 transparent 时，露出的是底下的阅读页，和 iOS 原生返回一样。 */
  backdropColor?: string;
  /**
   * onBack 之后这一页还留在屏幕上（比如图鉴从人物卡退回列表），就传 true：
   * 返回后把页面移回原位、手势重新可用。默认 false（onBack 会关掉整页）。
   */
  stayAfterBack?: boolean;
  /** 默认 'both'：左边缘右滑、右边缘左滑都返回。传 'left' 只认左边缘。 */
  sides?: EdgeSides;
  /**
   * 这一下触摸现在不该算返回时返回 true（比如手指按在一条能横向滚动的列表上：
   * 从右边缘往左拖是在滚它，不是要返回）。只在判定「要不要接管」时问。
   */
  isBlocked?: () => boolean;
  /**
   * 默认 true：页面边上画一道阴影（整页不透明的全屏页）。
   * 包的是「遮罩 + 底部面板」这种大半透明的内容时传 false，省掉透明层的阴影。
   */
  shadow?: boolean;
  style?: StyleProp<ViewStyle>;
  testID?: string;
}

export function EdgeBackSwipe({
  onBack,
  children,
  enabled = true,
  backdropColor = 'transparent',
  stayAfterBack = false,
  sides = 'both',
  isBlocked,
  shadow = true,
  style,
  testID = 'edge-back',
}: EdgeBackSwipeProps) {
  const { width } = useWindowDimensions();
  const tx = useRef(new Animated.Value(0)).current;
  const reduceMotion = useReduceMotionRef();
  const closing = useRef(false);
  const finishTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const restoreTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  // 这一次手势从哪一侧起手（接管时定下来，松手 / 动画都按它镜像）。
  const side = useRef<EdgeSide>('left');
  // 阴影画在页面露出底下那一侧；只在换边时重渲染一次。
  const [shadowSide, setShadowSide] = useState<EdgeSide>('left');

  // 手势回调里读最新的 props，不用因为回调变了重建 PanResponder。
  const latest = useRef({ onBack, enabled, width, stayAfterBack, sides, isBlocked });
  latest.current = { onBack, enabled, width, stayAfterBack, sides, isBlocked };

  useEffect(
    () => () => {
      if (finishTimer.current) clearTimeout(finishTimer.current);
      if (restoreTimer.current) clearTimeout(restoreTimer.current);
    },
    [],
  );

  // 面板重新打开（enabled 关过又开）：清掉上一次的复位定时器、位置归零；不然「划走 → 关掉 →
  // 又打开」会卡在屏幕外面，手势也一直锁着。
  const wasEnabled = useRef(enabled);
  useEffect(() => {
    if (enabled && !wasEnabled.current) {
      if (restoreTimer.current) {
        clearTimeout(restoreTimer.current);
        restoreTimer.current = null;
      }
      tx.setValue(0);
      closing.current = false;
    }
    wasEnabled.current = enabled;
  }, [enabled, tx]);

  const pan = useRef(
    PanResponder.create({
      onMoveShouldSetPanResponderCapture: (_, g) => {
        const { enabled: on, width: w, sides: allowed } = latest.current;
        if (!on || closing.current || latest.current.isBlocked?.()) return false;
        // 起手点要自己算：PanResponder 只在接管（grant）之后才填 g.x0，判定「要不要接管」时它还是 0——
        // 直接用 g.x0 会把页面上任何位置往右的横拖都当成左边缘起手（右边缘也永远认不出来）。
        // moveX 是手指现在的位置，dx 是从起手到现在挪了多少，相减就是起手点。
        const claimed = claimEdgeBackSide(g.moveX - g.dx, g.dx, g.dy, w, allowed);
        if (claimed === null) return false;
        side.current = claimed;
        return true;
      },
      onPanResponderGrant: () => setShadowSide(side.current),
      onPanResponderTerminationRequest: () => false,
      onPanResponderMove: (_, g) => {
        if (reduceMotion.current) return;
        tx.setValue(edgeBackTranslate(side.current, g.dx, latest.current.width));
      },
      onPanResponderRelease: (_, g) => {
        const w = latest.current.width;
        const s = side.current;
        if (shouldCompleteEdgeBack(towardBack(s, g.dx), towardBack(s, g.vx), w)) {
          closing.current = true;
          let fired = false;
          // 动画完成回调和兜底定时器谁先到谁算，只返回一次（图鉴里返回两次会连退两层）。
          const fire = () => {
            if (fired) return;
            fired = true;
            if (finishTimer.current) {
              clearTimeout(finishTimer.current);
              finishTimer.current = null;
            }
            latest.current.onBack();
            if (latest.current.stayAfterBack) {
              tx.setValue(0);
              closing.current = false;
              return;
            }
            // onBack 本该把这一页关掉（卸载时这个定时器会被清掉）。万一外面没关——比如面板正忙、
            // 暂时不让关——页面不能就这么留在屏幕外面：过一会儿还在，就移回原位、手势重新可用。
            // 但如果外面已经在关了（enabled=false，Modal 的关闭动画还没放完），千万别复位，
            // 不然面板会闪回中间再跟着滑下去。
            if (restoreTimer.current) clearTimeout(restoreTimer.current);
            restoreTimer.current = setTimeout(() => {
              restoreTimer.current = null;
              if (!latest.current.enabled) return;
              tx.setValue(0);
              closing.current = false;
            }, EDGE_BACK_RESTORE_MS);
          };
          if (reduceMotion.current) {
            tx.setValue(0);
            fire();
            return;
          }
          Animated.timing(tx, {
            toValue: s === 'left' ? Math.max(w, 1) : -Math.max(w, 1),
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
        testID={`${testID}-page`}
        style={[styles.page, shadow && styles.pageShadow, shadow && shadowSide === 'right' && styles.pageFromRight, { transform: [{ translateX: tx }] }]}
        {...pan.panHandlers}
      >
        {children}
      </Animated.View>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  page: { flex: 1 },
  pageShadow: {
    shadowColor: '#000',
    shadowOpacity: 0.16,
    shadowRadius: 14,
    shadowOffset: { width: -4, height: 0 },
  },
  pageFromRight: { shadowOffset: { width: 4, height: 0 } },
});
