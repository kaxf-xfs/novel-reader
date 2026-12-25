/**
 * 「旧版直写」游玩页：一轮一轮往下读，每轮末尾点一个选项或自己写一句。
 * 版面和故事页同一套（跟着阅读主题和排版设置），生成中可以锁屏离开。
 */

import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Alert, AppState, FlatList, StyleSheet, Text, View } from 'react-native';
import { StatusBar } from 'expo-status-bar';

import { computeReaderStyles, type ReaderStyles } from '../../lib/settings/styles';
import { DirectController, type DirectLive, type DirectState } from '../../lib/writer/direct/controller';
import { parseDirectReply, type DirectOption, type DirectSection } from '../../lib/writer/direct/parse';
import { describeError } from '../../lib/writer/errors';
import { formatCharCount, formatElapsed, formatUsd } from '../../lib/writer/format';
import { countChars, parseBlocks, type InlineSpan } from '../../lib/writer/markdown';
import type { DirectTurn, DirectUserKind } from '../../lib/writer/types';
import { ReaderSettingsSheet } from '../../settings/ReaderSettingsSheet';
import { useSettings } from '../../settings/SettingsContext';
import { ConnectionSheet } from '../ConnectionSheet';
import { Icon } from '../icons';
import { useIsFocused, useNav } from '../Stack';
import { HIT, insets, paletteFromTheme, radius, space, type } from '../theme';
import { Button, IconButton, MenuRow, NavBar, Notice, PaletteProvider, PulseDot, Sheet, Skeleton, StateView, Tap, usePalette, useTicker } from '../ui';
import { useWriter } from '../WriterContext';
import { EndMark, FadeIn, PanelTitle, StoryBlock, WritingTail, animateLayout, splitHeading, type StoryItem } from '../story/parts';
import { ComposeSheet } from '../story/sheets';
import { providerLabel } from './DirectHomeScreen';

interface DirectPlayScreenProps {
  id: string;
  cardName: string;
  /** 从「新开一档」带过来的开局：进来后自动发出第一轮。 */
  opening?: string;
}

type Item =
  | StoryItem
  | { key: string; kind: 'user'; label: string; text: string; first: boolean }
  | { key: string; kind: 'meta'; text: string; warn?: string }
  | { key: string; kind: 'fold'; title: string; content: string };

type SheetName = 'more' | 'typography' | 'connection' | null;
const SHEET_SWAP_MS = 300;

function userLabel(kind: DirectUserKind): string {
  return kind === 'opening' ? '开局' : kind === 'option' ? '你选了' : '你写了';
}

/** 选项原文 → 给人看的一两行。 */
function userText(text: string, kind: DirectUserKind): string {
  if (kind === 'option') {
    const opt = parseDirectReply(`# 选项\n${text}`).options[0];
    if (opt) return [opt.label, opt.detail].filter(Boolean).join('\n');
  }
  return text.replace(/\*\*/g, '').replace(/^【|】$/g, '');
}

function replyItems(prefix: string, text: string, headingFallback: string): { items: Item[]; sections: DirectSection[]; optionsRaw: string } {
  const p = parseDirectReply(text);
  const items: Item[] = [];
  const heading = p.heading || headingFallback;
  if (heading) {
    const { eyebrow, lines } = splitHeading(heading);
    items.push({ key: `${prefix}-head`, kind: 'head', eyebrow, lines, chars: 0, first: true });
  }
  parseBlocks(p.body).forEach((b, i) => {
    if (b.type === 'paragraph') items.push({ key: `${prefix}-${i}`, kind: 'para', spans: b.spans });
    else if (b.type === 'rule') items.push({ key: `${prefix}-${i}`, kind: 'rule' });
    else items.push({ key: `${prefix}-${i}`, kind: 'para', spans: [{ text: b.text, bold: true } as InlineSpan] });
  });
  return { items, sections: p.sections, optionsRaw: p.optionsRaw };
}

