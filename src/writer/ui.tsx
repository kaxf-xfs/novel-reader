/**
 * AI 写作功能区的基础控件：按压反馈、按钮、导航栏、底部浮层、输入框、
 * 骨架屏、提示条、整页状态。颜色全部来自 PaletteContext，组件里不写色值。
 */

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  ActivityIndicator,
  Animated,
  Easing,
  Keyboard,
  KeyboardAvoidingView,
  Modal,
  PanResponder,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
  type StyleProp,
  type TextInputProps,
  type TextStyle,
  type ViewStyle,
} from 'react-native';

import { EdgeBackSwipe } from '../components/EdgeBackSwipe';
import { Icon, type IconName } from './icons';
import { GUTTER, HIT, NAV_HEIGHT, SHELL, insets, motion, radius, space, type, type Palette } from './theme';

// ── 配色上下文 ─────────────────────────────────────────────────────────────

const PaletteContext = createContext<Palette>(SHELL);

export function PaletteProvider({ value, children }: { value: Palette; children: ReactNode }) {
  return <PaletteContext.Provider value={value}>{children}</PaletteContext.Provider>;
}

export function usePalette(): Palette {
  return useContext(PaletteContext);
}

/** 原生动画驱动在网页预览里不可用。 */
export const NATIVE_DRIVER = Platform.OS !== 'web';

// ── 按压反馈 ───────────────────────────────────────────────────────────────

interface TapProps {
  onPress?: () => void;
  onLongPress?: () => void;
  disabled?: boolean;
  style?: StyleProp<ViewStyle>;
  children: ReactNode;
  /** 按下时缩到多少。列表行用 1（只变暗不缩放）。 */
  scale?: number;
  /** 禁用时整体变淡到多少（默认不变淡）。 */
  disabledOpacity?: number;
  hitSlop?: number;
  testID?: string;
  accessibilityLabel?: string;
  accessibilityRole?: 'button' | 'link' | 'switch' | 'tab';
  accessibilityState?: { selected?: boolean; disabled?: boolean; checked?: boolean; busy?: boolean; expanded?: boolean };
}

// 可点的元素本身就是那个会缩放的盒子：布局样式（flex、对齐）直接作用在它上面
const AnimatedPressable = Animated.createAnimatedComponent(Pressable);

/** 所有可点的东西都用它：按下立刻有反馈（轻微缩小 + 变淡），松手弹回。 */
export function Tap({ onPress, onLongPress, disabled, style, children, scale = 0.97, disabledOpacity, hitSlop, testID, accessibilityLabel, accessibilityRole = 'button', accessibilityState }: TapProps) {
  const v = useRef(new Animated.Value(0)).current;
  const to = (value: number, duration: number) =>
    Animated.timing(v, { toValue: value, duration, easing: Easing.out(Easing.quad), useNativeDriver: NATIVE_DRIVER }).start();
  return (
    <AnimatedPressable
      onPress={onPress}
      onLongPress={onLongPress}
      delayLongPress={380}
      disabled={disabled}
      hitSlop={hitSlop}
      testID={testID}
      accessibilityRole={accessibilityRole}
      accessibilityLabel={accessibilityLabel}
      accessibilityState={{ disabled: !!disabled, ...accessibilityState }}
      onPressIn={() => to(1, 70)}
      onPressOut={() => to(0, 190)}
      style={[
        style,
        {
          opacity: disabled && disabledOpacity !== undefined ? disabledOpacity : v.interpolate({ inputRange: [0, 1], outputRange: [1, 0.72] }),
          transform: [{ scale: v.interpolate({ inputRange: [0, 1], outputRange: [1, scale] }) }],
        },
      ]}
    >
      {children}
    </AnimatedPressable>
  );
}

/** 不可用的控件统一变淡到这个程度。 */
export const DISABLED_OPACITY = 0.38;

// ── 按钮 ───────────────────────────────────────────────────────────────────

