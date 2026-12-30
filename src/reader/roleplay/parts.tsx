/**
 * 入戏各页共用的小零件。版式和创作区同一套（src/writer/ui.tsx、theme.ts），
 * 颜色全部来自阅读主题推出的配色，这里不写色值。
 */
import { useMemo, type ReactNode } from 'react';
import { StyleSheet, Text, View, type StyleProp, type ViewStyle } from 'react-native';

import { computeReaderStyles, type ReaderStyles } from '../../lib/settings/styles';
import type { ReaderSettings } from '../../lib/settings/settings';
import type { RoleplayQuality } from '../../lib/roleplay/types';
import { formatElapsed } from '../../lib/writer/format';
import { useSettings } from '../../settings/SettingsContext';
import { useTextGrid } from '../../settings/useTextGrid';
import { Icon, type IconName } from '../../writer/icons';
import { GUTTER, HIT, paletteFromTheme, radius, space, type, type Palette } from '../../writer/theme';
import { PulseDot, Tap, usePalette, useTicker } from '../../writer/ui';

export interface Look {
  settings: ReaderSettings;
  rs: ReaderStyles;
  palette: Palette;
}

/** 阅读排版 + 从阅读主题推出的整套配色：六套主题一起变。 */
export function useLook(): Look {
  const { settings } = useSettings();
  const textGrid = useTextGrid();
  const rs = useMemo(() => computeReaderStyles(settings, textGrid), [settings, textGrid]);
  const palette = useMemo(() => paletteFromTheme(rs.theme), [rs.theme]);
  return { settings, rs, palette };
}

/** 两种文笔档的名字和说明（新开一档、对话页的「更多」都用这一份）。 */
export const QUALITY_COPY: Record<RoleplayQuality, { label: string; hint: string }> = {
  fast: { label: '快', hint: '便宜的 Flash，几秒一条' },
  fine: { label: '精', hint: 'DeepSeek Pro，跟网页写正文同一个模型；对话十几秒一条，番外一段一两分钟' },
};

/**
 * 导航栏标题下面那一行：读到哪、你是谁。整行都在页边距以内，章名太长时从尾巴省略。
 * verb：章名前面的两个字。首页、新开一档说的是读者眼下「读到」哪；存档页说的是这场戏「停在」哪。
 */
export function ScopeLine({ lead, chapter, verb = '读到', testID }: { lead: string; chapter: string; verb?: string; testID?: string }) {
  const p = usePalette();
  return (
    <View style={styles.scope}>
      <Text style={[styles.scopeText, { color: p.muted }]} numberOfLines={1} testID={testID}>
        {`${lead} · ${verb} ${chapter}`}
      </Text>
    </View>
  );
}

/** 表单里一节的小标题：左边名字，右边可以放一个小动作。 */
export function FieldLabel({ label, note, right, style }: { label: string; note?: string; right?: ReactNode; style?: StyleProp<ViewStyle> }) {
  const p = usePalette();
  return (
    <View style={[styles.label, style]}>
      <Text style={[styles.labelText, { color: p.heading }]}>{label}</Text>
      {!!note && (
        <Text style={[styles.labelNote, { color: p.faint }]} numberOfLines={1}>
          {note}
        </Text>
      )}
      <View style={styles.flex} />
      {right}
    </View>
  );
}

/** 可点的名字。选中的那个有颜色，没选中的是中性色。 */
export function PickChip({ label, selected, onPress, testID, icon, quiet }: {
  label: string;
  selected?: boolean;
  onPress?: () => void;
  testID?: string;
  icon?: IconName;
  /** 不是人名的那几个（「全部人物」「输入名字」）：虚一点，和人名分得开。 */
  quiet?: boolean;
}) {
  const p = usePalette();
  const fg = selected ? p.accent : quiet ? p.muted : p.text;
  return (
    <Tap
      onPress={onPress}
      testID={testID}
      hitSlop={4}
      accessibilityLabel={label}
      accessibilityState={{ selected: !!selected }}
      style={[
        styles.chip,
        { backgroundColor: selected ? p.accentSoft : quiet ? 'transparent' : p.surface, borderColor: selected ? p.accent : p.outline },
        quiet && !selected && styles.chipQuiet,
      ]}
    >
      {icon && <Icon name={icon} size={14} color={fg} strokeWidth={1.8} />}
      <Text style={[styles.chipText, { color: fg }, selected && styles.chipTextOn]} numberOfLines={1}>
        {label}
      </Text>
    </Tap>
  );
}