function turnItems(t: DirectTurn, isLast: boolean, first: boolean): Item[] {
  const out: Item[] = [{ key: `${t.id}-user`, kind: 'user', label: userLabel(t.userKind), text: userText(t.user, t.userKind), first }];
  const { items, sections, optionsRaw } = replyItems(t.id, t.assistant, '');
  out.push(...items);
  const meta = [
    formatCharCount(countChars(parseDirectReply(t.assistant).body)),
    typeof t.elapsedMs === 'number' ? `写了 ${formatElapsed(t.elapsedMs)}` : '',
    t.provider === 'gemini-sub' ? '会员' : typeof t.costUsd === 'number' ? formatUsd(t.costUsd) : '',
  ]
    .filter(Boolean)
    .join(' · ');
  out.push({ key: `${t.id}-meta`, kind: 'meta', text: meta, warn: t.finishReason === 'length' ? '写到了长度上限，这一轮可能没写完' : undefined });
  sections.forEach((s, i) => out.push({ key: `${t.id}-fold-${i}`, kind: 'fold', title: s.title, content: s.content }));
  if (!isLast && optionsRaw) out.push({ key: `${t.id}-opts`, kind: 'fold', title: '当时的选项', content: optionsRaw.replace(/\*\*/g, '') });
  return out;
}