interface ButtonProps {
  label: string;
  onPress?: () => void;
  kind?: 'primary' | 'secondary' | 'quiet' | 'danger';
  size?: 'lg' | 'md';
  icon?: IconName;
  loading?: boolean;
  disabled?: boolean;
  style?: StyleProp<ViewStyle>;
  testID?: string;
}

export function Button({ label, onPress, kind = 'primary', size = 'lg', icon, loading, disabled, style, testID }: ButtonProps) {
  const p = usePalette();
  const off = disabled || loading;
  const bg = kind === 'primary' ? p.accent : kind === 'secondary' ? p.surface : kind === 'danger' ? p.dangerSoft : 'transparent';
  const fg = kind === 'primary' ? p.onAccent : kind === 'danger' ? p.danger : kind === 'quiet' ? p.muted : p.text;
  return (
    <Tap
      onPress={onPress}
      disabled={off}
      testID={testID}
      accessibilityLabel={label}
      accessibilityState={{ busy: !!loading }}
      style={[
        styles.button,
        size === 'md' && styles.buttonMd,
        { backgroundColor: bg },
        kind === 'secondary' && { borderWidth: StyleSheet.hairlineWidth, borderColor: p.outline },
        style,
      ]}
      disabledOpacity={loading ? 1 : DISABLED_OPACITY}
    >
      {loading ? (
        <ActivityIndicator size="small" color={fg} />
      ) : (
        <>
          {icon && <Icon name={icon} size={size === 'lg' ? 18 : 16} color={fg} />}
          <Text style={[size === 'lg' ? styles.buttonText : styles.buttonTextMd, { color: fg }]} numberOfLines={1}>
            {label}
          </Text>
        </>
      )}
    </Tap>
  );
}

interface IconButtonProps {
  icon: IconName;
  onPress?: () => void;
  label: string;
  color?: string;
  disabled?: boolean;
  testID?: string;
}

/** 44pt 见方的图标按钮。 */
export function IconButton({ icon, onPress, label, color, disabled, testID }: IconButtonProps) {
  const p = usePalette();
  return (
    <Tap onPress={onPress} disabled={disabled} disabledOpacity={DISABLED_OPACITY} accessibilityLabel={label} testID={testID} style={styles.iconButton} scale={0.9}>
      <Icon name={icon} color={color ?? p.text} />
    </Tap>
  );
}

// ── 导航栏 ─────────────────────────────────────────────────────────────────

interface NavBarProps {
  title?: string;
  subtitle?: string;
  onBack?: () => void;
  right?: ReactNode;
  /** 自己画副标题那一行（例如章节页的「存档 · 第几章 · 字数 · 百分比」）；给了就不用 subtitle。 */
  subtitleContent?: ReactNode;
  /** 标题那一行下面再加一行窄条（例如入戏的「只用读过的内容 · 读到 第 n 章」）。 */
  meta?: ReactNode;
  /** 标题用衬线体（书名）。 */
  serif?: boolean;
  /** 内容滚到导航栏下面时显示底部发丝线。 */
  bordered?: boolean;
}

export function NavBar({ title, subtitle, subtitleContent, onBack, right, meta, serif, bordered }: NavBarProps) {
  const p = usePalette();
  return (
    <View style={[styles.nav, { backgroundColor: p.bg, borderBottomColor: bordered ? p.hair : 'transparent' }]}>
      <View style={styles.navRow}>
        <View style={styles.navSide}>{onBack && <IconButton icon="back" onPress={onBack} label="返回" testID="nav-back" />}</View>
        <View style={styles.navCenter}>
          {!!title && (
            <Text style={[styles.navTitle, { color: p.heading }, serif && styles.serif]} numberOfLines={1}>
              {title}
            </Text>
          )}
          {subtitleContent ??
            (!!subtitle && (
              <Text style={[styles.navSubtitle, { color: p.muted }]} numberOfLines={1}>
                {subtitle}
              </Text>
            ))}
        </View>
        <View style={[styles.navSide, styles.navRight]}>{right}</View>
      </View>
      {meta}
    </View>
  );
}

