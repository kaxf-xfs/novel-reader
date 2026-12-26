/**
 * 「创作」首页：接着写（最近的存档）→ 小说 → 旧版直写。
 * 外观和书架是同一套（浅色纸感、同样的大标题和小节线），两个 tab 之间切换不跳戏。
 */

import { useCallback, useEffect, useMemo, useState } from 'react';
import { RefreshControl, ScrollView, StyleSheet, Text, View } from 'react-native';

import { buildCover } from '../../lib/library/cover';
import { describeError, toWriterError, type WriterError } from '../../lib/writer/errors';
import { formatWhen } from '../../lib/writer/format';
import type { SaveMemory, SaveStatusHint } from '../../lib/writer/memory';
import { sortNovelsByActivity } from '../../lib/writer/novels';
import type { Novel, NovelSession } from '../../lib/writer/types';
import { ConnectionSheet } from '../ConnectionSheet';
import { Icon } from '../icons';
import { useNav } from '../Stack';
import { GUTTER, SERIF, TAB_HEIGHT, insets, radius, space, type } from '../theme';
import { Button, Notice, PulseDot, SectionLabel, Skeleton, Tap, usePalette } from '../ui';
import { useWriter, type Connection } from '../WriterContext';

/** 存档状态的说法：首页、存档列表共用这一处。 */
export function saveStatusLabel(status: SaveStatusHint): string {
  switch (status) {
    case 'writing':
      return '正在写下一章';
    case 'review':
      return '新的一章写好了';
    case 'choose':
      return '等你选下一步';
    case 'opening':
      return '还没开篇';
    case 'failed':
      return '上次没写成';
    default:
      return '';
  }
}

export function useMemoryVersion(): number {
  const { memory } = useWriter();
  const [v, setV] = useState(0);
  useEffect(() => memory.subscribe(() => setV((x) => x + 1)), [memory]);
  return v;
}

