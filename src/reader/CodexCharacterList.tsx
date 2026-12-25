/** 人物 tab 的列表：数量 + 搜索 + 「本章出场」置顶分组 + 虚拟化列表。 */
import { memo, useMemo, useRef } from 'react';
import { Pressable, SectionList, StyleSheet, Text, TextInput, View } from 'react-native';

import type { Character, Relation } from '../lib/ai/codex';
import { rankCharacters } from '../lib/ai/codexRank';
import { primaryGroup } from '../lib/ai/codexRelations';
import { filterCharacters } from '../lib/ai/codexSearch';
import type { Theme } from '../lib/settings/styles';
import { Avatar } from './CodexAvatar';

export interface CodexCharacterListProps {
  characters: Character[];
  relations: Relation[];
  presentNames: string[];
  query: string;
  onQueryChange: (q: string) => void;
  theme: Theme;
  onSelect: (c: Character) => void;
  /** 重新挂载时恢复到的滚动位置（从人物卡返回）。 */
  initialOffset?: number;
  onScrollOffset?: (y: number) => void;
}

interface CharSection {
  key: string;
  title: string | null;
  data: Character[];
}

export function CodexCharacterList({ characters, relations, presentNames, query, onQueryChange, theme, onSelect, initialOffset = 0, onScrollOffset }: CodexCharacterListProps) {
  const listRef = useRef<SectionList<Character, CharSection>>(null);
  const restored = useRef(initialOffset <= 0);
  const ranked = useMemo(() => rankCharacters(characters, relations), [characters, relations]);
  const searching = query.trim() !== '';
  const filtered = useMemo(() => filterCharacters(ranked, query), [ranked, query]);

  const sections = useMemo<CharSection[]>(() => {
    if (searching) return [{ key: 'all', title: null, data: filtered }];
    const present = new Set(presentNames);
    const here = filtered.filter((c) => present.has(c.name));
    if (here.length === 0) return [{ key: 'all', title: null, data: filtered }];
    return [
      { key: 'present', title: `本章出场 ${here.length}`, data: here },
      { key: 'all', title: `全部人物 ${filtered.length - here.length}`, data: filtered.filter((c) => !present.has(c.name)) },
    ];
  }, [filtered, presentNames, searching]);

  return (
    <View style={styles.flex}>
      <View style={styles.top}>
        <Text testID="codex-character-count" style={[styles.count, { color: theme.subtle }]}>人物 {characters.length}</Text>
      </View>
      <TextInput
        testID="codex-character-search"
        value={query}
        onChangeText={onQueryChange}
        placeholder="搜索人物 / 别名 / 势力"
        placeholderTextColor={theme.subtle}
        clearButtonMode="while-editing"
        autoCorrect={false}
        style={[styles.search, { color: theme.text, borderColor: theme.border }]}
      />
      {filtered.length === 0 ? (
        <Text testID="codex-no-match" style={[styles.empty, { color: theme.subtle }]}>没有找到「{query.trim()}」</Text>
      ) : (
        <SectionList
          ref={listRef}
          testID="codex-character-list"
          scrollEventThrottle={64}
          onScroll={(e) => onScrollOffset?.(e.nativeEvent.contentOffset.y)}
          onContentSizeChange={() => {
            if (restored.current) return;
            restored.current = true;
            listRef.current?.getScrollResponder()?.scrollTo({ y: initialOffset, animated: false });
          }}
          sections={sections}
          keyExtractor={(c) => c.name}
          stickySectionHeadersEnabled={false}
          keyboardShouldPersistTaps="handled"
          contentContainerStyle={styles.content}
          renderSectionHeader={({ section }) =>
            section.title ? (
              <Text style={[styles.sectionLabel, { color: theme.subtle }]}>{section.title}</Text>
            ) : null
          }
          renderItem={({ item }) => <CharacterRow c={item} theme={theme} onSelect={onSelect} />}
        />
      )}
    </View>
  );
}

const CharacterRow = memo(function CharacterRow({ c, theme, onSelect }: { c: Character; theme: Theme; onSelect: (c: Character) => void }) {
  const group = primaryGroup(c);
  const line = c.bio?.[0]?.text ?? c.identity[0]?.text;
  return (
    <Pressable
      testID={`codex-character-${c.name}`}
      onPress={() => onSelect(c)}
      style={({ pressed }) => [styles.row, { backgroundColor: pressed ? `${theme.subtle}22` : 'transparent' }]}
    >
      <Avatar name={c.name} theme={theme} size={42} />
      <View style={styles.rowText}>
        <View style={styles.nameLine}>
          <Text numberOfLines={1} style={[styles.name, { color: theme.heading }]}>{c.name}</Text>
          {group && (
            <View style={[styles.tag, { borderColor: theme.border }]}>
              <Text numberOfLines={1} style={[styles.tagText, { color: theme.subtle }]}>{group}</Text>
            </View>
          )}
        </View>
        {line ? <Text numberOfLines={1} style={[styles.line, { color: theme.subtle }]}>{line}</Text> : null}
      </View>
    </Pressable>
  );
});

const styles = StyleSheet.create({
  flex: { flex: 1 },
  top: { marginBottom: 8 },
  count: { fontSize: 12, fontWeight: '600', letterSpacing: 0.5 },
  search: { borderWidth: StyleSheet.hairlineWidth, borderRadius: 12, paddingHorizontal: 16, minHeight: 44, fontSize: 15, marginBottom: 4 },
  empty: { textAlign: 'center', marginTop: 40, fontSize: 13, lineHeight: 19 },
  content: { paddingBottom: 32 },
  sectionLabel: { fontSize: 12, fontWeight: '600', letterSpacing: 0.5, paddingTop: 24, paddingBottom: 8 },
  row: { minHeight: 64, flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 12, paddingHorizontal: 4, borderRadius: 8 },
  rowText: { flex: 1, flexShrink: 1 },
  nameLine: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  name: { fontSize: 15, lineHeight: 24, fontWeight: '600', flexShrink: 1 },
  tag: { borderWidth: StyleSheet.hairlineWidth, borderRadius: 10, paddingHorizontal: 8, flexShrink: 1, maxWidth: '45%' },
  tagText: { fontSize: 12, lineHeight: 18 },
  line: { fontSize: 13, lineHeight: 19 },
});