// ── 底部浮层 ───────────────────────────────────────────────────────────────

interface SheetProps {
  visible: boolean;
  onClose: () => void;
  title?: string;
  children: ReactNode;
  /** 内容区不加左右留白（列表自己管）。 */
  flush?: boolean;
  testID?: string;
  /**
   * 画在当前这一层里（盖满父容器），不另开原生 Modal。本身已经在一个全屏 Modal 里时用（入戏）：
   * 两个原生 Modal 叠在一起在真机上出过关不掉的问题。父容器要占满屏幕。
   */
  inline?: boolean;
}

/**
 * 从底部升起的浮层：遮罩淡入、面板带一点回弹；点遮罩、下拉把手都能关。
 * 用 Modal 实现（能盖住 tab 栏、配合键盘）。同一时间只开一个——两个原生 Modal
 * 叠在一起在真机上出过关不掉的问题（见 ReaderScreen 里的说明）；已经在全屏 Modal 里的页面传 inline。
 */
export function Sheet({ visible, onClose, title, children, flush, testID, inline }: SheetProps) {
  const p = usePalette();
  const [mounted, setMounted] = useState(visible);
  const progress = useRef(new Animated.Value(0)).current;
  const drag = useRef(new Animated.Value(0)).current;

  useEffect(() => {
    if (visible) {
      setMounted(true);
      drag.setValue(0);
      Animated.spring(progress, { toValue: 1, damping: 26, stiffness: 300, mass: 0.9, useNativeDriver: NATIVE_DRIVER }).start();
    } else if (mounted) {
      Keyboard.dismiss();
      Animated.timing(progress, { toValue: 0, duration: motion.base, easing: Easing.in(Easing.cubic), useNativeDriver: NATIVE_DRIVER }).start(
        ({ finished }) => finished && setMounted(false),
      );
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visible]);

  const pan = useMemo(
    () =>
      PanResponder.create({
        onMoveShouldSetPanResponder: (_, g) => g.dy > 6 && Math.abs(g.dy) > Math.abs(g.dx),
        onPanResponderMove: (_, g) => drag.setValue(Math.max(0, g.dy)),
        onPanResponderRelease: (_, g) => {
          if (g.dy > 90 || g.vy > 0.9) onClose();
          else Animated.spring(drag, { toValue: 0, damping: 22, stiffness: 260, useNativeDriver: NATIVE_DRIVER }).start();
        },
        onPanResponderTerminate: () => Animated.spring(drag, { toValue: 0, useNativeDriver: NATIVE_DRIVER }).start(),
      }),
    [drag, onClose],
  );

  if (!mounted) return null;
  const translateY = Animated.add(progress.interpolate({ inputRange: [0, 1], outputRange: [420, 0] }), drag);
  const body = (
      <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined} style={inline ? [StyleSheet.absoluteFill, styles.sheetRoot] : styles.sheetRoot}>
        <Animated.View style={[StyleSheet.absoluteFill, { backgroundColor: p.scrim, opacity: progress }]}>
          <Pressable style={StyleSheet.absoluteFill} onPress={onClose} accessibilityLabel="关闭" testID="sheet-scrim" />
        </Animated.View>
        <Animated.View testID={testID} style={[styles.sheet, { backgroundColor: p.bg, transform: [{ translateY }] }]}>
          <View {...pan.panHandlers} style={styles.sheetHandleArea}>
            <View style={[styles.sheetHandle, { backgroundColor: p.outline }]} />
            {!!title && <Text style={[styles.sheetTitle, { color: p.heading }]}>{title}</Text>}
          </View>
          <View style={[!flush && styles.sheetBody, styles.sheetBodyBase]}>{children}</View>
        </Animated.View>
      </KeyboardAvoidingView>
  );
  if (inline) return body;
  return (
    <Modal transparent visible animationType="none" onRequestClose={onClose} statusBarTranslucent>
      {/* 左右边缘往中间横划也关。inline 的画在宿主那一页里，由宿主自己的边缘返回先收起它。 */}
      <EdgeBackSwipe onBack={onClose} enabled={visible} shadow={false} testID="sheet-edge-back">
        {body}
      </EdgeBackSwipe>
    </Modal>
  );
}