export function HomeScreen() {
  const p = usePalette();
  const nav = useNav();
  const { config, ready, api, memory, cache, conn, noteResult } = useWriter();
  const [novels, setNovels] = useState<Novel[] | null>(null);
  const [error, setError] = useState<WriterError | null>(null);
  const [loading, setLoading] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [showConn, setShowConn] = useState(false);
  const memVersion = useMemoryVersion();
  const configured = config.servers.length > 0;

  const load = useCallback(
    async (mode: 'initial' | 'refresh') => {
      if (mode === 'refresh') setRefreshing(true);
      else setLoading(true);
      try {
        const list = await api.listNovels();
        setNovels(list);
        setError(null);
        noteResult();
        void cache.setNovels(list);
      } catch (e) {
        const err = toWriterError(e);
        if (err.kind !== 'aborted') {
          setError(err);
          noteResult(err);
        }
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [api, cache, noteResult],
  );

  // 配置读出来之后、以及地址改了之后，重新拉一次
  const serverKey = config.servers.map((s) => s.url).join('|');
  useEffect(() => {
    if (!ready) return;
    if (!configured) {
      setNovels(null);
      setError(null);
      return;
    }
    // 先显示缓存里上次的小说列表，同时去电脑上取最新的
    let cancelled = false;
    void cache.getNovels().then((c) => {
      if (!cancelled && c) setNovels((prev) => prev ?? c.items);
    });
    void load('initial');
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready, serverKey]);

  const recents = useMemo(() => memory.recentSaves().slice(0, 4), [memory, memVersion]); // eslint-disable-line react-hooks/exhaustive-deps
  const hero = recents[0];

  const openSave = (m: SaveMemory) =>
    nav.push({ name: 'story', ctx: { novelId: m.novelId, sessionId: m.sessionId }, novelName: m.novelName, sessionName: m.sessionName });

  // 书默认按最近活动排（追加 4）：本地记的打开 / 写章时间 + 缓存里各本书最新存档的建立时间 + 书的建立时间
  const [cachedSessions, setCachedSessions] = useState<Record<string, NovelSession[] | undefined>>({});
  const novelIds = (novels ?? []).map((n) => n.id).join('|');
  useEffect(() => {
    if (!novelIds) return;
    let cancelled = false;
    void Promise.all(novelIds.split('|').map(async (id) => [id, (await cache.getSessions(id).catch(() => null))?.items] as const)).then((pairs) => {
      if (!cancelled) setCachedSessions(Object.fromEntries(pairs));
    });
    return () => {
      cancelled = true;
    };
    // 只在书目变了时读：读书时每次记位置都会让 memVersion 变，不能跟着每次都重读所有缓存
  }, [novelIds, cache]);
  const sortedNovels = useMemo(
    () => (novels ? sortNovelsByActivity(novels, { saves: memory.recentSaves(), sessions: cachedSessions }) : null),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [novels, cachedSessions, memory, memVersion],
  );

  const lastByNovel = useMemo(() => {
    const map = new Map<string, SaveMemory>();
    for (const m of memory.recentSaves()) if (!map.has(m.novelId)) map.set(m.novelId, m);
    return map;
  }, [memory, memVersion]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <View style={[styles.root, { backgroundColor: p.bg }]}>
      <View style={styles.header}>
        <Text style={[styles.title, { color: p.heading }]}>创作</Text>
        {ready && configured && <ConnPill conn={conn} onPress={() => setShowConn(true)} />}
      </View>

      {!ready ? null : !configured ? (
        <Welcome onConnect={() => setShowConn(true)} />
      ) : (
        <ScrollView
          contentContainerStyle={styles.content}
          showsVerticalScrollIndicator={false}
          refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => void load('refresh')} tintColor={p.accent} />}
        >
          {error && (
            <Notice
              tone="error"
              title={describeError(error).title}
              hint={describeError(error).hint}
              action={describeError(error).suggestSettings ? { label: '打开连接设置', onPress: () => setShowConn(true) } : { label: '再试一次', onPress: () => void load('initial') }}
              style={styles.notice}
            />
          )}

          {hero && <HeroCard save={hero} onPress={() => openSave(hero)} />}

          {recents.length > 1 && (
            <View style={styles.block}>
              <SectionLabel>最近</SectionLabel>
              {recents.slice(1).map((m) => (
                <Tap key={`${m.novelId}/${m.sessionId}`} onPress={() => openSave(m)} style={[styles.row, { borderBottomColor: p.hair }]} scale={1}>
                  <View style={styles.rowText}>
                    <Text style={[styles.rowTitle, { color: p.text }]} numberOfLines={1}>
                      {m.novelName || '未命名的小说'}
                      <Text style={{ color: p.muted, fontWeight: '400' }}>{`　${m.sessionName}`}</Text>
                    </Text>
                    <Text style={[styles.rowMeta, { color: p.muted }]} numberOfLines={1}>
                      {[m.chapterCount > 0 ? `${m.chapterCount} 章` : '', saveStatusLabel(m.status), formatWhen(m.openedAt)].filter(Boolean).join(' · ')}
                    </Text>
                  </View>
                  <Icon name="chevronRight" size={16} color={p.faint} />
                </Tap>
              ))}
            </View>
          )}

          {(novels !== null || !error) && (
          <View style={styles.block}>
            <SectionLabel>{novels ? `小说 · ${novels.length} 本` : '小说'}</SectionLabel>
            {novels === null && <NovelSkeleton />}
            {novels !== null && novels.length === 0 && (
              <Text style={[styles.emptyLine, { color: p.muted }]}>电脑上还没有小说。先在网页端建一本，这里就能看到。</Text>
            )}
            {(sortedNovels ?? []).map((n) => {
              const cover = buildCover(n.name);
              const last = lastByNovel.get(n.id);
              return (
                <Tap key={n.id} onPress={() => nav.push({ name: 'saves', novel: n })} style={[styles.novelRow, { borderBottomColor: p.hair }]} scale={1} testID={`novel-${n.id}`}>
                  <View style={[styles.cover, { backgroundColor: cover.background }]}>
                    <Text style={[styles.coverLabel, { color: cover.textColor }]} numberOfLines={2}>
                      {cover.label}
                    </Text>
                  </View>
                  <View style={styles.rowText}>
                    <Text style={[styles.novelTitle, { color: p.text }]} numberOfLines={1}>
                      {n.name}
                    </Text>
                    <Text style={[styles.rowMeta, { color: p.muted }]} numberOfLines={1}>
                      {last ? `上次写到 ${last.sessionName}${last.chapterCount > 0 ? ` · ${last.chapterCount} 章` : ''}` : '还没在手机上写过'}
                    </Text>
                  </View>
                  <Icon name="chevronRight" size={16} color={p.faint} />
                </Tap>
              );
            })}
          </View>
          )}

          <View style={styles.block}>
            <SectionLabel>另一种玩法</SectionLabel>
            <Tap onPress={() => nav.push({ name: 'directHome' })} style={[styles.directCard, { backgroundColor: p.surface, borderColor: p.hair }]} testID="open-direct">
              <View style={[styles.directIcon, { backgroundColor: p.accentSoft }]}>
                <Icon name="chat" size={20} color={p.accent} />
              </View>
              <View style={styles.rowText}>
                <Text style={[styles.novelTitle, { color: p.text }]}>旧版直写</Text>
                <Text style={[styles.rowMeta, { color: p.muted }]}>一段对话一直往下写，每段末尾点一个选项</Text>
              </View>
              <Icon name="chevronRight" size={16} color={p.faint} />
            </Tap>
          </View>
        </ScrollView>
      )}

      <ConnectionSheet visible={showConn} onClose={() => setShowConn(false)} />
    </View>
  );
}

