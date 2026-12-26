/**
 * 故事页：读一个存档的章节，在章末挑下一步，看着新的一章写出来。
 *
 * 版面跟着阅读页走：同一套主题、字体、字号、行距、页边距（读者在「排版」里调的），
 * 上下连续滑动。新的一章直接接在上一章后面写出来——点完卡不用换页、不用等一个
 * 转圈的遮罩，字一边写一边就能读。
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Animated, AppState, Easing, FlatList, StyleSheet, Text, View, type NativeScrollEvent, type NativeSyntheticEvent, type ViewToken } from 'react-native';
import { StatusBar } from 'expo-status-bar';

import { computeReaderStyles } from '../../lib/settings/styles';
import { describeError } from '../../lib/writer/errors';
import { formatCharCount } from '../../lib/writer/format';
import { countChars } from '../../lib/writer/markdown';
import { intentFromCustom, intentFromDirectContinue, intentFromOpening, intentFromOption } from '../../lib/writer/options';
import type { StoryState } from '../../lib/writer/story';
import { StoryController } from '../../lib/writer/storyController';
import type { ActionOption, ActionPreset, DataContext, SceneContinuity, SceneType } from '../../lib/writer/types';
import { ReaderSettingsSheet } from '../../settings/ReaderSettingsSheet';
import { useSettings } from '../../settings/SettingsContext';
import { ConnectionSheet } from '../ConnectionSheet';
import { Icon } from '../icons';
import { useIsFocused, useNav } from '../Stack';
import { insets, motion, paletteFromTheme, radius } from '../theme';
import { Button, IconButton, NATIVE_DRIVER, NavBar, Notice, PaletteProvider, PulseDot, Skeleton, StateView, Tap, usePalette } from '../ui';
import { useWriter } from '../WriterContext';
import {
  ActionCards,
  BannerView,
  CardsSkeleton,
  EndMark,
  FadeIn,
  FailedPanel,
  IntentLine,
  OpeningPanel,
  PanelTitle,
  ReviewPanel,
  StoryBlock,
  Tracker,
  WritingTail,
  chapterItems,
  draftItems,
  type StoryItem,
} from '../story/parts';
import { ComposeSheet, MoreSheet, TocSheet, type ComposeMode, type ComposeResult } from '../story/sheets';

interface StoryScreenProps {
  ctx: DataContext;
  novelName: string;
  sessionName: string;
}

type SheetName = 'more' | 'toc' | 'typography' | 'connection' | null;

/** 一个浮层关掉到下一个打开之间留的时间：等关闭动画走完，避免两个原生 Modal 叠在一起。 */
const SHEET_SWAP_MS = 300;
const NEAR_END_PX = 260;
const SPOT_SAVE_MS = 600;

