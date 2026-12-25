/** 世界观 tab：分类筛选 chips + 搜索 + 分组词条，释义默认 3 行、点一下展开。 */
import { memo, useMemo, useState } from 'react';
import { Pressable, ScrollView, SectionList, StyleSheet, Text, TextInput, View } from 'react-native';

import type { Term, TermCategory } from '../lib/ai/codex';
import { filterTerms } from '../lib/ai/codexSearch';
import { hexToRgba } from '../lib/reader/search';
import type { Theme } from '../lib/settings/styles';

export const TERM_CATEGORIES: TermCategory[] = ['境界', '势力', '功法', '地理', '物品', '其它'];
export type TermFilter = 'all' | TermCategory;

const LONG_DEF = 56;

export interface CodexTermsTabProps {
  terms: Term[];
  query: string;
  onQueryChange: (q: string) => void;
  category: TermFilter;
  onCategoryChange: (c: TermFilter) => void;
  theme: Theme;
}

export function CodexTermsTab({ terms, query, onQueryChange, category, onCategoryChange, theme }: CodexTermsTabProps) {
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set());

  const counts = useMemo(() => {
    const m = new Map<TermCategory, number>();
    for (const t of terms) m.set(t.category, (m.get(t.category) ?? 0) + 1);
    return m;
  }, [terms]);
  const chips = useMemo(
    () => [
      { key: 'all' as TermFilter, label: `全部 ${terms.length}` },
      ...TERM_CATEGORIES.filter((c) => (counts.get(c) ?? 0) > 0).map((c) => ({ key: c as TermFilter, label: `${c} ${counts.get(c)}` })),
    ],
    [terms.length, counts],
  );

  const filtered = useMemo(
    () => filterTerms(terms, query).filter((t) => category === 'all' || t.category === category),
    [terms, query, category],
  );
  const sections = useMemo(() => {
    const by = new Map<string, Term[]>();
    for (const t of filtered) by.set(t.category, [...(by.get(t.category) ?? []), t]);
    return [...by.entries()].map(([title, data]) => ({ title, data }));
  }, [filtered]);

  const toggle = (name: string) =>
    setOpen((prev) => {
      const next = new Set(prev);
      if (next.has(name)) next.delete(name);
      else next.add(name);
      return next;
    });

  return (
    <View style={styles.flex}>
      <TextInput
        testID="codex-term-search"
        value={query}
        onChangeText={onQueryChange}
        placeholder="搜索词条"
        placeholderTextColor={theme.subtle}
        clearButtonMode="while-editing"
        autoCorrect={false}
        style={[styles.search, { color: theme.text, borderColor: theme.border }]}
      />
      <View style={styles.chipsWrap}>
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.chips}>
          {chips.map((c) => {
            const on = category === c.key;
            return (
              <Pressable
                key={c.key}
                testID={`codex-term-chip-${c.key}`}
                onPress={() => onCategoryChange(c.key)}
                hitSlop={{ top: 7, bottom: 7 }}
                style={({ pressed }) => [
                  styles.chip,
                  // 二级筛选：比顶部的主标签小一号、轻一档——选中是淡底 + 强调色字，不用实心。
                  on ? { backgroundColor: hexToRgba(theme.accent, 0.14), borderColor: 'transparent' } : { borderColor: theme.border },
                  { opacity: pressed ? 0.6 : 1 },
                ]}
              >
                <Text style={[styles.chipText, { color: on ? theme.accent : theme.subtle }, on && styles.chipTextOn]}>{c.label}</Text>
              </Pressable>
            );
          })}
        </ScrollView>
      </View>
      {filtered.length === 0 ? (
        <Text testID="codex-no-match" style={[styles.empty, { color: theme.subtle }]}>
          {query.trim() ? `没有找到「${query.trim()}」` : '这个分类下还没有词条'}
        </Text>
      ) : (
        <SectionList
          testID="codex-term-list"
          sections={sections}
          keyExtractor={(t) => t.name}
          stickySectionHeadersEnabled={false}
          keyboardShouldPersistTaps="handled"
          contentContainerStyle={styles.content}
          renderSectionHeader={({ section }) => (
            <View style={styles.sectionHeader}>
              <Text style={[styles.sectionLabel, { color: theme.subtle }]}>{section.title}</Text>
            </View>
          )}
          renderItem={({ item }) => <TermRow t={item} theme={theme} expanded={open.has(item.name)} onToggle={toggle} />}
        />
      )}
    </View>
  );
}

const TermRow = memo(function TermRow({ t, theme, expanded, onToggle }: { t: Term; theme: Theme; expanded: boolean; onToggle: (name: string) => void }) {
  const text = (t.gloss?.[0] ?? t.def[0])?.text;
  const long = (text?.length ?? 0) > LONG_DEF;
  return (
    <Pressable
      testID={`codex-term-${t.name}`}
      onPress={() => long && onToggle(t.name)}
      style={({ pressed }) => [styles.row, { backgroundColor: pressed && long ? `${theme.subtle}22` : 'transparent' }]}
    >
      <Text numberOfLines={1} style={[styles.name, { color: theme.heading }]}>{t.name}</Text>
      {text ? (
        <Text numberOfLines={expanded ? undefined : 3} style={[styles.def, { color: theme.text }]}>{text}</Text>
      ) : null}
      {long && <Text style={[styles.more, { color: theme.accent }]}>{expanded ? '收起' : '展开'}</Text>}
    </Pressable>
  );
});

const styles = StyleSheet.create({
  flex: { flex: 1 },
  search: { borderWidth: StyleSheet.hairlineWidth, borderRadius: 12, paddingHorizontal: 16, minHeight: 44, fontSize: 15, marginBottom: 8 },
  chipsWrap: { marginBottom: 4 },
  chips: { gap: 8, paddingVertical: 4 },
  chip: { height: 30, borderRadius: 15, paddingHorizontal: 12, justifyContent: 'center', borderWidth: StyleSheet.hairlineWidth },
  chipText: { fontSize: 13, lineHeight: 18 },
  chipTextOn: { fontWeight: '600' },
  empty: { textAlign: 'center', marginTop: 40, fontSize: 13, lineHeight: 19 },
  content: { paddingBottom: 32 },
  sectionHeader: { paddingTop: 20, paddingBottom: 4 },
  sectionLabel: { fontSize: 12, fontWeight: '600', letterSpacing: 0.5 },
  row: { minHeight: 56, paddingVertical: 12, paddingHorizontal: 4, borderRadius: 8 },
  name: { fontSize: 15, lineHeight: 24, fontWeight: '600' },
  def: { fontSize: 15, lineHeight: 24, marginTop: 2 },
  more: { fontSize: 13, lineHeight: 19, fontWeight: '600', marginTop: 4 },
});