// ── 输入框 ─────────────────────────────────────────────────────────────────

interface FieldProps extends Omit<TextInputProps, 'style'> {
  style?: StyleProp<TextStyle>;
  /** 多行：最少几行高。 */
  minLines?: number;
  invalid?: boolean;
}

export function Field({ style, minLines, invalid, multiline, onFocus, onBlur, ...rest }: FieldProps) {
  const p = usePalette();
  const [focused, setFocused] = useState(false);
  return (
    <TextInput
      {...rest}
      multiline={multiline}
      onFocus={(e) => {
        setFocused(true);
        onFocus?.(e);
      }}
      onBlur={(e) => {
        setFocused(false);
        onBlur?.(e);
      }}
      placeholderTextColor={p.faint}
      selectionColor={p.accent}
      style={[
        styles.field,
        { backgroundColor: p.field, color: p.text, borderColor: invalid ? p.danger : focused ? p.accent : p.outline },
        multiline && { minHeight: 22 * (minLines ?? 3) + 24, textAlignVertical: 'top', paddingTop: 12 },
        style,
      ]}
    />
  );
}

// ── 骨架屏 ─────────────────────────────────────────────────────────────────

/** 加载占位：一块缓慢呼吸的色块。 */
export function Skeleton({ width, height = 14, style }: { width?: number | `${number}%`; height?: number; style?: StyleProp<ViewStyle> }) {
  const p = usePalette();
  const v = useRef(new Animated.Value(0.55)).current;
  useEffect(() => {
    const loop = Animated.loop(
      Animated.sequence([
        Animated.timing(v, { toValue: 1, duration: 800, easing: Easing.inOut(Easing.quad), useNativeDriver: NATIVE_DRIVER }),
        Animated.timing(v, { toValue: 0.55, duration: 800, easing: Easing.inOut(Easing.quad), useNativeDriver: NATIVE_DRIVER }),
      ]),
    );
    loop.start();
    return () => loop.stop();
  }, [v]);
  return <Animated.View style={[{ width: width ?? '100%', height, borderRadius: height / 2.2, backgroundColor: p.skeleton, opacity: v }, style]} />;
}

/** 一个缓慢闪动的小圆点：表示「正在进行」。 */
export function PulseDot({ color, size = 8 }: { color: string; size?: number }) {
  const v = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    const loop = Animated.loop(
      Animated.timing(v, { toValue: 1, duration: 1500, easing: Easing.out(Easing.quad), useNativeDriver: NATIVE_DRIVER }),
    );
    loop.start();
    return () => loop.stop();
  }, [v]);
  return (
    <View style={{ width: size, height: size, alignItems: 'center', justifyContent: 'center' }}>
      <Animated.View
        style={{
          position: 'absolute',
          width: size,
          height: size,
          borderRadius: size / 2,
          backgroundColor: color,
          opacity: v.interpolate({ inputRange: [0, 1], outputRange: [0.45, 0] }),
          transform: [{ scale: v.interpolate({ inputRange: [0, 1], outputRange: [1, 2.6] }) }],
        }}
      />
      <View style={{ width: size, height: size, borderRadius: size / 2, backgroundColor: color }} />
    </View>
  );
}

// ── 提示条 ─────────────────────────────────────────────────────────────────

interface NoticeProps {
  tone: 'error' | 'info' | 'warn';
  title: string;
  hint?: string;
  action?: { label: string; onPress: () => void };
  onDismiss?: () => void;
  style?: StyleProp<ViewStyle>;
}