export function StoryScreen({ ctx, novelName, sessionName }: StoryScreenProps) {
  const { settings } = useSettings();
  const rs = useMemo(() => computeReaderStyles(settings), [settings]);
  const palette = useMemo(() => paletteFromTheme(rs.theme), [rs.theme]);
  const { api, memory, cache, noteResult } = useWriter();
  const nav = useNav();
  const focused = useIsFocused();

  const controller = useMemo(
    () => new StoryController({ api, memory, cache, ctx, names: { novelName, sessionName } }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [api, memory, cache, ctx.novelId, ctx.sessionId],
  );
  const [state, setState] = useState<StoryState>(() => controller.getState());

  useEffect(() => {
    setState(controller.getState());
    const off = controller.subscribe(setState);
    void controller.open();
    return () => {
      off();
      controller.dispose();
    };
  }, [controller]);

  // 切后台 / 回前台
  useEffect(() => {
    let leftAt: number | null = null;
    const sub = AppState.addEventListener('change', (s) => {
      if (s === 'active') {
        const away = leftAt === null ? 0 : Date.now() - leftAt;
        leftAt = null;
        controller.onForeground(away);
      } else if (leftAt === null) {
        leftAt = Date.now();
        void memory.flush();
      }
    });
    return () => sub.remove();
  }, [controller, memory]);

  // 连接状态顺手同步给首页的小圆点
  useEffect(() => {
    if (state.loadError) noteResult(state.loadError);
    else if (state.phase.kind !== 'loading' && !state.verifying) noteResult();
  }, [state.loadError, state.phase.kind, state.verifying, noteResult]);

  const { phase, chapters, draft, intent, banner } = state;

  // ── 从哪一章开始排 ──────────────────────────────────────────────────────
  const layoutSig = `${settings.fontId}/${settings.fontSize}/${settings.lineHeightMul}/${settings.paragraphSpacing}/${settings.marginH}`;
  const [anchor, setAnchor] = useState<number | null>(null);
  const [listKey, setListKey] = useState(0);
  const restore = useRef<{ offset: number; index: number } | null>(null);
  const [restoring, setRestoring] = useState(false);
  const decided = useRef(false);
  const pinFirst = useRef(false);

  useEffect(() => {
    // 有缓存的章节就先按它排（还在和电脑核对也一样），没有才等
    if (phase.kind === 'loading' && chapters.length === 0) return;
    if (decided.current) {
      // 空存档写出了第一章：从它排起并钉住，之后再写新章时它不会从列表顶上消失
      if (pinFirst.current && chapters.length > 0) {
        pinFirst.current = false;
        setAnchor(0);
      }
      return;
    }
    decided.current = true;
    if (chapters.length === 0) {
      pinFirst.current = true;
      return;
    }
    const spot = memory.getSave(ctx)?.reading;
    const idx = spot ? chapters.findIndex((c) => c.number === spot.chapterNumber) : -1;
    if (spot && idx >= 0) {
      setAnchor(idx);
      if (spot.layoutSig === layoutSig && spot.offset > 40) {
        restore.current = { offset: spot.offset, index: spot.index };
        setRestoring(true);
      }
    } else {
      setAnchor(chapters.length - 1);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [phase.kind, chapters.length]);

  const startIndex = Math.min(anchor ?? Math.max(chapters.length - 1, 0), Math.max(chapters.length - 1, 0));

  // ── 列表内容 ────────────────────────────────────────────────────────────
  const chapterBlocks = useMemo(
    () => chapters.slice(startIndex).flatMap((c, i) => chapterItems(c, i === 0)),
    [chapters, startIndex],
  );
  const draftText = draft?.text ?? '';
  const showIntent = !!intent && (phase.kind === 'writing' || phase.kind === 'review' || phase.kind === 'advancing' || phase.kind === 'failed');
  const draftBlocks = useMemo(
    () => (draft && draftText ? draftItems(draft, chapterBlocks.length === 0 && !showIntent, showIntent) : []),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [draftText, draft?.number, draft?.title, chapterBlocks.length === 0, showIntent],
  );
  const data = useMemo<StoryItem[]>(() => {
    const out: StoryItem[] = [...chapterBlocks];
    if (showIntent && intent) out.push({ key: 'intent', kind: 'intent', intent });
    if (phase.kind === 'writing') out.push({ key: 'tracker', kind: 'tracker' });
    out.push(...draftBlocks);
    return out;
  }, [chapterBlocks, draftBlocks, showIntent, intent, phase.kind]);

  // ── 滚动 ────────────────────────────────────────────────────────────────
  const listRef = useRef<FlatList<StoryItem>>(null);
  const headerH = useRef(0);
  const yRef = useRef(0);
  const topIndexRef = useRef(0);
  const saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [nearEnd, setNearEnd] = useState(true);
  const [scrolled, setScrolled] = useState(false);
  const [topChapter, setTopChapter] = useState<number | null>(null);

  const saveSpot = useCallback(() => {
    const first = chapters[startIndex];
    if (!first || restore.current) return;
    memory.patchSave(ctx, {
      reading: { chapterNumber: first.number, offset: Math.max(0, yRef.current - headerH.current), index: topIndexRef.current, layoutSig },
    });
  }, [chapters, startIndex, memory, ctx, layoutSig]);

  const onScroll = useCallback(
    (e: NativeSyntheticEvent<NativeScrollEvent>) => {
      const { contentOffset, contentSize, layoutMeasurement } = e.nativeEvent;
      yRef.current = contentOffset.y;
      const near = contentSize.height - (contentOffset.y + layoutMeasurement.height) < NEAR_END_PX;
      setNearEnd((prev) => (prev === near ? prev : near));
      const sc = contentOffset.y > 4;
      setScrolled((prev) => (prev === sc ? prev : sc));
      if (saveTimer.current) clearTimeout(saveTimer.current);
      saveTimer.current = setTimeout(saveSpot, SPOT_SAVE_MS);
    },
    [saveSpot],
  );

  useEffect(
    () => () => {
      if (saveTimer.current) clearTimeout(saveTimer.current);
    },
    [],
  );

  const onViewable = useRef(({ viewableItems }: { viewableItems: ViewToken[] }) => {
    const top = viewableItems[0];
    if (!top) return;
    topIndexRef.current = top.index ?? 0;
    const key = String((top.item as StoryItem).key);
    const m = /^c(\d+)-/.exec(key);
    setTopChapter(m ? Number(m[1]) : null);
  }).current;
  const viewability = useRef({ itemVisiblePercentThreshold: 10 }).current;

  // 回到上次读到的位置：先让它之前的段落排出来，再跳过去，期间把列表藏住
  const tryRestore = useCallback(() => {
    const r = restore.current;
    if (!r) return;
    listRef.current?.scrollToOffset({ offset: r.offset + headerH.current, animated: false });
    restore.current = null;
    setTimeout(() => setRestoring(false), 60);
  }, []);
  useEffect(() => {
    if (!restoring) return;
    const t = setTimeout(tryRestore, 500); // 兜底：内容尺寸事件没来也不能一直藏着
    return () => clearTimeout(t);
  }, [restoring, tryRestore]);

  const scrollToEnd = useCallback(() => listRef.current?.scrollToEnd({ animated: true }), []);

  // 点完卡：把「这一章的走向 + 进度」滚到眼前
  const prevKind = useRef(phase.kind);
  useEffect(() => {
    const was = prevKind.current;
    prevKind.current = phase.kind;
    if (was === phase.kind) return;
    if (phase.kind === 'writing' && (was === 'choose' || was === 'opening' || was === 'failed' || was === 'review' || was === 'plan')) {
      setTimeout(scrollToEnd, 80);
    }
  }, [phase.kind, scrollToEnd]);

  // ── 浮层 ────────────────────────────────────────────────────────────────
  const [sheet, setSheet] = useState<SheetName>(null);
  const [compose, setCompose] = useState<ComposeMode | null>(null);
  const swapTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const swapSheet = (next: SheetName) => {
    setSheet(null);
    if (swapTimer.current) clearTimeout(swapTimer.current);
    swapTimer.current = setTimeout(() => setSheet(next), SHEET_SWAP_MS);
  };
  useEffect(
    () => () => {
      if (swapTimer.current) clearTimeout(swapTimer.current);
    },
    [],
  );

  // ── 开篇用的预设 ────────────────────────────────────────────────────────
  // 空存档（新开的那种）一进来就去取，不等对账做完；先用缓存里上次取到的
  const [presets, setPresets] = useState<ActionPreset[] | null>(null);
  const wantPresets = phase.kind === 'opening' || (phase.kind === 'loading' && chapters.length === 0);
  const presetsAsked = useRef(false);
  useEffect(() => {
    if (!wantPresets || presetsAsked.current) return;
    presetsAsked.current = true;
    let cancelled = false;
    let fresh = false;
    void cache.getPresets(ctx.novelId).then((c) => {
      if (!cancelled && !fresh && c && c.items.length > 0) setPresets(c.items);
    });
    api
      .listPresets(ctx.novelId)
      .then((list) => {
        fresh = true;
        if (cancelled) return;
        setPresets(list);
        void cache.setPresets(ctx.novelId, list);
      })
      .catch(() => !cancelled && setPresets((prev) => prev ?? []));
    return () => {
      cancelled = true;
    };
  }, [wantPresets, api, cache, ctx.novelId]);

  // ── 动作 ────────────────────────────────────────────────────────────────
  const startFromCard = (opt: ActionOption, continuity: SceneContinuity | undefined) => controller.start(intentFromOption(opt, continuity));
  const startOpening = (text: string, sceneType: SceneType | undefined) => controller.start(intentFromOpening(text, sceneType, 'continue'));

  const lastScene = useMemo(() => {
    const opts = phase.kind === 'choose' ? phase.options : [];
    const pov = opts.find((o) => o.pov_character && o.type !== 'perspective_switch')?.pov_character;
    return { sceneType: undefined as SceneType | undefined, pov };
  }, [phase]);

  const onCompose = (mode: ComposeMode, r: ComposeResult) => {
    setCompose(null);
    if (mode === 'custom') controller.start(intentFromCustom(r.text, r.sceneType, r.continuity === 'complete' ? 'complete' : 'continue'));
    else if (mode === 'continue') {
      controller.start(intentFromDirectContinue(lastScene, r.continuity === 'transition' ? undefined : r.continuity, r.text));
    } else if (mode === 'revise') controller.revise(r.text);
    else void controller.regenerate(r.text);
  };

  const running = phase.kind === 'writing' || phase.kind === 'advancing';
  const offlineReason = state.linkError ? describeError(state.linkError).title : undefined;
  const draftChars = useMemo(() => countChars(draftText), [draftText]);

  // ── 导航栏副标题：读到哪 / 正在干什么 ───────────────────────────────────
  const subtitle = useMemo(() => {
    if (phase.kind === 'writing') return phase.revising ? '正在重写这一章' : '正在写下一章';
    if (phase.kind === 'advancing') return '正在准备行动卡';
    const n = topChapter ?? chapters[startIndex]?.number;
    if (chapters.length === 0) return sessionName;
    if (!n) return sessionName;
    // 屏幕顶上是还没进章节列表的那一章（刚写完、待确认）：不写「第 3 / 2 章」这种对不上的数
    if (!chapters.some((c) => c.number === n)) return `${sessionName} · 第 ${n} 章`;
    return `${sessionName} · 第 ${n} / ${chapters.length} 章`;
  }, [phase, topChapter, chapters, startIndex, sessionName]);

  // ── 收尾面板（列表的 footer） ───────────────────────────────────────────
  const footer = (
    <View style={styles.footer}>
      {banner && <BannerView banner={banner} onDismiss={() => controller.dismissBanner()} />}

      {phase.kind === 'opening' && (
        <FadeIn id="opening">
          <View style={styles.openingHead}>
            <Text style={[styles.openingNovel, { color: palette.heading, fontFamily: rs.heading.fontFamily }]}>{novelName}</Text>
            <Text style={[styles.openingSave, { color: palette.muted }]}>{sessionName} · 还没有章节</Text>
          </View>
          <OpeningPanel presets={presets} onStart={startOpening} busy={state.verifying} />
        </FadeIn>
      )}

      {phase.kind === 'choose' && (
        <FadeIn id="choose">
          <EndMark />
          <PanelTitle
            title="接下来"
            hint={
              state.regenerating
                ? '正在想新的一批，可能要一两分钟。'
                : phase.options.length > 0
                  ? '点一张看看，定了再写。'
                  : '上一批行动卡找不回来了。可以换一批，或者自己说接下来写什么。'
            }
            right={
              phase.options.length > 0 && !state.regenerating ? (
                <Tap onPress={() => setCompose('regen')} style={[styles.regen, { borderColor: palette.outline }]} accessibilityLabel="换一批行动卡" testID="regen" hitSlop={6}>
                  <Icon name="refresh" size={14} color={palette.muted} />
                  <Text style={[styles.regenText, { color: palette.muted }]}>换一批</Text>
                </Tap>
              ) : undefined
            }
          />
          {state.regenerating ? (
            <CardsSkeleton />
          ) : (
            <ActionCards options={phase.options} onStart={startFromCard} fontFamily={rs.paragraph.fontFamily} disabled={state.verifying} />
          )}
          {!state.regenerating && (
            <View style={styles.altRow}>
              <Button label="自己写一句" kind="secondary" size="md" icon="pen" onPress={() => setCompose('custom')} disabled={state.verifying} style={styles.flex} testID="alt-custom" />
              <Button label="顺着写" kind="secondary" size="md" icon="arrowDown" onPress={() => setCompose('continue')} disabled={state.verifying} style={styles.flex} testID="alt-continue" />
            </View>
          )}
          {phase.options.length === 0 && !state.regenerating && (
            <Button label="换一批行动卡" kind="quiet" size="md" icon="refresh" onPress={() => setCompose('regen')} style={styles.altSolo} testID="regen-empty" />
          )}
        </FadeIn>
      )}

      {phase.kind === 'writing' && draftChars > 0 && (
        <WritingTail label={state.unreachable ? '现在问不到电脑，连上后接着显示' : phase.stage === 'check' ? '写完了，正在通读一遍…' : phase.link === 'polling' ? '电脑那边还在写，写完整章显示' : '还在写…'} />
      )}

      {phase.kind === 'review' && (
        <FadeIn id={`review-${phase.approval.runId}`}>
          <EndMark />
          <ReviewPanel
            approval={phase.approval}
            stale={phase.stale}
            chars={draftChars}
            busy={state.busy}
            onApprove={() => controller.approve()}
            onRevise={() => setCompose('revise')}
            onDiscard={() => void controller.discard()}
          />
        </FadeIn>
      )}

      {phase.kind === 'advancing' && (
        <FadeIn id="advancing">
          <EndMark />
          <PanelTitle title="正在准备接下来的走向" hint="先把这一章发生的事记下来，再想几种往下走的可能。" />
          <Tracker stages={['memory', 'cards']} current={phase.stage} link={phase.link} startedAt={state.runStartedAt} offline={state.unreachable} offlineReason={offlineReason} />
        </FadeIn>
      )}

      {phase.kind === 'failed' && (
        <FadeIn id="failed">
          {!showIntent && <EndMark />}
          <View style={styles.failedGap} />
          <FailedPanel reason={phase.reason} canRetry={phase.canRetry} busy={state.busy} onRetry={() => controller.retry()} onBack={() => void controller.abandon()} />
        </FadeIn>
      )}

      {phase.kind === 'plan' && (
        <FadeIn id="plan">
          <EndMark />
          <PanelTitle
            title={phase.approval.plan.chapter_title ? `计划：${phase.approval.plan.chapter_title}` : '这一章的写作计划'}
            hint={String(phase.approval.plan.core_event || phase.approval.plan.focus_action || '这本书开了「先看计划再写」。要细改计划，请到电脑上的网页端。')}
          />
          <Button label="按这个计划写" icon="pen" onPress={() => controller.approvePlan()} disabled={state.busy} testID="plan-approve" />
          <Button label="丢掉这个计划" kind="quiet" size="md" onPress={() => void controller.discard()} loading={state.busy} style={styles.altSolo} />
        </FadeIn>
      )}

      {phase.kind === 'arcs' && (
        <FadeIn id="arcs">
          <EndMark />
          <PanelTitle
            title="剧情线有更新"
            hint={`后台整理出 ${(phase.review.arc_updates?.length ?? 0) + (phase.review.suggestions?.length ?? 0)} 条剧情线变化。这里可以直接接受它对已有剧情线的更新并继续；要逐条修改或新建剧情线，请到电脑上的网页端。`}
          />
          <Button label="接受更新，出行动卡" icon="sparkle" onPress={() => controller.confirmArcs()} testID="arcs-confirm" />
        </FadeIn>
      )}
    </View>
  );

  const header =
    startIndex > 0 ? (
      <View onLayout={(e) => (headerH.current = e.nativeEvent.layout.height)}>
        <Tap
          onPress={() => {
            headerH.current = 0;
            setAnchor(startIndex - 1);
          }}
          style={styles.prev}
          scale={1}
          testID="prev-chapter"
        >
          <Text style={[styles.prevText, { color: palette.muted }]}>往前看：第 {chapters[startIndex - 1].number} 章</Text>
        </Tap>
      </View>
    ) : null;

  // 有缓存的章节时直接显示章节；什么都没有才用骨架屏 / 整页报错
  const nothingToShow = phase.kind === 'loading' && chapters.length === 0;
  // 核对失败的提示浮在底部：给列表末尾多留出它的高度，最后几行不被挡住
  const verifyFailed = !nothingToShow && (state.verifying || phase.kind === 'loading') && !!state.loadError && !state.syncing;
  const showInitialSkeleton = nothingToShow && !state.loadError;
  const showLoadError = nothingToShow && !!state.loadError;

  // 浮在底部的小胶囊：读者不在章末时告诉他那边的进展
  const pill =
    !nearEnd && (phase.kind === 'writing' || phase.kind === 'review' || phase.kind === 'advancing')
      ? phase.kind === 'writing'
        ? { live: true, text: draftChars > 0 ? `正在写 · ${formatCharCount(draftChars)}` : '正在写' }
        : phase.kind === 'review'
          ? { live: false, text: '这一章写完了' }
          : { live: true, text: '正在准备行动卡' }
      : null;

  return (
    <PaletteProvider value={palette}>
      <View style={[styles.root, { backgroundColor: palette.bg }]} testID="story-root">
        {focused && <StatusBar style={palette.dark ? 'light' : 'dark'} />}
        <NavBar
          title={novelName}
          subtitle={subtitle}
          serif
          onBack={nav.pop}
          bordered={scrolled}
          right={
            <>
              <IconButton icon="list" label="目录" onPress={() => setSheet('toc')} disabled={chapters.length === 0} testID="open-toc" />
              <IconButton icon="more" label="更多" onPress={() => setSheet('more')} testID="open-more" />
            </>
          }
        />

        {showInitialSkeleton && <ReadingSkeleton marginH={settings.marginH} />}

        {showLoadError && (
          <StateView
            icon="linkOff"
            title={describeError(state.loadError).title}
            hint={describeError(state.loadError).hint}
            primary={{ label: '再试一次', onPress: () => void controller.sync(), loading: state.syncing }}
            secondary={describeError(state.loadError).suggestSettings ? { label: '连接设置', onPress: () => setSheet('connection') } : undefined}
            style={styles.state}
          />
        )}

        {!nothingToShow && (
          <FlatList
            key={listKey}
            ref={listRef}
            data={data}
            keyExtractor={(it) => it.key}
            renderItem={({ item }) =>
              item.kind === 'intent' ? (
                <IntentLine intent={item.intent} divider={chapterBlocks.length > 0} />
              ) : item.kind === 'tracker' && phase.kind === 'writing' ? (
                <Tracker stages={['prepare', 'write', 'check']} current={phase.stage} link={phase.link} startedAt={state.runStartedAt} draft={draft} revising={phase.revising} offline={state.unreachable} offlineReason={offlineReason} />
              ) : (
                <StoryBlock item={item} rs={rs} />
              )
            }
            style={restoring && styles.hidden}
            contentContainerStyle={[styles.content, rs.content, verifyFailed && styles.contentUnderFloat]}
            ListHeaderComponent={header}
            ListFooterComponent={footer}
            onScroll={onScroll}
            scrollEventThrottle={64}
            onViewableItemsChanged={onViewable}
            viewabilityConfig={viewability}
            maintainVisibleContentPosition={{ minIndexForVisible: 0 }}
            initialNumToRender={restore.current ? restore.current.index + 14 : 14}
            maxToRenderPerBatch={12}
            windowSize={9}
            onContentSizeChange={(_, h) => {
              if (restore.current && h >= restore.current.offset + 200) tryRestore();
            }}
            keyboardShouldPersistTaps="handled"
            keyboardDismissMode="on-drag"
            showsVerticalScrollIndicator={false}
            testID="story-list"
          />
        )}

        {pill && <FloatingPill live={pill.live} text={pill.text} onPress={scrollToEnd} />}
        {!nothingToShow && (state.verifying || phase.kind === 'loading') && (
          <VerifyFloat error={state.loadError} syncing={state.syncing} onRetry={() => void controller.sync()} />
        )}

        <TocSheet
          visible={sheet === 'toc'}
          chapters={chapters}
          currentNumber={topChapter ?? chapters[startIndex]?.number ?? null}
          draftLabel={draft && draftText ? (phase.kind === 'writing' ? '正在写的这一章' : '刚写完的这一章') : undefined}
          onClose={() => setSheet(null)}
          onSelect={(i) => {
            setSheet(null);
            restore.current = null;
            headerH.current = 0;
            setAnchor(i);
            setListKey((k) => k + 1);
          }}
          onSelectDraft={() => {
            setSheet(null);
            setTimeout(scrollToEnd, SHEET_SWAP_MS);
          }}
        />
        <MoreSheet
          visible={sheet === 'more'}
          running={running}
          onClose={() => setSheet(null)}
          onTypography={() => swapSheet('typography')}
          onConnection={() => swapSheet('connection')}
          onRefresh={() => {
            setSheet(null);
            void controller.sync();
          }}
          onAbandon={() => {
            setSheet(null);
            void controller.abandon();
          }}
        />
        <ComposeSheet
          mode={compose}
          initialText={compose === 'revise' && phase.kind === 'review' ? phase.approval.critic_result?.revision_instructions ?? '' : ''}
          onClose={() => setCompose(null)}
          onSubmit={onCompose}
        />
        <ReaderSettingsSheet visible={sheet === 'typography'} onClose={() => setSheet(null)} />
        <ConnectionSheet visible={sheet === 'connection'} onClose={() => setSheet(null)} />
      </View>
    </PaletteProvider>
  );
}

/**
 * 显示着手机上缓存的上次内容、还没和电脑核对完时，浮在屏幕底部的状态（读者停在哪儿都看得见，
 * 不用滑到章末才知道为什么卡片点不动）。
 * 核对中：一个小胶囊；核对不上：说清原因，可以手动再试（也会自己隔一会儿再试）。
 */
function VerifyFloat({ error, syncing, onRetry }: { error: unknown; syncing: boolean; onRetry: () => void }) {
  const p = usePalette();
  if (error && !syncing) {
    const copy = describeError(error);
    return (
      <View style={styles.verifyWrap} pointerEvents="box-none">
        <Notice
          tone="warn"
          title={`${copy.title}，先显示上次的内容`}
          hint={copy.hint}
          action={{ label: '再试一次', onPress: onRetry }}
          style={[styles.verifyNotice, { backgroundColor: p.surfaceRaised, borderColor: p.outline }]}
        />
      </View>
    );
  }
  return (
    <View style={styles.pillWrap} pointerEvents="none" testID="story-verifying">
      <View style={[styles.pill, { backgroundColor: p.heading }]}>
        <PulseDot color={p.bg} size={6} />
        <Text style={[styles.pillText, { color: p.bg }]}>正在和电脑核对最新进度</Text>
      </View>
    </View>
  );
}

function ReadingSkeleton({ marginH }: { marginH: number }) {
  return (
    <View style={[styles.skeleton, { paddingHorizontal: marginH }]} testID="story-skeleton">
      <Skeleton width={64} height={11} />
      <Skeleton width="62%" height={22} style={{ marginTop: 14, marginBottom: 30 }} />
      {[100, 96, 88, 100, 72, 100, 94, 60].map((w, i) => (
        <Skeleton key={i} width={`${w}%`} height={13} style={{ marginBottom: i % 3 === 2 ? 28 : 13 }} />
      ))}
    </View>
  );
}

/** 压在正文上的小胶囊：用反色（标题色做底、页面色做字），任何主题下都醒目。 */
function FloatingPill({ live, text, onPress }: { live: boolean; text: string; onPress: () => void }) {
  const p = usePalette();
  const v = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    Animated.timing(v, { toValue: 1, duration: motion.base, easing: Easing.out(Easing.cubic), useNativeDriver: NATIVE_DRIVER }).start();
  }, [v]);
  return (
    <Animated.View
      style={[styles.pillWrap, { opacity: v, transform: [{ translateY: v.interpolate({ inputRange: [0, 1], outputRange: [12, 0] }) }] }]}
      pointerEvents="box-none"
    >
      <Tap onPress={onPress} style={[styles.pill, { backgroundColor: p.heading }]} accessibilityLabel={`${text}，点一下滚到最后`} testID="float-pill">
        {live ? <PulseDot color={p.bg} size={6} /> : <Icon name="check" size={14} color={p.bg} strokeWidth={2.2} />}
        <Text style={[styles.pillText, { color: p.bg }]}>{text}</Text>
        <Icon name="arrowDown" size={14} color={p.bg} strokeWidth={2} />
      </Tap>
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  flex: { flex: 1 },
  hidden: { opacity: 0 },
  state: { flex: 1, justifyContent: 'center', paddingBottom: 120 },
  content: { paddingTop: 20, paddingBottom: insets.bottom + 56 },
  contentUnderFloat: { paddingBottom: insets.bottom + 190 },
  footer: { paddingBottom: 8 },
  verifyWrap: { position: 'absolute', left: 16, right: 16, bottom: insets.bottom + 10 },
  verifyNotice: {
    borderWidth: StyleSheet.hairlineWidth,
    shadowColor: '#000',
    shadowOpacity: 0.18,
    shadowRadius: 14,
    shadowOffset: { width: 0, height: 4 },
    elevation: 6,
  },
  skeleton: { paddingTop: 36 },

  openingHead: { marginTop: 12, marginBottom: 30 },
  openingNovel: { fontSize: 28, lineHeight: 38, fontWeight: '600' },
  openingSave: { fontSize: 13, marginTop: 6 },

  regen: { flexDirection: 'row', alignItems: 'center', gap: 5, height: 32, paddingHorizontal: 11, borderRadius: radius.pill, borderWidth: 1, marginTop: 2 },
  regenText: { fontSize: 12.5, fontWeight: '600' },
  altRow: { flexDirection: 'row', gap: 10, marginTop: 14 },
  altSolo: { marginTop: 6 },
  failedGap: { height: 18 },

  prev: { alignItems: 'center', justifyContent: 'center', minHeight: 44, marginBottom: 8 },
  prevText: { fontSize: 13 },

  pillWrap: { position: 'absolute', left: 0, right: 0, bottom: insets.bottom + 14, alignItems: 'center' },
  pill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    height: 38,
    paddingHorizontal: 15,
    borderRadius: 19,
    shadowColor: '#000',
    shadowOpacity: 0.22,
    shadowRadius: 12,
    shadowOffset: { width: 0, height: 5 },
    elevation: 6,
  },
  pillText: { fontSize: 13, fontWeight: '600' },
});
