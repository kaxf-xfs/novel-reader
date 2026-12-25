/**
 * 「旧版直写」首页：存档列表 + 新开一档（选卡、选开局、选模型）。
 * 点「开始写」才建档并发出第一轮——花钱的动作只由读者点按钮触发。
 */

import { useCallback, useEffect, useMemo, useState } from 'react';
import { FlatList, RefreshControl, ScrollView, StyleSheet, Text, View } from 'react-native';

import { describeError, toWriterError, type WriterError } from '../../lib/writer/errors';
import { formatUsd, formatWhen } from '../../lib/writer/format';
import type { DirectCard, DirectSaveInfo } from '../../lib/writer/types';
import { ConnectionSheet } from '../ConnectionSheet';
import { Icon } from '../icons';
import { useNav } from '../Stack';
import { GUTTER, insets, radius, space, type } from '../theme';
import { Button, Chip, IconButton, NavBar, Notice, Sheet, Skeleton, StateView, Tap, usePalette } from '../ui';
import { useWriter } from '../WriterContext';

type Provider = 'deepseek' | 'gemini-sub';

/** 模型的叫法和计费方式：列表、新开档共用这一处。 */
export function providerLabel(provider: string): string {
  return provider === 'gemini-sub' ? 'Gemini 会员' : 'DeepSeek Pro';
}