/** 行内提示：说清发生了什么、能做什么。 */
export function Notice({ tone, title, hint, action, onDismiss, style }: NoticeProps) {
  const p = usePalette();
  const fg = tone === 'error' ? p.danger : tone === 'warn' ? p.warn : p.accent;
  const bg = tone === 'error' ? p.dangerSoft : tone === 'warn' ? p.warnSoft : p.accentSoft;
  return (
    <View style={[styles.notice, { backgroundColor: bg }, style]} accessibilityRole="alert">
      <View style={styles.noticeIcon}>
        <Icon name={tone === 'info' ? 'sparkle' : 'alert'} size={17} color={fg} />
      </View>
      <View style={styles.noticeBody}>
        <Text style={[styles.noticeTitle, { color: p.heading }]}>{title}</Text>
        {!!hint && <Text style={[styles.noticeHint, { color: p.muted }]}>{hint}</Text>}
        {action && (
          <Tap onPress={action.onPress} style={styles.noticeAction} hitSlop={10}>
            <Text style={[styles.noticeActionText, { color: fg }]}>{action.label}</Text>
          </Tap>
        )}
      </View>
      {onDismiss && (
        <Tap onPress={onDismiss} accessibilityLabel="关掉提示" hitSlop={12} style={styles.noticeClose} scale={0.9}>
          <Icon name="close" size={15} color={p.muted} />
        </Tap>
      )}
    </View>
  );
}

// ── 整页状态（空 / 出错） ──────────────────────────────────────────────────

interface StateViewProps {
  icon?: IconName;
  title: string;
  hint?: string;
  primary?: { label: string; onPress: () => void; loading?: boolean };
  secondary?: { label: string; onPress: () => void };
  style?: StyleProp<ViewStyle>;
}

export function StateView({ icon, title, hint, primary, secondary, style }: StateViewProps) {
  const p = usePalette();
  return (
    <View style={[styles.state, style]}>
      {icon && (
        <View style={[styles.stateIcon, { backgroundColor: p.surface, borderColor: p.hair }]}>
          <Icon name={icon} size={24} color={p.muted} />
        </View>
      )}
      <Text style={[styles.stateTitle, { color: p.heading }]}>{title}</Text>
      {!!hint && <Text style={[styles.stateHint, { color: p.muted }]}>{hint}</Text>}
      {primary && <Button label={primary.label} onPress={primary.onPress} loading={primary.loading} style={styles.stateButton} />}
      {secondary && <Button label={secondary.label} onPress={secondary.onPress} kind="quiet" size="md" style={styles.stateSecondary} />}
    </View>
  );
}

// ── 小东西 ─────────────────────────────────────────────────────────────────

/** 小节标题：加字距的小字 + 一条延伸到右边的发丝线（和书架的「全部 · N 本」同款）。 */
export function SectionLabel({ children, style }: { children: string; style?: StyleProp<ViewStyle> }) {
  const p = usePalette();
  return (
    <View style={[styles.section, style]}>
      <Text style={[styles.sectionText, { color: p.faint }]}>{children}</Text>
      <View style={[styles.sectionLine, { backgroundColor: p.hair }]} />
    </View>
  );
}

/** 可选中的小胶囊。 */
export function Chip({ label, selected, onPress, testID }: { label: string; selected?: boolean; onPress?: () => void; testID?: string }) {
  const p = usePalette();
  return (
    <Tap
      onPress={onPress}
      testID={testID}
      accessibilityState={{ selected: !!selected }}
      style={[
        styles.chip,
        { backgroundColor: selected ? p.accentSoft : 'transparent', borderColor: selected ? p.accent : p.outline },
      ]}
    >
      <Text style={[styles.chipText, { color: selected ? p.accent : p.muted }]}>{label}</Text>
    </Tap>
  );
}

