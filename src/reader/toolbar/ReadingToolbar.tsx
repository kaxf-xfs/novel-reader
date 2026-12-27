/**
 * 点一下正文出来的底部工具栏：阅读页和创作区章节页共用这一个组件（按钮各配各的，
 * 版面、配色、动效、按下反馈是同一套）。
 *
 * 分两行，各管一件事，不把所有按钮挤在一排：
 *  - 上面一行「翻章」：上一章 · 现在在哪（可点时是一个小胶囊，点开二级面板）· 下一章
 *  - 下面一行「功能」：图标 + 两字标签，等宽排开（目录、书签、排版……）
 *
 * 低频、要调半天的东西（拖进度、排版、目录）都在点开后的二级面板里，这里只放入口。
 * 所有尺寸只在本文件定义一次；浮在正文上的胶囊要让开它，用 TOOLBAR_HEIGHT。
 */

import { useEffect, useRef, useState } from 'react';
import { AccessibilityInfo, Animated, Easing, StyleSheet, Text, View } from 'react-native';

import { Icon, type IconName } from '../../writer/icons';
import { HIT, insets, radius, type Palette } from '../../writer/theme';
import { NATIVE_DRIVER, Tap } from '../../writer/ui';

// ── 尺寸（只在这里定义） ───────────────────────────────────────────────────

const PAD_TOP = 6;
const NAV_ROW_H = 48;
const ACTION_ROW_H = 56;
/** 底部安全区里留给功能行的那一截：标签离 Home 条仍有 26pt。 */
const PAD_BOTTOM = insets.bottom - 8;
/** 工具栏整体高度（含底部安全区）。 */
export const TOOLBAR_HEIGHT = PAD_TOP + NAV_ROW_H + StyleSheet.hairlineWidth + ACTION_ROW_H + PAD_BOTTOM;
/** 浮在正文上的胶囊在工具栏出来时抬到这个高度（离工具栏上沿 12pt）。 */
export const TOOLBAR_LIFT = Math.ceil(TOOLBAR_HEIGHT) + 12;

const SHOW_MS = 260;
const HIDE_MS = 190;
const DISABLED = 0.32;
/** 系统字号调大时工具栏里的字最多跟到这个倍数：再大两行就装不下了（正文字号不受影响）。 */
const MAX_FONT_SCALE = 1.3;

// ── 类型 ───────────────────────────────────────────────────────────────────

export interface ToolbarNavButton {
  label: string;
  onPress: () => void;
  disabled?: boolean;
  testID?: string;
  /** 默认是朝外的小箭头（‹ / ›）；「到章末」这类换成别的图标。 */
  icon?: IconName;
  accessibilityLabel?: string;
}

export interface ToolbarPosition {
  /** 例如「第 3 / 12 章」。数字用等宽，翻章时不左右晃。 */
  label: string;
  /** 给了就是可点的小胶囊（点开进度面板等二级入口）；不给就是一行安静的说明文字。 */
  onPress?: () => void;
  /** 点开的东西现在开着：小箭头朝下，读屏报「已展开」。 */
  expanded?: boolean;
  testID?: string;
  accessibilityLabel?: string;
}

export interface ToolbarAction {
  key: string;
  label: string;
  icon: IconName;
  onPress: () => void;
  disabled?: boolean;
  testID?: string;
  accessibilityLabel?: string;
}

interface ReadingToolbarProps {
  visible: boolean;
  palette: Palette;
  prev: ToolbarNavButton;
  position: ToolbarPosition;
  next: ToolbarNavButton;
  /** 功能行，从左到右。2～5 个；再多就该收进二级面板。 */
  actions: ToolbarAction[];
  testID?: string;
}

// ── 组件 ───────────────────────────────────────────────────────────────────

