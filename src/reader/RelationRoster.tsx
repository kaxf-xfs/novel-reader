/** 关系 tab：按势力分组的树状/标签列表（不做全员网状图——手机上 30+ 人物太挤）。 */
import { useMemo } from 'react';
import { Pressable, SectionList, StyleSheet, Text, View } from 'react-native';

import type { Character, Relation } from '../lib/ai/codex';
import { buildGroupedRoster, type RosterNode } from '../lib/ai/codexRelations';
import { resolveTheme, type Theme } from '../lib/settings/styles';
import { useSettings } from '../settings/SettingsContext';
import { Avatar } from './CodexAvatar';

export interface RelationRosterProps {
  characters: Character[];
  relations: Relation[];
  onSelectCharacter: (name: string) => void;
}

const INDENT = 20;
const AVATAR = 32;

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
      renderSectionHeader={({ section }) => (
        <View style={styles.sectionHeader}>
          <Text numberOfLines={1} style={[styles.sectionLabel, { color: theme.subtle }]}>{section.title}</Text>
          <Text style={[styles.sectionCount, { color: theme.subtle }]}>{section.data.length}</Text>
        </View>
      )}
      renderItem={({ item }) => <RosterRow node={item} theme={theme} onSelectCharacter={onSelectCharacter} />}
    />
  );
}

function RosterRow({ node, theme, onSelectCharacter }: { node: RosterNode; theme: Theme; onSelectCharacter: (name: string) => void }) {
  const indent = node.depth * INDENT;
  return (
    <View>
      <Pressable
        testID={`roster-node-${node.name}`}
        onPress={() => onSelectCharacter(node.name)}
        style={({ pressed }) => [styles.row, { paddingLeft: indent, backgroundColor: pressed ? `${theme.subtle}22` : 'transparent' }]}
      >
        {node.depth > 0 && <Text style={[styles.guide, { color: theme.subtle }]}>└</Text>}
        <Avatar name={node.name} theme={theme} size={AVATAR} />
        <View style={styles.rowText}>
          <Text numberOfLines={1} style={[styles.name, { color: theme.heading }]}>{node.name}</Text>
          {node.subtitle ? (
            <Text numberOfLines={1} style={[styles.subtitle, { color: theme.subtle }]}>{node.subtitle}</Text>
          ) : null}
        </View>
      </Pressable>
      {node.chips.length > 0 && (
        <View style={[styles.chipRow, { paddingLeft: indent + AVATAR + 12 + (node.depth > 0 ? 16 : 0) + (node.depth > 0 ? 12 : 0) }]}>
          {node.chips.map((chip) => (
            <Pressable
              key={`${node.name}-${chip.otherName}-${chip.kind}`}
              testID={`roster-chip-${node.name}-${chip.otherName}-${chip.kind}`}
              onPress={() => onSelectCharacter(chip.otherName)}
              hitSlop={4}
              style={({ pressed }) => [styles.chip, { backgroundColor: `${theme.accent}${pressed ? '33' : '1f'}` }]}
            >
              <Text numberOfLines={1} style={[styles.chipText, { color: theme.text }]}>
                {chip.kind} · {chip.otherName}
              </Text>
            </Pressable>
          ))}
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  content: { paddingBottom: 32 },
  empty: { paddingVertical: 48, paddingHorizontal: 24, alignItems: 'center', gap: 8 },
  emptyTitle: { fontSize: 15, lineHeight: 24, fontWeight: '600', textAlign: 'center' },
  emptyText: { fontSize: 13, lineHeight: 19, textAlign: 'center' },
  sectionHeader: { paddingTop: 24, paddingBottom: 8, flexDirection: 'row', alignItems: 'baseline', gap: 8 },
  sectionLabel: { fontSize: 12, fontWeight: '600', letterSpacing: 0.5, flexShrink: 1 },
  sectionCount: { fontSize: 12 },
  row: { minHeight: 48, flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 8, borderRadius: 8 },
  guide: { width: 16, fontSize: 13, textAlign: 'center' },
  rowText: { flex: 1, flexShrink: 1 },
  name: { fontSize: 15, lineHeight: 24, fontWeight: '600' },
  subtitle: { fontSize: 13, lineHeight: 19 },
  chipRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginBottom: 8 },
  chip: { minHeight: 36, borderRadius: 18, paddingHorizontal: 12, justifyContent: 'center', maxWidth: '100%' },
  chipText: { fontSize: 13, lineHeight: 19 },
});