/** 开关行：左边文字，右边一个自己画的开关（跟随配色，不用系统默认的绿色）。 */
export function ToggleRow({ label, hint, value, onChange, testID }: { label: string; hint?: string; value: boolean; onChange: (v: boolean) => void; testID?: string }) {
  const p = usePalette();
  const v = useRef(new Animated.Value(value ? 1 : 0)).current;
  useEffect(() => {
    Animated.timing(v, { toValue: value ? 1 : 0, duration: motion.fast, easing: Easing.out(Easing.quad), useNativeDriver: NATIVE_DRIVER }).start();
  }, [value, v]);
  return (
    <Pressable
      onPress={() => onChange(!value)}
      testID={testID}
      accessibilityRole="switch"
      accessibilityState={{ checked: value }}
      accessibilityLabel={label}
      style={styles.toggleRow}
    >
      <View style={styles.toggleText}>
        <Text style={[styles.toggleLabel, { color: p.text }]}>{label}</Text>
        {!!hint && <Text style={[styles.toggleHint, { color: p.muted }]}>{hint}</Text>}
      </View>
      <View style={[styles.switchTrack, { backgroundColor: value ? p.accent : p.outline }]}>
        <Animated.View
          style={[
            styles.switchThumb,
            { backgroundColor: value ? p.onAccent : p.dark ? p.muted : '#ffffff', transform: [{ translateX: v.interpolate({ inputRange: [0, 1], outputRange: [0, 18] }) }] },
          ]}
        />
      </View>
    </Pressable>
  );
}

/** 浮层里的一行操作。 */
export function MenuRow({ icon, label, hint, onPress, danger, testID }: { icon: IconName; label: string; hint?: string; onPress: () => void; danger?: boolean; testID?: string }) {
  const p = usePalette();
  const fg = danger ? p.danger : p.text;
  return (
    <Tap onPress={onPress} style={styles.menuRow} scale={1} testID={testID} accessibilityLabel={label}>
      <Icon name={icon} size={20} color={danger ? p.danger : p.muted} />
      <View style={styles.menuText}>
        <Text style={[styles.menuLabel, { color: fg }]}>{label}</Text>
        {!!hint && <Text style={[styles.menuHint, { color: p.muted }]}>{hint}</Text>}
      </View>
    </Tap>
  );
}

/** 一段时间后才显示子内容，避免一闪而过的加载态。 */
export function useDelayed(active: boolean, ms: number): boolean {
  const [shown, setShown] = useState(false);
  useEffect(() => {
    if (!active) {
      setShown(false);
      return;
    }
    const t = setTimeout(() => setShown(true), ms);
    return () => clearTimeout(t);
  }, [active, ms]);
  return shown;
}

/** 每秒刷新一次（显示用时）。 */
export function useTicker(active: boolean): number {
  const [n, setN] = useState(0);
  useEffect(() => {
    if (!active) return;
    const t = setInterval(() => setN((x) => x + 1), 1000);
    return () => clearInterval(t);
  }, [active]);
  return n;
}

export function useStableCallback<A extends unknown[], R>(fn: (...args: A) => R): (...args: A) => R {
  const ref = useRef(fn);
  ref.current = fn;
  return useCallback((...args: A) => ref.current(...args), []);
}