export function DirectPlayScreen({ id, cardName, opening }: DirectPlayScreenProps) {
  const { settings } = useSettings();
  const rs = useMemo(() => computeReaderStyles(settings), [settings]);
  const palette = useMemo(() => paletteFromTheme(rs.theme), [rs.theme]);
  const { api, noteResult } = useWriter();
  const nav = useNav();
  const focused = useIsFocused();

  const controller = useMemo(() => new DirectController({ api, id }), [api, id]);
  const [state, setState] = useState<DirectState>(() => controller.getState());
  const openingSent = useRef(false);

  useEffect(() => {
    const off = controller.subscribe(setState);
    void controller.open().then(() => {
      const s = controller.getState();
      // 新开的一档：自动发开局（只发一次；已经有内容或后台正在写就不发）
      if (opening && !openingSent.current && s.save && s.save.turns.length === 0 && !s.live) {
        openingSent.current = true;
        controller.send({ text: opening, kind: 'opening' }, opening);
      }
    });
    return () => {
      off();
      controller.dispose();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [controller]);

  useEffect(() => {
    let leftAt: number | null = null;
    const sub = AppState.addEventListener('change', (s) => {
      if (s === 'active') {
        controller.onForeground(leftAt === null ? 0 : Date.now() - leftAt);
        leftAt = null;
      } else if (leftAt === null) leftAt = Date.now();
    });
    return () => sub.remove();
  }, [controller]);

  useEffect(() => {
    if (state.loadError) noteResult(state.loadError);
    else if (state.save) noteResult();
  }, [state.loadError, state.save, noteResult]);

  const { save, live } = state;
  const turns = save?.turns ?? [];
  // 重写进行中：最后一轮先藏起来，由正在写的那一轮代替
  const shownTurns = useMemo(() => (live?.regenerate ? turns.slice(0, -1) : turns), [turns, live?.regenerate]);
  const lastTurn = shownTurns[shownTurns.length - 1];
  const busy = !!live && live.phase !== 'error';

  // 默认只排最后一轮，往前看再一轮一轮加
  const [anchor, setAnchor] = useState<number | null>(null);
  const startIndex = Math.max(0, Math.min(anchor ?? shownTurns.length - 1, shownTurns.length - 1));
  // 新的一轮写完：从它的开头读起
  const turnCount = shownTurns.length;
  const prevCount = useRef(turnCount);
  const listRef = useRef<FlatList<Item>>(null);
  const [listKey, setListKey] = useState(0);
  useEffect(() => {
    if (turnCount > prevCount.current && !live) {
      setAnchor(turnCount - 1);
      setListKey((k) => k + 1);
    }
    prevCount.current = turnCount;
  }, [turnCount, live]);

  const turnBlocks = useMemo(
    () => shownTurns.slice(startIndex).flatMap((t, i, arr) => turnItems(t, startIndex + i === shownTurns.length - 1 && !live, i === 0)),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [shownTurns, startIndex, !live],
  );
  const liveContent = live?.content ?? '';
  const liveBlocks = useMemo<Item[]>(() => {
    if (!live) return [];
    const out: Item[] = [{ key: 'live-user', kind: 'user', label: userLabel(live.kind), text: userText(live.userText, live.kind), first: turnBlocks.length === 0 }];
    if (liveContent) out.push(...replyItems('live', liveContent, '').items);
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [live?.userText, live?.kind, liveContent, turnBlocks.length === 0]);
  const data = useMemo(() => [...turnBlocks, ...liveBlocks], [turnBlocks, liveBlocks]);

  // 发出一轮：滚到底看进度
  const wasLive = useRef(false);
  useEffect(() => {
    if (live && !wasLive.current) setTimeout(() => listRef.current?.scrollToEnd({ animated: true }), 80);
    wasLive.current = !!live;
  }, [live]);

  const [sheet, setSheet] = useState<SheetName>(null);
  const [composing, setComposing] = useState(false);
  const [scrolled, setScrolled] = useState(false);
  const swapTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const swapSheet = (next: SheetName) => {
    setSheet(null);
    if (swapTimer.current) clearTimeout(swapTimer.current);
    swapTimer.current = setTimeout(() => setSheet(next), SHEET_SWAP_MS);
  };
  useEffect(() => () => void (swapTimer.current && clearTimeout(swapTimer.current)), []);

  const lastParsed = useMemo(() => (lastTurn ? parseDirectReply(lastTurn.assistant) : null), [lastTurn]);
  const pick = useCallback((o: DirectOption) => controller.send({ text: o.raw, kind: 'option' }, o.raw), [controller]);

  const regenerate = () => {
    setSheet(null);
    if (!lastTurn) return;
    const paid = save?.provider !== 'gemini-sub';
    setTimeout(() => {
      Alert.alert('重写这一轮？', `现在这一轮会被丢掉，用同一句话再写一次${paid ? '，会再花一次钱' : ''}。`, [
        { text: '不了', style: 'cancel' },
        { text: '重写', style: 'destructive', onPress: () => controller.send({ regenerate: true }, lastTurn.user) },
      ]);
    }, SHEET_SWAP_MS);
  };

  const subtitle = save
    ? [`${turns.length} 轮`, providerLabel(save.provider), save.provider === 'gemini-sub' ? '' : `已花 ${formatUsd(state.spentUsd)}`].filter(Boolean).join(' · ')
    : undefined;

  const footer = (
    <View style={styles.footer}>
      {live && live.phase !== 'error' && <LiveStatus live={live} />}
      {live && live.phase !== 'error' && liveContent.length > 0 && <WritingTail label={live.link === 'polling' ? '电脑那边还在写…' : '还在写…'} />}

      {live?.phase === 'error' && (
        <FadeIn id="direct-error">
          <Notice tone="error" title="这一轮没写成" hint={live.error} style={styles.errorNotice} />
          <Button label="再试一次" icon="refresh" onPress={() => controller.retry()} testID="direct-retry" />
          <Button label="先不写了" kind="quiet" size="md" onPress={() => controller.dismissError()} style={styles.quietBelow} />
        </FadeIn>
      )}

      {!live && save && turns.length === 0 && (
        <FadeIn id="direct-empty">
          <PanelTitle title="这一档还没开始" hint="写一句开局：谁、在哪、正要发生什么。" />
          <Button label="写开局" icon="pen" onPress={() => setComposing(true)} testID="direct-compose" />
        </FadeIn>
      )}

      {!live && lastParsed && (
        <FadeIn id={`opts-${lastTurn?.id}`}>
          <EndMark />
          {lastParsed.optionsParseFailed ? (
            <>
              <Notice tone="warn" title="这一轮的选项没认出来" hint="下面是它写的原文。想选哪个，用「自己写一句」告诉它（比如「选 2」）。" style={styles.errorNotice} />
              {!!lastParsed.optionsRaw && <Text style={[styles.rawOptions, { color: palette.text }]}>{lastParsed.optionsRaw.replace(/\*\*/g, '')}</Text>}
            </>
          ) : (
            <>
              <PanelTitle title="接下来" hint={lastParsed.optionsHeading.replace(/^【[^】]*】/, '') || '点一个看看，定了再写。'} />
              <DirectOptions options={lastParsed.options} onPick={pick} fontFamily={rs.paragraph.fontFamily} />
            </>
          )}
          <Button label="自己写一句" kind="secondary" size="md" icon="pen" onPress={() => setComposing(true)} style={styles.composeButton} testID="direct-compose" />
        </FadeIn>
      )}
    </View>
  );

  return (
    <PaletteProvider value={palette}>
      <View style={[styles.root, { backgroundColor: palette.bg }]} testID="direct-root">
        {focused && <StatusBar style={palette.dark ? 'light' : 'dark'} />}
        <NavBar
          title={save?.cardName ?? cardName}
          subtitle={subtitle}
          onBack={nav.pop}
          bordered={scrolled}
          right={<IconButton icon="more" label="更多" onPress={() => setSheet('more')} testID="direct-more" />}
        />

        {state.loading && !save && (
          <View style={[styles.skeleton, { paddingHorizontal: settings.marginH }]}>
            <Skeleton width="56%" height={22} style={{ marginBottom: 30 }} />
            {[100, 94, 100, 70, 100, 88].map((w, i) => (
              <Skeleton key={i} width={`${w}%`} height={13} style={{ marginBottom: i % 3 === 2 ? 28 : 13 }} />
            ))}
          </View>
        )}

        {!state.loading && !save && !!state.loadError && (
          <StateView
            icon="linkOff"
            title={describeError(state.loadError).title}
            hint={describeError(state.loadError).hint}
            primary={{ label: '再试一次', onPress: () => void controller.reload() }}
            secondary={describeError(state.loadError).suggestSettings ? { label: '连接设置', onPress: () => setSheet('connection') } : undefined}
            style={styles.state}
          />
        )}

        {save && (
          <FlatList
            key={listKey}
            ref={listRef}
            data={data}
            keyExtractor={(it) => it.key}
            renderItem={({ item }) => <DirectRow item={item} rs={rs} />}
            contentContainerStyle={[styles.content, rs.content]}
            ListHeaderComponent={
              startIndex > 0 ? (
                <Tap onPress={() => setAnchor(startIndex - 1)} style={styles.prev} scale={1} testID="direct-prev">
                  <Text style={[styles.prevText, { color: palette.muted }]}>往前看：第 {startIndex} 轮</Text>
                </Tap>
              ) : null
            }
            ListFooterComponent={footer}
            onScroll={(e) => setScrolled(e.nativeEvent.contentOffset.y > 4)}
            scrollEventThrottle={64}
            maintainVisibleContentPosition={{ minIndexForVisible: 0 }}
            initialNumToRender={14}
            windowSize={9}
            showsVerticalScrollIndicator={false}
            testID="direct-list"
          />
        )}

        <Sheet visible={sheet === 'more'} onClose={() => setSheet(null)} flush testID="direct-more-sheet">
          <View style={styles.menu}>
            <MenuRow icon="type" label="排版" hint="字体、字号、行距、主题，和看书是同一套" onPress={() => swapSheet('typography')} />
            <MenuRow icon="refresh" label="刷新" onPress={() => { setSheet(null); void controller.reload(); }} />
            <MenuRow icon="link" label="连接设置" onPress={() => swapSheet('connection')} />
            {!busy && !!lastTurn && <MenuRow icon="undo" label="重写这一轮" hint="丢掉最后一轮，用同一句话再写一次" onPress={regenerate} danger testID="direct-regen" />}
          </View>
        </Sheet>
        <ComposeSheet
          mode={composing ? 'say' : null}
          onClose={() => setComposing(false)}
          onSubmit={(_, r) => {
            setComposing(false);
            controller.send({ text: r.text, kind: turns.length ? 'custom' : 'opening' }, r.text);
          }}
        />
        <ReaderSettingsSheet visible={sheet === 'typography'} onClose={() => setSheet(null)} />
        <ConnectionSheet visible={sheet === 'connection'} onClose={() => setSheet(null)} />
      </View>
    </PaletteProvider>
  );
}

const DirectRow = memo(function DirectRow({ item, rs }: { item: Item; rs: ReaderStyles }) {
  const p = usePalette();
  const [open, setOpen] = useState(false);
  if (item.kind === 'user') {
    return (
      <View style={[styles.user, { borderLeftColor: p.accent }, !item.first && styles.userNext]}>
        <Text style={[styles.userLabel, { color: p.accent }]}>{item.label}</Text>
        <Text style={[styles.userText, { color: p.heading }]}>{item.text}</Text>
      </View>
    );
  }
  if (item.kind === 'meta') {
    return (
      <View style={styles.meta}>
        <Text style={[styles.metaText, { color: p.faint }]}>{item.text}</Text>
        {!!item.warn && <Text style={[styles.metaText, { color: p.warn }]}>{item.warn}</Text>}
      </View>
    );
  }
  if (item.kind === 'fold') {
    return (
      <Tap
        scale={1}
        onPress={() => {
          animateLayout();
          setOpen((o) => !o);
        }}
        style={[styles.fold, { backgroundColor: p.surface, borderColor: p.hair }]}
        accessibilityLabel={`${item.title}，点开查看`}
      >
        <View style={styles.foldHead}>
          <Text style={[styles.foldTitle, { color: p.muted }]}>{item.title}</Text>
          <View style={{ transform: [{ rotate: open ? '180deg' : '0deg' }] }}>
            <Icon name="chevronDown" size={15} color={p.faint} />
          </View>
        </View>
        {open && <Text style={[styles.foldBody, { color: p.text }]}>{item.content}</Text>}
      </Tap>
    );
  }
  return <StoryBlock item={item} rs={rs} />;
});

function LiveStatus({ live }: { live: DirectLive }) {
  const p = usePalette();
  useTicker(true);
  const written = countChars(parseDirectReply(live.content).body);
  const text =
    live.phase === 'connecting'
      ? '正在把这一轮送到电脑上'
      : live.phase === 'thinking'
        ? `正在构思${live.thinkingChars ? ` · 已经想了 ${live.thinkingChars.toLocaleString('en-US')} 字` : ''}`
        : `正在写 · ${formatCharCount(written)}`;
  return (
    <View style={[styles.live, { backgroundColor: p.surface, borderColor: p.hair }]} accessibilityRole="progressbar" accessibilityLabel={text}>
      <View style={styles.liveRow}>
        <PulseDot color={p.accent} size={8} />
        <Text style={[styles.liveText, { color: p.text }]} numberOfLines={1}>
          {text}
        </Text>
        <Text style={[styles.liveTime, { color: p.muted }]}>{formatElapsed(Date.now() - live.startedAt)}</Text>
      </View>
      <Text style={[styles.liveHint, { color: live.link === 'polling' ? p.warn : p.faint }]}>
        {live.link === 'polling' ? '实时连接断了，电脑那边还在写。这里每隔几秒更新一次。' : '一轮一般要两三分钟。可以锁屏或者切去别处，写完会自动存好。'}
      </Text>
    </View>
  );
}

function DirectOptions({ options, onPick, fontFamily }: { options: DirectOption[]; onPick: (o: DirectOption) => void; fontFamily?: string }) {
  const p = usePalette();
  const [selected, setSelected] = useState<number | null>(null);
  useEffect(() => setSelected(null), [options]);
  return (
    <View style={styles.options}>
      {options.map((o, i) => {
        const isSel = selected === i;
        return (
          <Tap
            key={o.num}
            testID={`direct-opt-${i}`}
            scale={isSel ? 1 : 0.985}
            onPress={() => {
              animateLayout();
              setSelected(isSel ? null : i);
            }}
            accessibilityState={{ selected: isSel }}
            style={[styles.option, { backgroundColor: isSel ? p.surfaceRaised : p.surface, borderColor: isSel ? p.accent : p.outline }]}
          >
            <View style={styles.optionHead}>
              <Text style={[styles.optionNum, { color: p.faint }]}>{String(o.num).padStart(2, '0')}</Text>
              <Text style={[styles.optionLabel, { color: p.heading, fontFamily }]}>{o.label.replace(/^【|】$/g, '')}</Text>
            </View>
            {!!o.detail && (
              <Text style={[styles.optionDetail, { color: p.text, fontFamily }]} numberOfLines={isSel ? undefined : 3}>
                {o.detail}
              </Text>
            )}
            {isSel && <Button label="选这个，往下写" icon="pen" onPress={() => onPick(o)} style={styles.optionGo} testID={`direct-opt-${i}-go`} />}
          </Tap>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  state: { flex: 1, justifyContent: 'center', paddingBottom: 120 },
  skeleton: { paddingTop: 36 },
  content: { paddingTop: 20, paddingBottom: insets.bottom + 56 },
  footer: { paddingBottom: 8 },
  menu: { paddingTop: space.xs },

  prev: { alignItems: 'center', justifyContent: 'center', minHeight: HIT, marginBottom: 8 },
  prevText: { fontSize: 13 },

  user: { borderLeftWidth: 2, paddingLeft: 14, paddingVertical: 2, marginTop: 8, marginBottom: 6 },
  userNext: { marginTop: 44 },
  userLabel: { ...type.eyebrow },
  userText: { fontSize: 15, lineHeight: 23, fontWeight: '500', marginTop: 6 },

  meta: { marginTop: 4, marginBottom: 14, gap: 3 },
  metaText: { fontSize: 12, lineHeight: 17, letterSpacing: 0.3 },

  fold: { borderRadius: radius.md, borderWidth: StyleSheet.hairlineWidth, paddingHorizontal: 14, marginBottom: 8 },
  foldHead: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', minHeight: HIT },
  foldTitle: { fontSize: 13.5, fontWeight: '500' },
  foldBody: { fontSize: 13.5, lineHeight: 21, paddingBottom: 14 },

  live: { borderRadius: radius.lg, borderWidth: StyleSheet.hairlineWidth, padding: 14, marginTop: 14, marginBottom: 10 },
  liveRow: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  liveText: { ...type.callout, fontWeight: '600', flex: 1 },
  liveTime: { fontSize: 12.5, fontVariant: ['tabular-nums'] },
  liveHint: { ...type.caption, lineHeight: 17, marginTop: 8 },

  errorNotice: { marginTop: 14, marginBottom: 14 },
  quietBelow: { marginTop: 6 },
  rawOptions: { fontSize: 14.5, lineHeight: 23, marginBottom: 16 },
  composeButton: { marginTop: 14 },

  options: { gap: 12 },
  option: { borderRadius: radius.lg, borderWidth: 1, paddingHorizontal: 16, paddingTop: 14, paddingBottom: 16 },
  optionHead: { flexDirection: 'row', alignItems: 'baseline', gap: 10 },
  optionNum: { fontSize: 12, fontVariant: ['tabular-nums'], letterSpacing: 1 },
  optionLabel: { fontSize: 17, lineHeight: 25, fontWeight: '600', flex: 1 },
  optionDetail: { fontSize: 15, lineHeight: 25, marginTop: 6, opacity: 0.86 },
  optionGo: { marginTop: 14 },
});
