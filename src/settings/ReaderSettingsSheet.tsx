/**
 * T5: typography settings sheet — a bottom modal with live controls for
 * font, theme, font size, line height, paragraph spacing and page margin.
 * Every change applies instantly (via the settings context) and persists.
 */

import { useEffect, useRef, type ReactNode } from 'react';
import { Animated, Easing, Modal, Platform, Pressable, StyleSheet, Text, View } from 'react-native';

import {
  FONT_BOUNDS,
  LINE_HEIGHT_BOUNDS,
  MARGIN_BOUNDS,
  PARAGRAPH_SPACING_BOUNDS,
  type NumericBounds,
} from '../lib/settings/settings';
import { FONT_OPTIONS, THEME_OPTIONS, stepValue } from '../lib/settings/options';
import { resolveTheme } from '../lib/settings/styles';
import { useSettings } from './SettingsContext';
import { EdgeBackSwipe } from '../components/EdgeBackSwipe';
import { useSheetDrag } from '../components/useSheetDrag';

interface ReaderSettingsSheetProps {
  visible: boolean;
  onClose: () => void;
  /**
   * 画在当前这一层里（盖满父容器），不另开原生 Modal。本身已经在一个全屏 Modal 里时用（入戏）：
   * iOS 上 Modal 套 Modal 出过关不掉、整个卡死的问题。父容器要占满屏幕。
   */
  inline?: boolean;
}

/** 精排的三个开关（逻辑见 src/lib/typeset）。 */
const TYPESET_TOGGLES = [
  { key: 'typesetLayout', label: '章首版式', hint: '序号小字 · 章名大字' },
  { key: 'typesetDialogue', label: '对话着色', hint: '引号里的话换色' },
  { key: 'typesetCleanup', label: '文本净化', hint: '标点规范 · 去水印' },
] as const;

