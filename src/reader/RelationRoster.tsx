/** 关系 tab：按势力分组的树状/标签列表（不做全员网状图——手机上 30+ 人物太挤）。
 *
 * 每个人一行（头像 + 名字 + 一句话），下面是 TA 的关系小标签。标签是次要信息：小、轻、
 * 最多先露 4 个，其余收成「还有 N 个」，点了进人物卡看全——主角不该一个人占掉大半屏。 */
import { useMemo } from 'react';
import { Pressable, SectionList, StyleSheet, Text, View } from 'react-native';

import type { Character, Relation } from '../lib/ai/codex';
import { buildGroupedRoster, type RosterNode } from '../lib/ai/codexRelations';
import { hexToRgba } from '../lib/reader/search';
import { resolveTheme, type Theme } from '../lib/settings/styles';
import { useSettings } from '../settings/SettingsContext';
import { Avatar } from './CodexAvatar';

export interface RelationRosterProps {
  characters: Character[];
  relations: Relation[];
  onSelectCharacter: (name: string) => void;
}

const INDENT = 22;
const AVATAR = 36;
const ROW_GAP = 12;
/** 每个人先露出的关系标签数。 */
export const ROSTER_CHIP_LIMIT = 4;

export function RelationRoster({ characters, relations, onSelectCharacter }: RelationRosterProps) {
  const { settings } = useSettings();
  const theme = resolveTheme(settings.themeId);
  const sections = useMemo(
    () => buildGroupedRoster(characters, relations).map((s) => ({ title: s.group, data: s.nodes })),
    [characters, relations],
  );

  if (characters.length === 0) {
    return (
      <View testID="relation-roster" style={styles.empty}>
        <Text style={[styles.emptyTitle, { color: theme.text }]}>还没有人物</Text>
        <Text style={[styles.emptyText, { color: theme.subtle }]}>读到更多内容后，这里会按势力列出人物和关系。</Text>
      </View>
    );
  }

  return (
    <SectionList
      testID="relation-roster"
      sections={sections}
      keyExtractor={(node) => node.name}
      stickySectionHeadersEnabled={false}
      contentContainerStyle={styles.content}
      showsVerticalScrollIndicator={false}
      renderSectionHeader={({ section }) => (
        <View style={styles.sectionHeader}>
          <Text numberOfLines={1} style={[styles.sectionLabel, { color: theme.subtle }]}>
            {section.title === '散' ? '未归属势力' : section.title}
          </Text>
          <Text style={[styles.sectionCount, { color: theme.subtle }]}>{section.data.length}</Text>
        </View>
      )}
      renderItem={({ item }) => <RosterRow node={item} theme={theme} onSelectCharacter={onSelectCharacter} />}
    />
  );
}

function RosterRow({ node, theme, onSelectCharacter }: { node: RosterNode; theme: Theme; onSelectCharacter: (name: string) => void }) {
  const indent = node.depth * INDENT;
  const shown = node.chips.slice(0, ROSTER_CHIP_LIMIT);
  const hidden = node.chips.length - shown.length;
  return (
    <View style={{ paddingLeft: indent }}>
      {/* 师承/亲缘下一级：左侧一条细竖线表示「挂在上面那个人名下」。 */}
      {node.depth > 0 && <View style={[styles.guide, { left: indent - INDENT / 2, backgroundColor: theme.border }]} />}
      <Pressable
        testID={`roster-node-${node.name}`}
        onPress={() => onSelectCharacter(node.name)}
        style={({ pressed }) => [styles.row, { backgroundColor: pressed ? hexToRgba(theme.subtle, 0.12) : 'transparent' }]}
      >
        <Avatar name={node.name} theme={theme} size={AVATAR} />
        <View style={styles.rowText}>
          <Text numberOfLines={1} style={[styles.name, { color: theme.heading }]}>{node.name}</Text>
          {node.subtitle ? (
            <Text numberOfLines={1} style={[styles.subtitle, { color: theme.subtle }]}>{node.subtitle}</Text>
          ) : null}
        </View>
      </Pressable>
      {node.chips.length > 0 && (
        <View style={styles.chipRow}>
          {shown.map((chip) => (
            <Pressable
              key={`${node.name}-${chip.otherName}-${chip.kind}`}
              testID={`roster-chip-${node.name}-${chip.otherName}-${chip.kind}`}
              onPress={() => onSelectCharacter(chip.otherName)}
              hitSlop={{ top: 8, bottom: 8, left: 2, right: 2 }}
              style={({ pressed }) => [styles.chip, { backgroundColor: hexToRgba(theme.accent, pressed ? 0.2 : 0.09) }]}
            >
              <Text numberOfLines={1} style={[styles.chipText, { color: theme.text }]}>
                <Text style={{ color: theme.subtle }}>{chip.kind} · </Text>
                {chip.otherName}
              </Text>
            </Pressable>
          ))}
          {hidden > 0 && (
            <Pressable
              testID={`roster-more-${node.name}`}
              onPress={() => onSelectCharacter(node.name)}
              hitSlop={{ top: 8, bottom: 8, left: 2, right: 2 }}
              style={({ pressed }) => [styles.chip, styles.moreChip, { borderColor: theme.border }, pressed && styles.pressed]}
            >
              <Text style={[styles.chipText, { color: theme.subtle }]}>还有 {hidden} 个</Text>
            </Pressable>
          )}
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  content: { paddingBottom: 32 },
  pressed: { opacity: 0.6 },
  empty: { paddingVertical: 48, paddingHorizontal: 24, alignItems: 'center', gap: 8 },
  emptyTitle: { fontSize: 15, lineHeight: 24, fontWeight: '600', textAlign: 'center' },
  emptyText: { fontSize: 13, lineHeight: 19, textAlign: 'center' },
  sectionHeader: { paddingTop: 24, paddingBottom: 4, flexDirection: 'row', alignItems: 'baseline', gap: 8 },
  sectionLabel: { fontSize: 12, fontWeight: '600', letterSpacing: 0.5, flexShrink: 1 },
  sectionCount: { fontSize: 12, fontVariant: ['tabular-nums'] },
  guide: { position: 'absolute', top: 4, bottom: 8, width: StyleSheet.hairlineWidth * 2 },
  row: { minHeight: 56, flexDirection: 'row', alignItems: 'center', gap: ROW_GAP, paddingVertical: 8, paddingHorizontal: 4, borderRadius: 8 },
  rowText: { flex: 1, flexShrink: 1 },
  name: { fontSize: 15, lineHeight: 22, fontWeight: '600' },
  subtitle: { fontSize: 13, lineHeight: 19 },
  // 标签对齐到名字的左边缘（行内边距 4 + 头像 + 间距）
  chipRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 6, paddingLeft: 4 + AVATAR + ROW_GAP, paddingBottom: 12 },
  chip: { height: 28, borderRadius: 14, paddingHorizontal: 10, justifyContent: 'center', maxWidth: '100%' },
  moreChip: { borderWidth: StyleSheet.hairlineWidth },
  chipText: { fontSize: 12.5, lineHeight: 17 },
});