const styles = StyleSheet.create({
  serif: { fontFamily: 'Songti SC' },

  button: {
    minHeight: 50,
    borderRadius: radius.lg,
    paddingHorizontal: space.xl,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: space.sm,
  },
  buttonMd: { minHeight: HIT, borderRadius: radius.md, paddingHorizontal: space.lg },
  buttonText: { fontSize: 16, fontWeight: '600', letterSpacing: 0.3 },
  buttonTextMd: { fontSize: 14.5, fontWeight: '600' },
  iconButton: { width: HIT, height: HIT, alignItems: 'center', justifyContent: 'center' },

  nav: {
    paddingTop: insets.top,
    paddingHorizontal: space.sm,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  navRow: {
    height: NAV_HEIGHT,
    flexDirection: 'row',
    alignItems: 'center',
  },
  // 两侧各留两个图标按钮宽（右边最多「目录 + 更多」两个）；中间标题 / 副标题按它居中
  navSide: { width: HIT * 2, flexDirection: 'row', alignItems: 'center' },
  navRight: { justifyContent: 'flex-end' },
  navCenter: { flex: 1, alignItems: 'center', justifyContent: 'center', minWidth: 0 },
  navTitle: { ...type.headline },
  navSubtitle: { ...type.caption, marginTop: 1 },

  sheetRoot: { flex: 1, justifyContent: 'flex-end' },
  sheet: {
    borderTopLeftRadius: radius.xl,
    borderTopRightRadius: radius.xl,
    maxHeight: '88%',
    shadowColor: '#000',
    shadowOpacity: 0.18,
    shadowRadius: 24,
    shadowOffset: { width: 0, height: -6 },
    elevation: 24,
  },
  sheetHandleArea: { alignItems: 'center', paddingTop: 10, paddingBottom: space.md },
  sheetHandle: { width: 36, height: 4, borderRadius: 2 },
  sheetTitle: { ...type.title, marginTop: space.lg, alignSelf: 'flex-start', paddingHorizontal: GUTTER },
  sheetBodyBase: { paddingBottom: insets.bottom + space.sm, flexShrink: 1 },
  sheetBody: { paddingHorizontal: GUTTER },

  field: {
    minHeight: 48,
    borderRadius: radius.md,
    borderWidth: 1,
    paddingHorizontal: 14,
    paddingVertical: 12,
    fontSize: 16,
    lineHeight: 22,
  },

  notice: { flexDirection: 'row', borderRadius: radius.md, paddingVertical: space.md, paddingLeft: space.md, paddingRight: space.sm, gap: space.sm },
  noticeIcon: { paddingTop: 1 },
  noticeBody: { flex: 1, minWidth: 0 },
  noticeTitle: { ...type.callout, fontWeight: '600' },
  noticeHint: { ...type.footnote, marginTop: 2 },
  noticeAction: { alignSelf: 'flex-start', marginTop: space.sm },
  noticeActionText: { ...type.footnote, fontWeight: '700' },
  noticeClose: { width: 28, height: 28, alignItems: 'center', justifyContent: 'center' },

  state: { alignItems: 'center', paddingHorizontal: 36, paddingVertical: space.xxxl },
  stateIcon: {
    width: 60,
    height: 60,
    borderRadius: 30,
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: StyleSheet.hairlineWidth,
    marginBottom: space.xl,
  },
  stateTitle: { ...type.title, textAlign: 'center' },
  stateHint: { ...type.callout, textAlign: 'center', marginTop: space.sm },
  stateButton: { alignSelf: 'stretch', marginTop: space.xxl },
  stateSecondary: { marginTop: space.xs },

  section: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  sectionText: { ...type.eyebrow },
  sectionLine: { flex: 1, height: StyleSheet.hairlineWidth },

  chip: { minHeight: 34, paddingHorizontal: 14, borderRadius: radius.pill, borderWidth: 1, alignItems: 'center', justifyContent: 'center' },
  chipText: { fontSize: 13.5, fontWeight: '600' },

  toggleRow: { flexDirection: 'row', alignItems: 'center', minHeight: HIT, gap: space.md },
  toggleText: { flex: 1, minWidth: 0 },
  toggleLabel: { ...type.callout, fontWeight: '500' },
  toggleHint: { ...type.caption, marginTop: 2 },
  switchTrack: { width: 44, height: 26, borderRadius: 13, padding: 3 },
  switchThumb: { width: 20, height: 20, borderRadius: 10 },

  menuRow: { flexDirection: 'row', alignItems: 'center', gap: space.lg, minHeight: 54, paddingHorizontal: GUTTER },
  menuText: { flex: 1, minWidth: 0 },
  menuLabel: { ...type.body, fontWeight: '500' },
  menuHint: { ...type.caption, marginTop: 1 },
});