export function ReadingToolbar({ visible, palette: p, prev, position, next, actions, testID }: ReadingToolbarProps) {
  const [mounted, setMounted] = useState(visible);
  const v = useRef(new Animated.Value(visible ? 1 : 0)).current;
  // 系统开了「减弱动态效果」：不滑，直接出现 / 消失
  const reduceMotion = useRef(false);
  useEffect(() => {
    let alive = true;
    AccessibilityInfo.isReduceMotionEnabled?.()
      ?.then((on) => {
        if (alive) reduceMotion.current = !!on;
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, []);

  const first = useRef(true);
  const unmountTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    // 进页面时本来就收着：什么都不用做
    const initial = first.current;
    first.current = false;
    if (initial && !visible) return;
    if (unmountTimer.current) clearTimeout(unmountTimer.current);
    unmountTimer.current = null;
    if (visible) {
      setMounted(true);
      Animated.timing(v, { toValue: 1, duration: reduceMotion.current ? 0 : SHOW_MS, easing: Easing.out(Easing.cubic), useNativeDriver: NATIVE_DRIVER }).start();
    } else {
      const ms = reduceMotion.current ? 0 : HIDE_MS;
      Animated.timing(v, { toValue: 0, duration: ms, easing: Easing.in(Easing.cubic), useNativeDriver: NATIVE_DRIVER }).start();
      // 滑下去之后从树里拿掉。按时长算，不等动画的完成回调：动画被打断时回调不来，栏会一直留在树里
      unmountTimer.current = setTimeout(() => {
        unmountTimer.current = null;
        // 原生驱动的动画不一定把终点值同步回来：这里钉死在「屏幕外」，下次出现才是从下面滑上来
        v.setValue(0);
        setMounted(false);
      }, ms);
    }
  }, [visible, v]);
  useEffect(
    () => () => {
      if (unmountTimer.current) clearTimeout(unmountTimer.current);
    },
    [],
  );

  // 第一次出现的那一帧就要在树里（从屏幕下沿外面开始往上滑）
  if (!mounted && !visible) return null;

  return (
    <Animated.View
      testID={testID}
      accessibilityRole="toolbar"
      accessibilityLabel="阅读工具栏"
      pointerEvents={visible ? 'auto' : 'none'}
      style={[
        styles.bar,
        { backgroundColor: p.bg, borderColor: p.outline, shadowOpacity: p.dark ? 0.5 : 0.12 },
        { transform: [{ translateY: v.interpolate({ inputRange: [0, 1], outputRange: [Math.ceil(TOOLBAR_HEIGHT) + 16, 0] }) }] },
      ]}
    >
      <View style={styles.navRow}>
        <NavButton side="prev" button={prev} palette={p} />
        <View style={styles.navCenter}>
          <PositionChip position={position} palette={p} />
        </View>
        <NavButton side="next" button={next} palette={p} />
      </View>
      <View style={[styles.divider, { backgroundColor: p.hair }]} />
      <View style={styles.actionRow}>
        {actions.map((a) => (
          <Tap
            key={a.key}
            onPress={a.onPress}
            disabled={a.disabled}
            disabledOpacity={DISABLED}
            scale={0.94}
            style={styles.action}
            testID={a.testID}
            accessibilityLabel={a.accessibilityLabel ?? a.label}
          >
            <Icon name={a.icon} size={22} color={p.text} />
            <Text style={[styles.actionLabel, { color: p.muted }]} numberOfLines={1} maxFontSizeMultiplier={MAX_FONT_SCALE}>
              {a.label}
            </Text>
          </Tap>
        ))}
      </View>
    </Animated.View>
  );
}

function NavButton({ side, button, palette: p }: { side: 'prev' | 'next'; button: ToolbarNavButton; palette: Palette }) {
  const icon = <Icon name={button.icon ?? (side === 'prev' ? 'back' : 'chevronRight')} size={16} color={p.text} strokeWidth={1.9} />;
  return (
    <Tap
      onPress={button.onPress}
      disabled={button.disabled}
      disabledOpacity={DISABLED}
      scale={0.96}
      style={[styles.navButton, side === 'prev' ? styles.navPrev : styles.navNext]}
      testID={button.testID}
      accessibilityLabel={button.accessibilityLabel ?? button.label}
    >
      {side === 'prev' && icon}
      <Text style={[styles.navLabel, { color: p.text }]} numberOfLines={1} maxFontSizeMultiplier={MAX_FONT_SCALE}>
        {button.label}
      </Text>
      {side === 'next' && icon}
    </Tap>
  );
}

function PositionChip({ position, palette: p }: { position: ToolbarPosition; palette: Palette }) {
  if (!position.onPress) {
    return (
      <Text style={[styles.positionText, { color: p.muted }]} numberOfLines={1} maxFontSizeMultiplier={MAX_FONT_SCALE} testID={position.testID} accessibilityLabel={position.accessibilityLabel}>
        {position.label}
      </Text>
    );
  }
  return (
    <Tap
      onPress={position.onPress}
      scale={0.96}
      style={styles.chipHit}
      testID={position.testID}
      accessibilityLabel={position.accessibilityLabel ?? position.label}
      accessibilityState={position.expanded === undefined ? undefined : { expanded: position.expanded }}
    >
      <View style={[styles.chip, { backgroundColor: p.surface, borderColor: p.outline }]}>
        <Text style={[styles.positionText, { color: p.text }]} numberOfLines={1} maxFontSizeMultiplier={MAX_FONT_SCALE}>
          {position.label}
        </Text>
        <Icon name={position.expanded ? 'chevronDown' : 'chevronUp'} size={12} color={p.muted} strokeWidth={2} />
      </View>
    </Tap>
  );
}

const styles = StyleSheet.create({
  bar: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    paddingTop: PAD_TOP,
    paddingBottom: PAD_BOTTOM,
    paddingHorizontal: 8,
    borderTopLeftRadius: radius.xl,
    borderTopRightRadius: radius.xl,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderLeftWidth: StyleSheet.hairlineWidth,
    borderRightWidth: StyleSheet.hairlineWidth,
    shadowColor: '#000',
    shadowRadius: 18,
    shadowOffset: { width: 0, height: -6 },
    elevation: 16,
  },

  navRow: { height: NAV_ROW_H, flexDirection: 'row', alignItems: 'center' },
  // 外侧留 10（箭头落在正文左右边距那条线上），内侧只留 4：最窄的屏、四位数章节时中间的胶囊也放得下
  navButton: { height: HIT, flexDirection: 'row', alignItems: 'center', gap: 3 },
  navPrev: { justifyContent: 'flex-start', paddingLeft: 10, paddingRight: 4 },
  navNext: { justifyContent: 'flex-end', paddingLeft: 4, paddingRight: 10 },
  navLabel: { fontSize: 15, lineHeight: 20, fontWeight: '500' },
  navCenter: { flex: 1, minWidth: 0, alignItems: 'center', justifyContent: 'center' },

  // 可点范围 44 高，看得见的胶囊 32 高
  chipHit: { height: HIT, justifyContent: 'center', maxWidth: '100%' },
  chip: {
    height: 32,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingLeft: 13,
    paddingRight: 10,
    borderRadius: radius.pill,
    borderWidth: StyleSheet.hairlineWidth,
  },
  positionText: { fontSize: 13, lineHeight: 18, fontWeight: '500', fontVariant: ['tabular-nums'], flexShrink: 1 },

  divider: { height: StyleSheet.hairlineWidth, marginHorizontal: 8 },

  actionRow: { height: ACTION_ROW_H, flexDirection: 'row', alignItems: 'center' },
  action: { flex: 1, height: ACTION_ROW_H, alignItems: 'center', justifyContent: 'center', gap: 4, paddingTop: 2 },
  actionLabel: { fontSize: 11, lineHeight: 14, fontWeight: '500', letterSpacing: 0.4 },
});
