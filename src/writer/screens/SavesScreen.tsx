/**
 * 一本小说的存档列表。用户的习惯是一个存档读一两章就开新档，一本书有几百个存档，
 * 所以：最近的在最前、默认只露 5 个（其余收进「更早的存档」）、可以按名字搜、右上角随时新开一档。
 * 先显示手机上缓存的上次列表，后台再去电脑上取最新的；回到这一页时也悄悄刷新一次。
 *
 * 后端的存档列表不带章数（那个字段恒为 0），所以只有在手机上打开过的存档
 * 才显示「几章 · 写到哪」，其余只显示创建时间——拿不到的数不硬造。
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { FlatList, RefreshControl, StyleSheet, Text, View } from 'react-native';

import { describeError, toWriterError, type WriterError } from '../../lib/writer/errors';
import { formatWhen } from '../../lib/writer/format';
import { sortSaves, visibleSaves } from '../../lib/writer/saves';
import type { SaveMemory } from '../../lib/writer/memory';
import type { Novel, NovelSession } from '../../lib/writer/types';
import { ConnectionSheet } from '../ConnectionSheet';
import { Icon } from '../icons';
import { useIsFocused, useNav } from '../Stack';
import { GUTTER, insets, radius, space, type } from '../theme';
import { Button, Field, IconButton, NavBar, Notice, Sheet, Skeleton, StateView, Tap, usePalette } from '../ui';
import { useWriter } from '../WriterContext';
import { saveStatusLabel, useMemoryVersion } from './HomeScreen';

const SEARCH_THRESHOLD = 8;

export function SavesScreen({ novel }: { novel: Novel }) {
  const p = usePalette();
  const nav = useNav();
  const { api, memory, cache, noteResult } = useWriter();
  const focused = useIsFocused();
  const [sessions, setSessions] = useState<NovelSession[] | null>(null);
  const [expanded, setExpanded] = useState(false);
  const [error, setError] = useState<WriterError | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [query, setQuery] = useState('');
  const [showNew, setShowNew] = useState(false);
  const [showConn, setShowConn] = useState(false);
  const [newName, setNewName] = useState('');
  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);
  const [scrolled, setScrolled] = useState(false);
  const memVersion = useMemoryVersion();

  const load = useCallback(
    async (refresh = false) => {
      if (refresh) setRefreshing(true);
      try {
        const list = await api.listSessions(novel.id);
        setSessions(list);
        setError(null);
        noteResult();
        void cache.setSessions(novel.id, list);
      } catch (e) {
        const err = toWriterError(e);
        if (err.kind !== 'aborted') {
          setError(err);
          noteResult(err);
        }
      } finally {
        setRefreshing(false);
      }
    },
    [api, cache, novel.id, noteResult],
  );

  // 先秒开缓存里的上次列表，同时去电脑上取最新的
  useEffect(() => {
    let cancelled = false;
    void cache.getSessions(novel.id).then((c) => {
      if (!cancelled && c) setSessions((prev) => prev ?? c.items);
    });
    void load();
    return () => {
      cancelled = true;
    };
  }, [load, cache, novel.id]);

  // 从存档里退回来：悄悄刷新一次（电脑上可能新开了存档）
  const wasFocused = useRef(focused);
  useEffect(() => {
    if (focused && !wasFocused.current) void load();
    wasFocused.current = focused;
  }, [focused, load]);

  const known = useMemo(() => {
    const map = new Map<string, SaveMemory>();
    for (const m of memory.recentSaves()) if (m.novelId === novel.id) map.set(m.sessionId, m);
    return map;
  }, [memory, novel.id, memVersion]); // eslint-disable-line react-hooks/exhaustive-deps

  const sorted = useMemo(() => (sessions ? sortSaves(sessions, (id) => known.get(id)?.openedAt) : []), [sessions, known]);
  const view = useMemo(
    () => visibleSaves(sorted, { expanded, query, known: (id) => known.get(id)?.lastTitle ?? '' }),
    [sorted, expanded, query, known],
  );

  const open = (s: NovelSession) =>
    nav.push({ name: 'story', ctx: { novelId: novel.id, sessionId: s.id }, novelName: novel.name, sessionName: s.name });

  const create = async () => {
    if (creating) return;
    setCreating(true);
    setCreateError(null);
    try {
      const session = await api.createSession(novel.id, newName.trim() || undefined);
      setShowNew(false);
      setNewName('');
      setSessions((prev) => (prev ? [session, ...prev] : [session]));
      open(session);
    } catch (e) {
      const copy = describeError(toWriterError(e));
      setCreateError(`${copy.title}。${copy.hint}`);
    } finally {
      setCreating(false);
    }
  };

  const showSearch = (sessions?.length ?? 0) > SEARCH_THRESHOLD;

  return (
    <View style={[styles.root, { backgroundColor: p.bg }]}>
      <NavBar
        title={novel.name}
        subtitle={sessions ? `${sessions.length} 个存档` : undefined}
        serif
        onBack={nav.pop}
        bordered={scrolled}
        right={<IconButton icon="plus" label="新开一个存档" onPress={() => setShowNew(true)} color={p.accent} testID="new-save" />}
      />

      {sessions === null && !error && <ListSkeleton />}

      {sessions === null && error && (
        <StateView
          icon="linkOff"
          title={describeError(error).title}
          hint={describeError(error).hint}
          primary={{ label: '再试一次', onPress: () => void load() }}
          secondary={describeError(error).suggestSettings ? { label: '连接设置', onPress: () => setShowConn(true) } : undefined}
          style={styles.state}
        />
      )}

      {sessions !== null && sessions.length === 0 && (
        <StateView
          icon="pen"
          title="这本书还没有存档"
          hint="开一个存档，从第一章写起。"
          primary={{ label: '新开一个存档', onPress: () => setShowNew(true) }}
          style={styles.state}
        />
      )}

      {sessions !== null && sessions.length > 0 && (
        <FlatList
          data={view.shown}
          keyExtractor={(s) => s.id}
          keyboardShouldPersistTaps="handled"
          keyboardDismissMode="on-drag"
          onScroll={(e) => setScrolled(e.nativeEvent.contentOffset.y > 4)}
          scrollEventThrottle={32}
          refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => void load(true)} tintColor={p.accent} />}
          contentContainerStyle={styles.list}
          initialNumToRender={14}
          ListHeaderComponent={
            <View>
              {error && (
                <Notice tone="error" title={describeError(error).title} hint="下面是上次读到的列表。" action={{ label: '再试一次', onPress: () => void load(true) }} style={styles.notice} />
              )}
              {showSearch && (
                <View style={styles.searchWrap}>
                  <View style={styles.searchIcon} pointerEvents="none">
                    <Icon name="search" size={17} color={p.faint} />
                  </View>
                  <Field
                    value={query}
                    onChangeText={setQuery}
                    placeholder="搜存档名"
                    autoCorrect={false}
                    returnKeyType="search"
                    clearButtonMode="while-editing"
                    style={styles.search}
                    testID="save-search"
                  />
                </View>
              )}
            </View>
          }
          ListEmptyComponent={<Text style={[styles.noMatch, { color: p.muted }]}>没有叫「{query.trim()}」的存档</Text>}
          ListFooterComponent={
            view.hidden > 0 ? (
              <Tap onPress={() => setExpanded(true)} style={[styles.more, { borderColor: p.outline, backgroundColor: p.surface }]} testID="saves-more">
                <Text style={[styles.moreText, { color: p.text }]}>更早的存档（{view.hidden} 个）</Text>
                <Icon name="chevronDown" size={16} color={p.muted} />
              </Tap>
            ) : null
          }
          renderItem={({ item }) => {
            const m = known.get(item.id);
            const status = m ? saveStatusLabel(m.status) : '';
            return (
              <Tap onPress={() => open(item)} style={[styles.row, { borderBottomColor: p.hair }]} scale={1} testID={`save-${item.id}`}>
                <View style={styles.rowText}>
                  <Text style={[styles.rowTitle, { color: p.text }]} numberOfLines={1}>
                    {item.name}
                  </Text>
                  <Text style={[styles.rowMeta, { color: p.muted }]} numberOfLines={1}>
                    {m && m.chapterCount > 0
                      ? [`${m.chapterCount} 章`, m.lastTitle, status].filter(Boolean).join(' · ')
                      : m && status
                        ? status
                        : `建于 ${formatWhen(item.createdAt)}`}
                  </Text>
                </View>
                {m && <Text style={[styles.rowWhen, { color: p.faint }]}>{formatWhen(m.openedAt)}</Text>}
                <Icon name="chevronRight" size={16} color={p.faint} />
              </Tap>
            );
          }}
        />
      )}

      <Sheet visible={showNew} onClose={() => !creating && setShowNew(false)} title="新开一个存档" testID="new-save-sheet">
        <Text style={[styles.sheetLead, { color: p.muted }]}>新存档从这本书的初始人物和设定开始，和别的存档互不影响。</Text>
        <Field
          value={newName}
          onChangeText={setNewName}
          placeholder="名字可以不填，会自动编号"
          maxLength={30}
          returnKeyType="done"
          onSubmitEditing={() => void create()}
          testID="new-save-name"
        />
        {!!createError && <Text style={[styles.createError, { color: p.danger }]}>{createError}</Text>}
        <Button label="建好并开始写" onPress={() => void create()} loading={creating} style={styles.createButton} testID="new-save-confirm" />
      </Sheet>
      <ConnectionSheet visible={showConn} onClose={() => setShowConn(false)} />
    </View>
  );
}

function ListSkeleton() {
  const p = usePalette();
  return (
    <View style={styles.list}>
      {[52, 38, 60, 44, 56, 40, 48].map((w, i) => (
        <View key={i} style={[styles.row, { borderBottomColor: p.hair }]}>
          <View style={styles.rowText}>
            <Skeleton width={`${w}%`} height={15} />
            <Skeleton width="30%" height={11} style={{ marginTop: 9 }} />
          </View>
        </View>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  state: { flex: 1, justifyContent: 'center', paddingBottom: 120 },
  list: { paddingHorizontal: GUTTER, paddingBottom: insets.bottom + space.xxl },
  notice: { marginTop: space.md },
  searchWrap: { marginTop: space.md, marginBottom: space.xs, justifyContent: 'center' },
  searchIcon: { position: 'absolute', left: 13, zIndex: 1 },
  search: { paddingLeft: 38, minHeight: 44, paddingVertical: 10, borderRadius: radius.md },
  noMatch: { ...type.callout, textAlign: 'center', marginTop: 48 },
  row: { flexDirection: 'row', alignItems: 'center', minHeight: 64, borderBottomWidth: StyleSheet.hairlineWidth, gap: space.sm },
  rowText: { flex: 1, minWidth: 0 },
  rowTitle: { fontSize: 15.5, lineHeight: 21, fontWeight: '600' },
  rowMeta: { fontSize: 12, lineHeight: 16, marginTop: 3 },
  rowWhen: { fontSize: 12 },
  more: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    minHeight: 46,
    marginTop: space.lg,
    borderRadius: radius.md,
    borderWidth: StyleSheet.hairlineWidth,
  },
  moreText: { fontSize: 14, fontWeight: '600' },
  sheetLead: { ...type.callout, marginBottom: space.lg },
  createError: { ...type.footnote, marginTop: space.sm },
  createButton: { marginTop: space.lg, marginBottom: space.sm },
});