/** 分段控件：两三个并排的选项，选一个。 */
export function Segmented<T extends string>({ options, value, onChange, testID }: {
  options: { value: T; label: string }[];
  value: T;
  onChange: (v: T) => void;
  testID?: string;
}) {
  const p = usePalette();
  return (
    <View style={[styles.segment, { backgroundColor: p.surface, borderColor: p.outline }]} accessibilityRole="tablist">
      {options.map((o) => {
        const on = o.value === value;
        return (
          <Tap
            key={o.value}
            onPress={() => onChange(o.value)}
            testID={testID ? `${testID}-${o.value}` : undefined}
            accessibilityRole="tab"
            accessibilityLabel={o.label}
            accessibilityState={{ selected: on }}
            scale={0.98}
            style={[styles.segmentCell, on && { backgroundColor: p.accentSoft }]}
          >
            <Text style={[styles.segmentText, { color: on ? p.accent : p.muted }, on && styles.segmentTextOn]}>{o.label}</Text>
          </Tap>
        );
      })}
    </View>
  );
}

/** 文笔：快 | 精，各带一行说明。 */
export function QualityPicker({ value, onChange, testID = 'rp-quality' }: { value: RoleplayQuality; onChange: (q: RoleplayQuality) => void; testID?: string }) {
  const p = usePalette();
  return (
    <View style={[styles.quality, { backgroundColor: p.surface, borderColor: p.outline }]}>
      {(['fast', 'fine'] as const).map((q, i) => {
        const on = q === value;
        const copy = QUALITY_COPY[q];
        return (
          <Tap
            key={q}
            onPress={() => onChange(q)}
            testID={`${testID}-${q}`}
            scale={1}
            accessibilityLabel={`${copy.label}：${copy.hint}`}
            accessibilityState={{ selected: on }}
            style={[styles.qualityRow, i > 0 && { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: p.hair }]}
          >
            <View style={[styles.radio, { borderColor: on ? p.accent : p.outline, backgroundColor: on ? p.accent : 'transparent' }]}>
              {on && <Icon name="check" size={11} color={p.onAccent} strokeWidth={2.6} />}
            </View>
            <View style={styles.qualityText}>
              <Text style={[styles.qualityLabel, { color: p.heading }]}>{copy.label}</Text>
              <Text style={[styles.qualityHint, { color: p.muted }]}>{copy.hint}</Text>
            </View>
          </Tap>
        );
      })}
    </View>
  );
}

/** 正在生成的状态卡：在做什么、过了多久、要等多久。放在内容下面，不挤正在读的字。 */
export function LiveCard({ text, detail, hint, startedAt, testID = 'rp-live', style }: {
  text: string;
  detail?: string;
  hint?: string;
  startedAt: number;
  testID?: string;
  style?: StyleProp<ViewStyle>;
}) {
  const p = usePalette();
  useTicker(true);
  return (
    <View
      style={[styles.live, { backgroundColor: p.surface, borderColor: p.hair }, style]}
      accessibilityRole="progressbar"
      accessibilityLabel={text}
      testID={testID}
    >
      <View style={styles.liveRow}>
        <View style={styles.liveDot}>
          <PulseDot color={p.accent} size={8} />
        </View>
        <Text style={[styles.liveText, { color: p.text }]} testID={`${testID}-text`}>
          {text}
        </Text>
        <Text style={[styles.liveTime, { color: p.muted }]}>{formatElapsed(Date.now() - startedAt)}</Text>
      </View>
      {!!detail && <Text style={[styles.liveDetail, { color: p.text }]}>{detail}</Text>}
      {!!hint && <Text style={[styles.liveHint, { color: p.muted }]}>{hint}</Text>}
    </View>
  );
}

/** 一句不抢眼的说明（「没换成，原来那一版还在」），可以关掉。 */
export function QuietNote({ text, onDismiss, testID, style }: { text: string; onDismiss: () => void; testID?: string; style?: StyleProp<ViewStyle> }) {
  const p = usePalette();
  return (
    <View style={[styles.quietNote, { backgroundColor: p.surface, borderColor: p.hair }, style]} testID={testID} accessibilityRole="alert">
      <Text style={[styles.quietNoteText, { color: p.muted }]}>{text}</Text>
      <Tap onPress={onDismiss} accessibilityLabel="关掉这句说明" hitSlop={8} scale={0.9} style={styles.quietNoteClose} testID={testID ? `${testID}-close` : undefined}>
        <Icon name="close" size={14} color={p.faint} />
      </Tap>
    </View>
  );
}