function ConnPill({ conn, onPress }: { conn: Connection; onPress: () => void }) {
  const p = usePalette();
  const label =
    conn.status === 'online'
      ? conn.server?.label?.replace(/（.*）/, '') || '已连接'
      : conn.status === 'checking'
        ? '连接中'
        : conn.status === 'offline'
          ? '没连上'
          : '连接';
  const color = conn.status === 'online' ? p.accent : conn.status === 'offline' ? p.danger : p.faint;
  return (
    <Tap onPress={onPress} style={[styles.pill, { backgroundColor: p.surface, borderColor: p.outline }]} accessibilityLabel={`连接状态：${label}。点开连接设置`} testID="conn-pill" hitSlop={8}>
      {conn.status === 'checking' ? <PulseDot color={color} size={7} /> : <View style={[styles.pillDot, { backgroundColor: color }]} />}
      <Text style={[styles.pillText, { color: p.text }]}>{label}</Text>
    </Tap>
  );
}

function HeroCard({ save, onPress }: { save: SaveMemory; onPress: () => void }) {
  const p = usePalette();
  const cover = buildCover(save.novelName || '书');
  const status = saveStatusLabel(save.status);
  const live = save.status === 'writing';
  return (
    <Tap onPress={onPress} style={[styles.hero, { backgroundColor: p.accentSoft, borderColor: '#cfe3dd' }]} scale={0.985} testID="hero-card">
      <View style={[styles.heroCover, { backgroundColor: cover.background }]}>
        <Text style={[styles.heroCoverLabel, { color: cover.textColor }]} numberOfLines={2}>
          {cover.label}
        </Text>
      </View>
      <View style={styles.heroInfo}>
        <Text style={[styles.heroEyebrow, { color: p.accent }]}>接着写</Text>
        <Text style={[styles.heroTitle, { color: p.heading }]} numberOfLines={1}>
          {save.novelName || '未命名的小说'}
        </Text>
        <Text style={[styles.heroSub, { color: p.muted }]} numberOfLines={1}>
          {[save.sessionName, save.chapterCount > 0 ? `第 ${save.chapterCount} 章` : '', save.lastTitle].filter(Boolean).join(' · ')}
        </Text>
        {!!status && (
          <View style={styles.heroStatus}>
            {live ? <PulseDot color={p.accent} size={7} /> : <View style={[styles.pillDot, { backgroundColor: save.status === 'failed' ? p.danger : p.accent }]} />}
            <Text style={[styles.heroStatusText, { color: save.status === 'failed' ? p.danger : p.accent }]}>{status}</Text>
            <Text style={[styles.heroWhen, { color: p.muted }]}>{formatWhen(save.openedAt)}</Text>
          </View>
        )}
      </View>
    </Tap>
  );
}

function NovelSkeleton() {
  const p = usePalette();
  return (
    <View>
      {[0, 1, 2].map((i) => (
        <View key={i} style={[styles.novelRow, { borderBottomColor: p.hair }]}>
          <Skeleton width={44} height={59} style={{ borderRadius: 6 }} />
          <View style={styles.rowText}>
            <Skeleton width={`${46 + i * 12}%`} height={15} />
            <Skeleton width="34%" height={11} style={{ marginTop: 9 }} />
          </View>
        </View>
      ))}
    </View>
  );
}