export function ReaderSettingsSheet({ visible, onClose, inline }: ReaderSettingsSheetProps) {
  const { settings, update } = useSettings();
  const theme = resolveTheme(settings.themeId);

  const sheetBg = theme.background;
  const isLight =
    settings.themeId === 'paper' ||
    settings.themeId === 'warmWhite' ||
    settings.themeId === 'sepia' ||
    settings.themeId === 'green';
  const accent = isLight ? '#2b2b2b' : '#f5f3ee';
  // 面板里没有滚动，整张都能往下拖关掉（里面的按钮照常点）：右手拇指不用去够顶上的遮罩。
  const drag = useSheetDrag({ visible, onDismiss: onClose });

  return (
    <Layer inline={inline} visible={visible} onClose={onClose}>
      <Animated.View style={[styles.backdrop, drag.backdropStyle]}>
        <Pressable testID="reader-settings-backdrop" accessibilityLabel="关闭" style={StyleSheet.absoluteFill} onPress={onClose} />
      </Animated.View>
      <Animated.View
        testID="reader-settings-sheet"
        onLayout={drag.onSheetLayout}
        style={[styles.sheet, { backgroundColor: sheetBg, borderTopColor: theme.border }, drag.sheetStyle]}
        {...drag.handlers}
      >
        <View style={styles.grabberWrap}>
          <View style={[styles.grabber, { backgroundColor: theme.subtle }]} />
        </View>

        {/* Font */}
        <Text style={[styles.sectionLabel, { color: theme.subtle }]}>字体</Text>
        <View style={styles.segmentRow}>
          {FONT_OPTIONS.map((opt) => {
            const active = settings.fontId === opt.id;
            return (
              <Pressable
                key={opt.id}
                onPress={() => update({ fontId: opt.id })}
                style={[
                  styles.segment,
                  { borderColor: theme.border },
                  active && { backgroundColor: accent },
                ]}
              >
                <Text
                  style={[
                    styles.segmentText,
                    { color: active ? sheetBg : theme.text },
                  ]}
                >
                  {opt.label}
                </Text>
              </Pressable>
            );
          })}
        </View>

        {/* Theme */}
        <Text style={[styles.sectionLabel, { color: theme.subtle }]}>主题</Text>
        <View style={styles.themeRow}>
          {THEME_OPTIONS.map((opt) => {
            const t = resolveTheme(opt.id);
            const active = settings.themeId === opt.id;
            return (
              <Pressable
                key={opt.id}
                onPress={() => update({ themeId: opt.id })}
                style={styles.themeItem}
              >
                <View
                  style={[
                    styles.themeSwatch,
                    { backgroundColor: t.background, borderColor: active ? accent : theme.border },
                    active && styles.themeSwatchActive,
                  ]}
                >
                  <Text style={[styles.themeSwatchGlyph, { color: t.text }]}>文</Text>
                </View>
                <Text style={[styles.themeLabel, { color: active ? theme.text : theme.subtle }]}>
                  {opt.label}
                </Text>
              </Pressable>
            );
          })}
        </View>

        {/* 精排：三个独立开关，点一下切换，正文立刻跟着变。 */}
        <Text style={[styles.sectionLabel, { color: theme.subtle }]}>精排</Text>
        <View style={styles.segmentRow}>
          {TYPESET_TOGGLES.map((opt) => {
            const on = settings[opt.key];
            return (
              <Pressable
                key={opt.key}
                testID={`typeset-toggle-${opt.key}`}
                accessibilityRole="switch"
                accessibilityState={{ checked: on }}
                accessibilityLabel={`${opt.label}，${opt.hint}`}
                onPress={() => update({ [opt.key]: !on })}
                style={[styles.toggle, { borderColor: theme.border }, on && { backgroundColor: accent }]}
              >
                <Text style={[styles.toggleLabel, { color: on ? sheetBg : theme.text }]}>{opt.label}</Text>
                <Text
                  style={[styles.toggleHint, { color: on ? sheetBg : theme.subtle }, on && styles.toggleHintOn]}
                  numberOfLines={1}
                >
                  {opt.hint}
                </Text>
              </Pressable>
            );
          })}
        </View>

        {/* Numeric steppers */}
        <Stepper
          label="字号"
          value={settings.fontSize}
          bounds={FONT_BOUNDS}
          display={(v) => `${v}`}
          onStep={(dir) => update({ fontSize: stepValue(settings.fontSize, FONT_BOUNDS, dir) })}
          theme={theme}
          accent={accent}
          sheetBg={sheetBg}
        />
        <Stepper
          label="行距"
          value={settings.lineHeightMul}
          bounds={LINE_HEIGHT_BOUNDS}
          display={(v) => v.toFixed(1)}
          onStep={(dir) =>
            update({ lineHeightMul: stepValue(settings.lineHeightMul, LINE_HEIGHT_BOUNDS, dir) })
          }
          theme={theme}
          accent={accent}
          sheetBg={sheetBg}
        />
        <Stepper
          label="段距"
          value={settings.paragraphSpacing}
          bounds={PARAGRAPH_SPACING_BOUNDS}
          display={(v) => `${v}`}
          onStep={(dir) =>
            update({
              paragraphSpacing: stepValue(settings.paragraphSpacing, PARAGRAPH_SPACING_BOUNDS, dir),
            })
          }
          theme={theme}
          accent={accent}
          sheetBg={sheetBg}
        />
        <Stepper
          label="边距"
          value={settings.marginH}
          bounds={MARGIN_BOUNDS}
          display={(v) => `${v}`}
          onStep={(dir) => update({ marginH: stepValue(settings.marginH, MARGIN_BOUNDS, dir) })}
          theme={theme}
          accent={accent}
          sheetBg={sheetBg}
        />
      </Animated.View>
    </Layer>
  );
}

interface StepperProps {
  label: string;
  value: number;
  bounds: NumericBounds;
  display: (v: number) => string;
  onStep: (dir: 1 | -1) => void;
  theme: ReturnType<typeof resolveTheme>;
  accent: string;
  sheetBg: string;
}

function Stepper({ label, value, bounds, display, onStep, theme, accent, sheetBg }: StepperProps) {
  const atMin = value <= bounds.min;
  const atMax = value >= bounds.max;
  return (
    <View style={styles.stepperRow}>
      <Text style={[styles.stepperLabel, { color: theme.text }]}>{label}</Text>
      <View style={styles.stepperControls}>
        <Pressable
          onPress={() => onStep(-1)}
          disabled={atMin}
          style={[styles.stepBtn, { borderColor: theme.border }, atMin && styles.stepBtnDisabled]}
        >
          <Text style={[styles.stepBtnText, { color: theme.text }]}>−</Text>
        </Pressable>
        <Text style={[styles.stepperValue, { color: theme.heading }]}>{display(value)}</Text>
        <Pressable
          onPress={() => onStep(1)}
          disabled={atMax}
          style={[styles.stepBtn, { borderColor: theme.border }, atMax && styles.stepBtnDisabled]}
        >
          <Text style={[styles.stepBtnText, { color: theme.text }]}>＋</Text>
        </Pressable>
      </View>
    </View>
  );
}