/** 不抢眼的文字动作（「换一个写法」「再试一次」）：字小，但点按区够 44。 */
export function TextAction({ label, icon, onPress, testID, tone = 'muted', disabled, style }: {
  label: string;
  icon?: IconName;
  onPress: () => void;
  testID?: string;
  tone?: 'muted' | 'accent';
  /** 正在做（「整理中…」）：点不动，字淡一点但还看得清。 */
  disabled?: boolean;
  style?: StyleProp<ViewStyle>;
}) {
  const p = usePalette();
  const fg = tone === 'accent' ? p.accent : p.muted;
  return (
    <Tap onPress={onPress} disabled={disabled} disabledOpacity={0.6} testID={testID} accessibilityLabel={label} style={[styles.textAction, style]} scale={0.97}>
      {icon && <Icon name={icon} size={14} color={fg} strokeWidth={1.8} />}
      <Text style={[styles.textActionLabel, { color: fg }]}>{label}</Text>
    </Tap>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },

  // NavBar 自己有 8 的左右内边距，这里补到页边距 20
  scope: { flexDirection: 'row', justifyContent: 'center', paddingHorizontal: GUTTER - space.sm, paddingBottom: 10, marginTop: -2 },
  scopeText: { ...type.caption, flexShrink: 1, textAlign: 'center' },

  label: { flexDirection: 'row', alignItems: 'center', gap: space.sm, minHeight: 24, marginBottom: 10 },
  labelText: { fontSize: 15, lineHeight: 21, fontWeight: '600' },
  labelNote: { ...type.caption, flexShrink: 1 },

  chip: { minHeight: 36, maxWidth: '100%', paddingHorizontal: 12, borderRadius: radius.pill, borderWidth: 1, flexDirection: 'row', alignItems: 'center', gap: 5 },
  chipQuiet: { borderStyle: 'dashed' },
  chipText: { fontSize: 14, lineHeight: 20, fontWeight: '500', flexShrink: 1 },
  chipTextOn: { fontWeight: '600' },

  segment: { flexDirection: 'row', borderRadius: radius.md, borderWidth: 1, padding: 3, gap: 3 },
  segmentCell: { flex: 1, minHeight: HIT - 6, borderRadius: radius.md - 3, alignItems: 'center', justifyContent: 'center' },
  segmentText: { fontSize: 15, lineHeight: 21, fontWeight: '500' },
  segmentTextOn: { fontWeight: '700' },

  quality: { borderRadius: radius.lg, borderWidth: 1, overflow: 'hidden' },
  qualityRow: { flexDirection: 'row', alignItems: 'center', gap: space.md, minHeight: 60, paddingHorizontal: 14, paddingVertical: 10 },
  radio: { width: 20, height: 20, borderRadius: 10, borderWidth: 1.5, alignItems: 'center', justifyContent: 'center' },
  qualityText: { flex: 1, minWidth: 0 },
  qualityLabel: { fontSize: 15, lineHeight: 21, fontWeight: '600' },
  qualityHint: { ...type.caption, lineHeight: 17, marginTop: 2 },

  live: { borderRadius: radius.lg, borderWidth: StyleSheet.hairlineWidth, padding: 14 },
  liveRow: { flexDirection: 'row', alignItems: 'flex-start', gap: 10 },
  // 圆点垫成和文字一行等高：文字折成两行时，点仍对着第一行的中线
  liveDot: { height: 20, justifyContent: 'center' },
  liveText: { ...type.callout, fontWeight: '600', flex: 1 },
  liveTime: { fontSize: 12.5, lineHeight: 20, fontVariant: ['tabular-nums'] },
  liveDetail: { ...type.footnote, marginTop: 8, opacity: 0.9 },
  liveHint: { ...type.caption, lineHeight: 17, marginTop: 8 },

  quietNote: { flexDirection: 'row', alignItems: 'center', borderRadius: radius.md, borderWidth: StyleSheet.hairlineWidth, paddingLeft: 14, paddingVertical: 4, marginTop: space.sm },
  quietNoteText: { ...type.footnote, lineHeight: 19, flex: 1, paddingVertical: 6 },
  quietNoteClose: { width: 36, height: 36, alignItems: 'center', justifyContent: 'center' },

  textAction: { flexDirection: 'row', alignItems: 'center', gap: 6, minHeight: HIT, alignSelf: 'flex-start', paddingRight: space.md },
  textActionLabel: { fontSize: 13.5, lineHeight: 18, fontWeight: '500' },
});