export function DirectHomeScreen() {
  const p = usePalette();
  const nav = useNav();
  const { api, noteResult } = useWriter();
  const [saves, setSaves] = useState<DirectSaveInfo[] | null>(null);
  const [cards, setCards] = useState<DirectCard[]>([]);
  const [error, setError] = useState<WriterError | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [scrolled, setScrolled] = useState(false);
  const [showNew, setShowNew] = useState(false);
  const [showConn, setShowConn] = useState(false);

  const [cardKey, setCardKey] = useState<string | null>(null);
  const [opening, setOpening] = useState(0);
  const [provider, setProvider] = useState<Provider>('deepseek');
  const [starting, setStarting] = useState(false);
  const [startError, setStartError] = useState<string | null>(null);

  const load = useCallback(
    async (refresh = false) => {
      if (refresh) setRefreshing(true);
      try {
        const d = await api.directHome();
        const sorted = [...d.saves].sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt));
        setSaves(sorted);
        setCards(d.cards);
        setError(null);
        noteResult();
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
    [api, noteResult],
  );

  useEffect(() => {
    void load();
  }, [load]);

  const card = useMemo(() => cards.find((c) => c.key === cardKey) ?? cards[0] ?? null, [cards, cardKey]);
  useEffect(() => {
    if (card) setOpening(Math.max(0, Math.min(card.openings.length - 1, (card.defaultOpening ?? 1) - 1)));
  }, [card]);

  const start = async () => {
    if (!card || starting) return;
    setStarting(true);
    setStartError(null);
    try {
      const save = await api.directCreate(card.key, provider);
      setShowNew(false);
      nav.push({ name: 'direct', id: save.id, cardName: save.cardName ?? card.name, opening: card.openings[opening] });
      void load();
    } catch (e) {
      const copy = describeError(toWriterError(e));
      setStartError(`${copy.title}。${copy.hint}`);
    } finally {
      setStarting(false);
    }
  };

  return (
    <View style={[styles.root, { backgroundColor: p.bg }]}>
      <NavBar
        title="旧版直写"
        onBack={nav.pop}
        bordered={scrolled}
        right={<IconButton icon="plus" label="新开一档" onPress={() => setShowNew(true)} color={p.accent} disabled={cards.length === 0} testID="direct-new" />}
      />

      {saves === null && !error && (
        <View style={styles.list}>
          {[0, 1, 2].map((i) => (
            <View key={i} style={[styles.row, { borderBottomColor: p.hair }]}>
              <View style={styles.rowText}>
                <Skeleton width={`${50 + i * 10}%`} height={15} />
                <Skeleton width="70%" height={11} style={{ marginTop: 9 }} />
              </View>
            </View>
          ))}
        </View>
      )}

      {saves === null && error && (
        <StateView
          icon="linkOff"
          title={describeError(error).title}
          hint={describeError(error).hint}
          primary={{ label: '再试一次', onPress: () => void load() }}
          secondary={describeError(error).suggestSettings ? { label: '连接设置', onPress: () => setShowConn(true) } : undefined}
          style={styles.state}
        />
      )}

      {saves !== null && saves.length === 0 && (
        <StateView
          icon="chat"
          title="还没有直写的存档"
          hint="选一张卡、挑一个开局，它就一段一段往下写，每段末尾给你几个选项。"
          primary={cards.length > 0 ? { label: '新开一档', onPress: () => setShowNew(true) } : undefined}
          style={styles.state}
        />
      )}

      {saves !== null && saves.length > 0 && (
        <FlatList
          data={saves}
          keyExtractor={(s) => s.id}
          contentContainerStyle={styles.list}
          onScroll={(e) => setScrolled(e.nativeEvent.contentOffset.y > 4)}
          scrollEventThrottle={32}
          refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => void load(true)} tintColor={p.accent} />}
          ListHeaderComponent={
            error ? <Notice tone="error" title={describeError(error).title} hint="下面是上次读到的列表。" action={{ label: '再试一次', onPress: () => void load(true) }} style={styles.notice} /> : null
          }
          renderItem={({ item }) => (
            <Tap onPress={() => nav.push({ name: 'direct', id: item.id, cardName: item.cardName })} style={[styles.row, { borderBottomColor: p.hair }]} scale={1} testID={`direct-${item.id}`}>
              <View style={styles.rowText}>
                <Text style={[styles.rowTitle, { color: p.text }]} numberOfLines={1}>
                  {item.lastHeading || item.cardName}
                </Text>
                <Text style={[styles.rowMeta, { color: p.muted }]} numberOfLines={1}>
                  {[item.lastHeading ? item.cardName : '', item.turnCount > 0 ? `${item.turnCount} 轮` : '还没开始', providerLabel(item.provider), item.provider === 'gemini-sub' ? '' : formatUsd(item.spentUsd)]
                    .filter(Boolean)
                    .join(' · ')}
                </Text>
              </View>
              <Text style={[styles.rowWhen, { color: p.faint }]}>{formatWhen(item.updatedAt)}</Text>
              <Icon name="chevronRight" size={16} color={p.faint} />
            </Tap>
          )}
        />
      )}

      <Sheet visible={showNew} onClose={() => !starting && setShowNew(false)} title="新开一档" testID="direct-new-sheet">
        <ScrollView showsVerticalScrollIndicator={false} keyboardShouldPersistTaps="handled">
          <Text style={[styles.label, { color: p.faint }]}>角色卡</Text>
          <View style={styles.chips}>
            {cards.map((c) => (
              <Chip key={c.key} label={c.name} selected={card?.key === c.key} onPress={() => setCardKey(c.key)} />
            ))}
          </View>

          <Text style={[styles.label, { color: p.faint }]}>开局</Text>
          <View style={[styles.openings, { borderColor: p.hair, backgroundColor: p.surface }]}>
            <ScrollView nestedScrollEnabled style={styles.openingsScroll} showsVerticalScrollIndicator={false}>
              {(card?.openings ?? []).map((text, i) => {
                const sel = i === opening;
                return (
                  <Tap key={i} onPress={() => setOpening(i)} scale={1} style={[styles.opening, i > 0 && { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: p.hair }]} accessibilityState={{ selected: sel }}>
                    <View style={[styles.radio, { borderColor: sel ? p.accent : p.outline }]}>{sel && <View style={[styles.radioDot, { backgroundColor: p.accent }]} />}</View>
                    <Text style={[styles.openingText, { color: sel ? p.text : p.muted }]} numberOfLines={sel ? 6 : 2}>
                      {text.replace(/^【|】$/g, '')}
                    </Text>
                  </Tap>
                );
              })}
            </ScrollView>
          </View>

          <Text style={[styles.label, { color: p.faint }]}>用哪个模型写</Text>
          <View style={styles.chips}>
            <Chip label="DeepSeek Pro" selected={provider === 'deepseek'} onPress={() => setProvider('deepseek')} />
            <Chip label="Gemini 会员" selected={provider === 'gemini-sub'} onPress={() => setProvider('gemini-sub')} />
          </View>
          <Text style={[styles.modelNote, { color: p.muted }]}>
            {provider === 'deepseek' ? '按量计费，一轮大约几美分，每轮写完会标出花了多少。' : '走会员，不另外花钱；有的卡会被它拒写，拒写了不会自动换成花钱的模型。'}
          </Text>

          {!!startError && <Text style={[styles.startError, { color: p.danger }]}>{startError}</Text>}
          <Button label="开始写" icon="pen" onPress={() => void start()} loading={starting} disabled={!card} style={styles.startButton} testID="direct-start" />
        </ScrollView>
      </Sheet>
      <ConnectionSheet visible={showConn} onClose={() => setShowConn(false)} />
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  state: { flex: 1, justifyContent: 'center', paddingBottom: 120 },
  list: { paddingHorizontal: GUTTER, paddingBottom: insets.bottom + space.xxl },
  notice: { marginTop: space.md },
  row: { flexDirection: 'row', alignItems: 'center', minHeight: 66, borderBottomWidth: StyleSheet.hairlineWidth, gap: space.sm },
  rowText: { flex: 1, minWidth: 0 },
  rowTitle: { fontSize: 15.5, lineHeight: 21, fontWeight: '600' },
  rowMeta: { fontSize: 12, lineHeight: 16, marginTop: 3 },
  rowWhen: { fontSize: 12 },

  label: { ...type.eyebrow, marginTop: space.lg, marginBottom: space.sm },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  openings: { borderRadius: radius.md, borderWidth: StyleSheet.hairlineWidth, overflow: 'hidden' },
  openingsScroll: { maxHeight: 216 },
  opening: { flexDirection: 'row', gap: 11, paddingHorizontal: 13, paddingVertical: 12, alignItems: 'flex-start' },
  radio: { width: 18, height: 18, borderRadius: 9, borderWidth: 1.5, alignItems: 'center', justifyContent: 'center', marginTop: 2 },
  radioDot: { width: 8, height: 8, borderRadius: 4 },
  openingText: { ...type.callout, lineHeight: 21, flex: 1 },
  modelNote: { ...type.caption, lineHeight: 18, marginTop: space.sm },
  startError: { ...type.footnote, marginTop: space.md },
  startButton: { marginTop: space.xl, marginBottom: space.sm },
});