function Welcome({ onConnect }: { onConnect: () => void }) {
  const p = usePalette();
  return (
    <View style={styles.welcome}>
      <View style={[styles.welcomeMark, { backgroundColor: p.accentSoft }]}>
        <Icon name="quill" size={28} color={p.accent} strokeWidth={1.4} />
      </View>
      <Text style={[styles.welcomeTitle, { color: p.heading }]}>在手机上，{'\n'}接着把故事写下去。</Text>
      <Text style={[styles.welcomeBody, { color: p.muted }]}>
        小说还是由家里电脑上的 ai-writer 来写，手机负责读章节、挑走向。先告诉它电脑在哪。
      </Text>
      <Button label="连接写作电脑" icon="link" onPress={onConnect} style={styles.welcomeButton} testID="welcome-connect" />
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, paddingTop: insets.top + 10 },
  header: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: GUTTER, marginBottom: space.lg, minHeight: 36 },
  title: { ...type.largeTitle },
  content: { paddingHorizontal: GUTTER, paddingBottom: TAB_HEIGHT + insets.bottom + space.xxl },
  notice: { marginBottom: space.lg },
  block: { marginTop: space.xxl },

  pill: { flexDirection: 'row', alignItems: 'center', gap: 7, height: 32, paddingHorizontal: 12, borderRadius: radius.pill, borderWidth: StyleSheet.hairlineWidth },
  pillDot: { width: 7, height: 7, borderRadius: 3.5 },
  pillText: { fontSize: 13, fontWeight: '600' },

  hero: { flexDirection: 'row', gap: 14, borderRadius: radius.lg, padding: 14, borderWidth: StyleSheet.hairlineWidth },
  heroCover: {
    width: 72,
    height: 96,
    borderRadius: 8,
    alignItems: 'center',
    justifyContent: 'center',
    padding: 8,
    shadowColor: '#000',
    shadowOpacity: 0.25,
    shadowRadius: 8,
    shadowOffset: { width: 0, height: 4 },
  },
  heroCoverLabel: { fontFamily: SERIF, fontSize: 22, fontWeight: '600', letterSpacing: 2, textAlign: 'center' },
  heroInfo: { flex: 1, minWidth: 0, justifyContent: 'center' },
  heroEyebrow: { ...type.eyebrow, letterSpacing: 2 },
  heroTitle: { fontSize: 18, lineHeight: 24, fontWeight: '600', marginTop: 5 },
  heroSub: { ...type.caption, marginTop: 3 },
  heroStatus: { flexDirection: 'row', alignItems: 'center', gap: 7, marginTop: 12 },
  heroStatusText: { fontSize: 12.5, fontWeight: '600' },
  heroWhen: { fontSize: 12, marginLeft: 'auto' },

  row: { flexDirection: 'row', alignItems: 'center', minHeight: 60, borderBottomWidth: StyleSheet.hairlineWidth, gap: space.md },
  rowText: { flex: 1, minWidth: 0 },
  rowTitle: { fontSize: 14.5, lineHeight: 20, fontWeight: '600' },
  rowMeta: { fontSize: 12, lineHeight: 16, marginTop: 3 },
  emptyLine: { ...type.callout, marginTop: space.lg },

  novelRow: { flexDirection: 'row', alignItems: 'center', gap: space.md, paddingVertical: space.md, borderBottomWidth: StyleSheet.hairlineWidth },
  cover: { width: 44, height: 59, borderRadius: 6, alignItems: 'center', justifyContent: 'center', padding: 6 },
  coverLabel: { fontFamily: SERIF, fontSize: 14, fontWeight: '600', letterSpacing: 1, textAlign: 'center' },
  novelTitle: { fontSize: 15.5, lineHeight: 21, fontWeight: '600' },

  directCard: { flexDirection: 'row', alignItems: 'center', gap: space.md, padding: 14, borderRadius: radius.lg, borderWidth: StyleSheet.hairlineWidth, marginTop: space.md },
  directIcon: { width: 40, height: 40, borderRadius: 20, alignItems: 'center', justifyContent: 'center' },

  welcome: { flex: 1, paddingHorizontal: 32, justifyContent: 'center', paddingBottom: TAB_HEIGHT + insets.bottom + 60 },
  welcomeMark: { width: 64, height: 64, borderRadius: 32, alignItems: 'center', justifyContent: 'center', marginBottom: space.xxl },
  welcomeTitle: { fontFamily: SERIF, fontSize: 26, lineHeight: 38, fontWeight: '600', letterSpacing: 0.5 },
  welcomeBody: { ...type.body, lineHeight: 24, marginTop: space.lg },
  welcomeButton: { marginTop: space.xxxl },
});