/** 原生 Modal，或（inline）同一层里盖满父容器的浮层：从下面升起一小段并淡入。 */
function Layer({ inline, visible, onClose, children }: { inline?: boolean; visible: boolean; onClose: () => void; children: ReactNode }) {
  if (!inline) {
    return (
      <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
        {/* 左右边缘往中间横划也关。inline 版画在入戏那一页里，由那一页自己的边缘返回先收起它。 */}
        <EdgeBackSwipe onBack={onClose} enabled={visible} shadow={false} testID="reader-settings-edge-back">
          {children}
        </EdgeBackSwipe>
      </Modal>
    );
  }
  return visible ? <InlineLayer>{children}</InlineLayer> : null;
}

function InlineLayer({ children }: { children: ReactNode }) {
  const v = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    Animated.timing(v, { toValue: 1, duration: 220, easing: Easing.out(Easing.cubic), useNativeDriver: Platform.OS !== 'web' }).start();
  }, [v]);
  return (
    <Animated.View
      testID="reader-settings-inline"
      style={[StyleSheet.absoluteFill, { opacity: v, transform: [{ translateY: v.interpolate({ inputRange: [0, 1], outputRange: [48, 0] }) }] }]}
    >
      {children}
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  backdrop: { flex: 1, backgroundColor: 'rgba(0,0,0,0.4)' },
  sheet: {
    paddingHorizontal: 22,
    paddingTop: 8,
    paddingBottom: 44,
    borderTopLeftRadius: 20,
    borderTopRightRadius: 20,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  grabberWrap: { alignItems: 'center', paddingVertical: 10 },
  grabber: { width: 40, height: 4, borderRadius: 2, opacity: 0.5 },
  sectionLabel: { fontSize: 12, fontWeight: '600', letterSpacing: 1, marginTop: 16, marginBottom: 10 },
  segmentRow: { flexDirection: 'row', gap: 8 },
  segment: {
    flex: 1,
    paddingVertical: 11,
    borderRadius: 10,
    borderWidth: StyleSheet.hairlineWidth,
    alignItems: 'center',
  },
  segmentText: { fontSize: 15, fontWeight: '500' },
  toggle: {
    flex: 1,
    paddingVertical: 9,
    paddingHorizontal: 4,
    borderRadius: 10,
    borderWidth: StyleSheet.hairlineWidth,
    alignItems: 'center',
    gap: 3,
  },
  toggleLabel: { fontSize: 15, fontWeight: '500' },
  toggleHint: { fontSize: 10.5 },
  toggleHintOn: { opacity: 0.7 },
  themeRow: { flexDirection: 'row', justifyContent: 'space-between' },
  themeItem: { alignItems: 'center', gap: 6 },
  themeSwatch: {
    width: 48,
    height: 48,
    borderRadius: 12,
    borderWidth: 1.5,
    alignItems: 'center',
    justifyContent: 'center',
  },
  themeSwatchActive: { borderWidth: 2.5 },
  themeSwatchGlyph: { fontSize: 18, fontWeight: '600' },
  themeLabel: { fontSize: 12 },
  stepperRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginTop: 18,
  },
  stepperLabel: { fontSize: 15, fontWeight: '500' },
  stepperControls: { flexDirection: 'row', alignItems: 'center', gap: 16 },
  stepBtn: {
    width: 40,
    height: 40,
    borderRadius: 10,
    borderWidth: StyleSheet.hairlineWidth,
    alignItems: 'center',
    justifyContent: 'center',
  },
  stepBtnDisabled: { opacity: 0.35 },
  stepBtnText: { fontSize: 22, fontWeight: '400', lineHeight: 26 },
  stepperValue: { fontSize: 16, fontWeight: '600', minWidth: 40, textAlign: 'center' },
});
