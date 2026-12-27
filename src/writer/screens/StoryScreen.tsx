/**
 * 故事页：读一个存档的章节，在章末挑下一步，看着新的一章写出来。
 *
 * 版面跟着阅读页走：同一套主题、字体、字号、行距、页边距（读者在「排版」里调的），
 * 上下连续滑动。新的一章直接接在上一章后面写出来——点完卡不用换页、不用等一个
 * 转圈的遮罩，字一边写一边就能读。
 */

import { forwardRef, useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState, type ReactNode } from 'react';
import { Animated, AppState, Easing, FlatList, Pressable, StyleSheet, Text, View, type LayoutChangeEvent, type NativeScrollEvent, type NativeSyntheticEvent, type StyleProp, type ViewStyle, type ViewToken } from 'react-native';
import { StatusBar } from 'expo-status-bar';

import { setKeepAwake } from '../../lib/keepAwake';
import { computeReaderStyles } from '../../lib/settings/styles';
import { chapterReadPercent, groupKeyOf, storyGroups, type StoryGroup } from '../../lib/writer/chapterProgress';
import { describeError } from '../../lib/writer/errors';
import { formatCharCount } from '../../lib/writer/format';
import { countChars } from '../../lib/writer/markdown';
import { intentFromCustom, intentFromDirectContinue, intentFromEditedOption, intentFromOpening, intentFromOption } from '../../lib/writer/options';
import type { StoryState } from '../../lib/writer/story';
import { StoryController } from '../../lib/writer/storyController';
import type { ActionOption, ActionPreset, DataContext, SceneContinuity, SceneType } from '../../lib/writer/types';
import { ReaderSettingsSheet } from '../../settings/ReaderSettingsSheet';
import { useSettings } from '../../settings/SettingsContext';
import { useTextGrid } from '../../settings/useTextGrid';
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

/** 包在每个列表项外面量位置的那层 View（FlatList 的 CellRendererComponent）。 */
interface CellWrapProps {
  item: StoryItem;
  style?: StyleProp<ViewStyle>;
  children?: ReactNode;
  onLayout?: (e: LayoutChangeEvent) => void;
  // FlatList 系（VirtualizedList）默认的单元格 View 会收到它；View 的类型里没写，运行时照传
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  onFocusCapture?: (e: any) => void;
}

type SheetName = 'more' | 'toc' | 'typography' | 'connection' | null;

/** 一个浮层关掉到下一个打开之间留的时间：等关闭动画走完，避免两个原生 Modal 叠在一起。 */
const SHEET_SWAP_MS = 300;
const NEAR_END_PX = 260;
const SPOT_SAVE_MS = 600;
/** 回到最新一章末尾时，「接下来」上面留多少正文（露出最后几行，知道是接在哪儿）。 */
const END_LEAD_PX = 150;
/** 排版事件停下来这么久才落下去（内容尺寸、收尾面板高度会连着来几次）。 */
const LAND_SETTLE_MS = 120;
/** 读者点了「写」之后多久内状态变成「在写」才算是他点的（按计划写这类要先等一个请求）。 */
const FOLLOW_WINDOW_MS = 8_000;
/** 正文往下长时，读者离底部不到这么远就算「停在最底下」，跟着往下走。 */
const FOLLOW_EDGE_PX = 100;
/** 写正文时不让屏幕自动锁（setKeepAwake 的标记）。 */
const KEEP_AWAKE_TAG = 'writer-story-live';
/** 底栏的高度（含底部安全区）：浮在底部的胶囊要让开它。 */
const BAR_H = 8 + 44 + insets.bottom - 4;

const EMPTY_ITEMS: StoryItem[] = [];

/** 段落里的字数（和 countChars 同一套：只数汉字、英文字母和数字）。 */
function paraChars(it: StoryItem): number {
  if (it.kind !== 'para') return 0;
  let n = 0;
  for (const s of it.spans) n += countChars(s.text);
  return n;
}

/**
 * 下一章还没排出来量不到「下一章章名在哪」时（读前文的长章、或者写着下一章时回看上一章），
 * 用本章已经量到位置的段落算出平均「每字多高」，再乘全章字数，估这一章正文有多高。
 * 只是过渡：量到下一章章名或本章最后一个段落之后，computeProgress 会用精确位置取代它。
 */
function estimateBodyHeight(items: StoryItem[], geom: Map<string, { y: number; h: number }>): number | null {
  let headH = 0;
  let measuredH = 0;
  let measuredChars = 0;
  let totalChars = 0;
  let rules = 0;
  let ruleMeasured = 0;
  let ruleSumH = 0;
  for (const it of items) {
    const box = geom.get(it.key);
    if (it.kind === 'head') {
      if (box) headH = box.h;
    } else if (it.kind === 'para') {
      const w = paraChars(it);
      totalChars += w;
      if (box && w > 0) {
        measuredH += box.h;
        measuredChars += w;
      }
    } else if (it.kind === 'rule') {
      rules += 1;
      if (box) {
        ruleSumH += box.h;
        ruleMeasured += 1;
      }
    }
  }
  if (!(measuredChars > 0) || !(totalChars > 0)) return null;
  const density = measuredH / measuredChars;
  const avgRuleH = ruleMeasured > 0 ? ruleSumH / ruleMeasured : 0;
  return headH + totalChars * density + rules * avgRuleH;
}

export function StoryScreen({ ctx, novelName, sessionName }: StoryScreenProps) {
  const { settings } = useSettings();
  const textGrid = useTextGrid();
  const rs = useMemo(() => computeReaderStyles(settings, textGrid), [settings, textGrid]);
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

  const lastIndex = Math.max(chapters.length - 1, 0);
  const startIndex = Math.min(anchor ?? lastIndex, lastIndex);
  const latestNumber = chapters.reduce((m, c) => Math.max(m, c.number), 0);

  // ── 列表内容 ────────────────────────────────────────────────────────────
  // 原则：读者眼前这一段的上方，不许有东西自己变高、变矮、消失（不靠 maintainVisibleContentPosition
  // 去补，见 2026-12-25 报告第 2 节）。所以：进度卡放在正文下面（收尾面板里）；草稿从一开始就用存好
  // 之后的章号做 key；「这一章的走向」写完出卡后也留在那一章前面，不突然抽走。
  const chapterBlocks = useMemo(
    () => chapters.slice(startIndex).flatMap((c, i) => chapterItems(c, i === 0)),
    [chapters, startIndex],
  );
  const draftText = draft?.text ?? '';
  const showIntent = !!intent && (phase.kind === 'writing' || phase.kind === 'review' || phase.kind === 'advancing' || phase.kind === 'failed');
  // 正在写的这一章是第几章：后台还没告诉我们时按「最后一章 + 1」算（key 要和存好之后一样）
  const draftNumber = draft?.number ?? latestNumber + 1;
  const draftBlocks = useMemo(
    () => (draft && draftText ? draftItems({ ...draft, number: draftNumber }, chapterBlocks.length === 0 && !showIntent, showIntent) : []),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [draftText, draftNumber, draft?.title, chapterBlocks.length === 0, showIntent],
  );
  // 这次进来时写的那一章的「走向」：写完出卡后留在那一章的章名前面
  const lingering = useRef<{ intent: NonNullable<typeof intent>; number: number } | null>(null);
  if (showIntent && intent) lingering.current = { intent, number: draftNumber };
  else if (phase.kind === 'writing' || phase.kind === 'opening') lingering.current = null;
  const data = useMemo<StoryItem[]>(() => {
    const out: StoryItem[] = [...chapterBlocks];
    // 「走向」放在那一章的章名前面；章名照草稿时的样子排（紧跟在走向后面，不画分隔线），版面不变
    const putBefore = (number: number, it: NonNullable<typeof intent>): boolean => {
      const at = out.findIndex((x) => x.key === `c${number}-head`);
      if (at < 0) return false;
      const head = out[at];
      if (head.kind === 'head') out[at] = { ...head, afterIntent: true };
      out.splice(at, 0, { key: 'intent', kind: 'intent', intent: it });
      return true;
    };
    if (showIntent && intent) {
      // 草稿已经存成章节（出卡前后有一小段时间两边都有）：放在那一章前面
      if (!putBefore(draftNumber, intent)) out.push({ key: 'intent', kind: 'intent', intent });
    } else if (lingering.current) {
      putBefore(lingering.current.number, lingering.current.intent);
    }
    const have = new Set(out.map((o) => o.key));
    for (const it of draftBlocks) if (!have.has(it.key)) out.push(it);
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chapterBlocks, draftBlocks, showIntent, intent, draftNumber]);

  // 按章分组：顶栏的「本章字数 / 已读进度」都按屏幕顶上的这一章算
  const groups = useMemo(() => storyGroups(data), [data]);
  const groupItems = useMemo(() => {
    const map = new Map<string, StoryItem[]>();
    for (const it of data) {
      const k = groupKeyOf(it.key);
      if (!k) continue;
      const arr = map.get(k);
      if (arr) arr.push(it);
      else map.set(k, [it]);
    }
    return map;
  }, [data]);

  // ── 滚动 ────────────────────────────────────────────────────────────────
  const listRef = useRef<FlatList<StoryItem>>(null);
  const headerH = useRef(0);
  const yRef = useRef(0);
  const topIndexRef = useRef(0);
  const saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [nearEnd, setNearEnd] = useState(true);
  // 边写边长时跟不跟：读者是不是停在最底下、手指是不是还在屏幕上（拖动 / 惯性滑动中）
  const viewH = useRef(0);
  const atBottom = useRef(false);
  const touching = useRef(false);
  const gliding = useRef(false);
  const [scrolled, setScrolled] = useState(false);
  const [topChapter, setTopChapter] = useState<number | null>(null);
  const [topGroup, setTopGroup] = useState<string | null>(null);
  const activeGroup = useMemo<StoryGroup | null>(() => groups.find((g) => g.key === topGroup) ?? groups[0] ?? null, [groups, topGroup]);
  const activeItems = activeGroup ? groupItems.get(activeGroup.key) ?? EMPTY_ITEMS : EMPTY_ITEMS;

  // ── 本章阅读进度：量正文范围，按滚动位置算百分比 ────────────────────────
  // 单元格在列表内容坐标里的 y / 高度（和 FlatList 自己排列表用的是同一套坐标）。
  const geomRef = useRef<Map<string, { y: number; h: number }>>(new Map());
  const viewHRef = useRef(0);
  const padTopRef = useRef(0);
  const contentH = useRef(0);
  const footerH = useRef(0);
  const padBottom = useRef(0);
  const metaRef = useRef<StoryMetaHandle>(null);
  const progressLiveRef = useRef<{ groups: StoryGroup[]; active: StoryGroup | null; items: StoryItem[] }>({ groups: [], active: null, items: [] });
  progressLiveRef.current = { groups, active: activeGroup, items: activeItems };

  const computeProgress = useCallback((): number | null => {
    const { groups: gs, active, items } = progressLiveRef.current;
    if (!active) return null;
    const gi = gs.findIndex((g) => g.key === active.key);
    if (gi < 0) return null;
    const geom = geomRef.current;
    const startBox = geom.get(active.startKey);
    // 第一组上面只有「上一章」入口（headerH）和列表上留白；量到了就以量到的为准
    const bodyStart = startBox ? startBox.y : gi === 0 ? headerH.current + padTopRef.current : null;
    if (bodyStart === null) return null;
    let bodyEnd: number | null = null;
    if (gi === gs.length - 1) {
      // 列表最后一章：章末收尾面板（行动卡 / 进度卡 / 待审面板）不算正文
      if (contentH.current > 0) bodyEnd = contentH.current - padBottom.current - footerH.current;
    } else {
      const nextBox = geom.get(gs[gi + 1].startKey);
      if (nextBox) bodyEnd = nextBox.y;
      else {
        // 下一章还没排出来（长章读前文、或在写下一章时回看上一章）：先看本章最后一个正文块量到了没有，
        // 还没量到就拿本章已经排出来的段落算平均「每字多高」，估出正文终点；量到之后自动换成精确值
        const last = items[items.length - 1];
        const lastBox = last ? geom.get(last.key) : undefined;
        if (lastBox) bodyEnd = lastBox.y + lastBox.h;
        else {
          const estH = estimateBodyHeight(items, geom);
          if (estH !== null) bodyEnd = bodyStart + estH;
        }
      }
    }
    if (bodyEnd === null) return null;
    return chapterReadPercent({ scrollY: yRef.current, viewportH: viewHRef.current, bodyStart, bodyEnd });
  }, []);

  /** 重算一次并交给顶栏的小组件（只重画那一行，不连带 FlatList 一起重画）。 */
  const refreshProgress = useCallback(() => {
    metaRef.current?.setPercent(computeProgress() ?? 0);
  }, [computeProgress]);

  // 每个列表项外套一层 View 量它在内容里的位置；同时照常调用 FlatList 给的 onLayout，不影响它自己的排版。
  const recordCell = useCallback(
    (item: StoryItem, e: LayoutChangeEvent) => {
      const { y, height } = e.nativeEvent.layout;
      geomRef.current.set(item.key, { y, h: height });
      refreshProgress();
    },
    [refreshProgress],
  );
  const StoryCell = useMemo(() => {
    return function Cell({ item, style, children, onLayout, onFocusCapture }: CellWrapProps) {
      return (
        <View
          {...(onFocusCapture ? ({ onFocusCapture } as object) : null)}
          style={style}
          onLayout={(e) => {
            recordCell(item, e);
            onLayout?.(e);
          }}
          testID={`story-cell-${item.key}`}
        >
          {children}
        </View>
      );
    };
  }, [recordCell]);

  // 当前章的分组变了（从屏幕顶上滑到下一章）就重算一次
  useEffect(() => {
    refreshProgress();
  }, [activeGroup, refreshProgress]);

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
      if (layoutMeasurement.height > 0) viewHRef.current = layoutMeasurement.height;
      viewH.current = layoutMeasurement.height;
      const gap = contentSize.height - (contentOffset.y + layoutMeasurement.height);
      atBottom.current = gap < FOLLOW_EDGE_PX;
      const near = gap < NEAR_END_PX;
      setNearEnd((prev) => (prev === near ? prev : near));
      const sc = contentOffset.y > 4;
      setScrolled((prev) => (prev === sc ? prev : sc));
      refreshProgress();
      if (saveTimer.current) clearTimeout(saveTimer.current);
      saveTimer.current = setTimeout(saveSpot, SPOT_SAVE_MS);
    },
    [saveSpot, refreshProgress],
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
    // 顶上是「走向」这类不属于某一章的项：保持上一次的章号，不让底栏、胶囊闪一下
    if (m) setTopChapter(Number(m[1]));
    const g = groupKeyOf(key);
    if (g) setTopGroup((prev) => (prev === g ? prev : g));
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

  // ── 切章：从某一章的开头排起 / 回到最新一章末尾 ─────────────────────────
  // 和阅读页的 jumpToChapter 一个思路：重排一个从目标章开始的列表，而不是在原列表里滚过去
  // （没排出来的段落高度是估的，滚过去会落偏）。回到末尾时把最新一章整章一次排出来，量好再落下，
  // 期间把列表藏住，读者看不到中间的跳动。
  const endJump = useRef(false);
  const landTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const landNow = useCallback(() => {
    if (landTimer.current) clearTimeout(landTimer.current);
    landTimer.current = null;
    if (!endJump.current) return;
    if (contentH.current === 0) return; // 内容高度还没报上来：等下一次事件或兜底，别落到章首
    endJump.current = false;
    // 落在「接下来」上面一点：露出这一章最后几行，下面就是行动卡（写的时候是进度卡）
    const target = Math.max(0, contentH.current - padBottom.current - footerH.current - END_LEAD_PX);
    listRef.current?.scrollToOffset({ offset: target, animated: false });
    setTimeout(() => setRestoring(false), 60);
  }, []);
  const landSoon = useCallback(() => {
    if (!endJump.current) return;
    if (landTimer.current) clearTimeout(landTimer.current);
    landTimer.current = setTimeout(landNow, LAND_SETTLE_MS);
  }, [landNow]);
  useEffect(() => {
    if (!restoring) return;
    // 兜底：内容尺寸事件没来也不能一直藏着
    const t = setTimeout(() => {
      if (endJump.current) {
        if (contentH.current > 0) landNow();
        endJump.current = false;
      } else tryRestore();
      setRestoring(false); // 不管上面做没做成，都不能一直藏着
    }, 700);
    return () => clearTimeout(t);
  }, [restoring, tryRestore, landNow]);
  useEffect(
    () => () => {
      if (landTimer.current) clearTimeout(landTimer.current);
    },
    [],
  );

  const [bar, setBar] = useState(false);
  const jumpTo = useCallback((index: number, where: 'top' | 'end') => {
    restore.current = null;
    headerH.current = 0;
    contentH.current = 0;
    footerH.current = 0;
    geomRef.current.clear(); // 列表要重排了，旧的位置作废；新的一章从 0% 重新算
    endJump.current = where === 'end';
    if (landTimer.current) clearTimeout(landTimer.current);
    landTimer.current = null;
    setRestoring(where === 'end'); // 跳到章首不用藏；上一次「到章末」还没落下也一并作废
    setTopChapter(null);
    setTopGroup(null);
    setAnchor(index);
    setListKey((k) => k + 1);
  }, []);
  const goLatestEnd = useCallback(() => jumpTo(lastIndex, 'end'), [jumpTo, lastIndex]);

  const scrollToEnd = useCallback(() => listRef.current?.scrollToEnd({ animated: true }), []);

  // 自动滚动只有一种：读者刚点了「写」（行动卡、开篇、自己写一句、顺着写、重写、再试一次），
  // 把「这一章的走向 + 进度」滚到眼前。对账、回前台、电脑那边自己开始写，一律不滚（追加 2）。
  // 记的是「读者什么时候点的」：没真的开写（核对中、状态不对被拦下）也不会一直挂着，几秒后作废
  const follow = useRef(0);
  const userStarts = useCallback((run: () => void) => {
    follow.current = Date.now() + FOLLOW_WINDOW_MS;
    run();
  }, []);
  const prevKind = useRef(phase.kind);
  useEffect(() => {
    const was = prevKind.current;
    prevKind.current = phase.kind;
    if (was === phase.kind) return;
    const want = follow.current > Date.now();
    follow.current = 0;
    if (phase.kind === 'writing' && want) {
      if (startIndex === lastIndex) setTimeout(scrollToEnd, 80);
      else goLatestEnd();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [phase.kind, scrollToEnd]);

  // 写正文的时候不让屏幕自动锁：一锁屏 iOS 就掐实时流，正文就不往下长了。写完、离开这一页、
  // 连着几次都问不到电脑（那时亮着也看不到新字）就恢复
  const keepAwake = focused && phase.kind === 'writing' && !state.unreachable;
  useEffect(() => {
    if (!keepAwake) return;
    setKeepAwake(KEEP_AWAKE_TAG, true);
    return () => setKeepAwake(KEEP_AWAKE_TAG, false);
  }, [keepAwake]);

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
  // 到了开篇面板才取（不是每个存档都要）；先用缓存里上次取到的，所以通常不用等
  const [presets, setPresets] = useState<ActionPreset[] | null>(null);
  const wantPresets = phase.kind === 'opening';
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
  const startFromCard = (opt: ActionOption, continuity: SceneContinuity | undefined, edited?: boolean) =>
    userStarts(() => controller.start(edited ? intentFromEditedOption(opt, continuity) : intentFromOption(opt, continuity)));
  const startOpening = (text: string, sceneType: SceneType | undefined) => userStarts(() => controller.start(intentFromOpening(text, sceneType, 'continue')));

  const lastScene = useMemo(() => {
    const opts = phase.kind === 'choose' ? phase.options : [];
    const pov = opts.find((o) => o.pov_character && o.type !== 'perspective_switch')?.pov_character;
    return { sceneType: undefined as SceneType | undefined, pov };
  }, [phase]);

  const onCompose = (mode: ComposeMode, r: ComposeResult) => {
    setCompose(null);
    if (mode === 'custom') userStarts(() => controller.start(intentFromCustom(r.text, r.sceneType, r.continuity === 'complete' ? 'complete' : 'continue')));
    else if (mode === 'continue') {
      userStarts(() => controller.start(intentFromDirectContinue(lastScene, r.continuity === 'transition' ? undefined : r.continuity, r.text)));
    } else if (mode === 'revise') userStarts(() => controller.revise(r.text));
    else void controller.regenerate(r.text);
  };

  const running = phase.kind === 'writing' || phase.kind === 'advancing';
  const offlineReason = state.linkError ? describeError(state.linkError).title : undefined;
  const draftChars = useMemo(() => countChars(draftText), [draftText]);

  // ── 顶栏：本章字数 / 本章阅读进度 ───────────────────────────────────────
  // 字数用列表里章名行上同一个数（章节 / 正在写的草稿；流式变长时跟着变）
  const activeChars = useMemo(() => {
    if (!activeGroup) return null;
    const head = data.find((it) => it.key === activeGroup.startKey && it.kind === 'head');
    if (head && head.kind === 'head') return head.chars;
    if (activeGroup.number !== null) {
      const saved = chapters.find((c) => c.number === activeGroup.number);
      if (saved) return countChars(saved.body);
      if (draft && draftNumber === activeGroup.number) return countChars(draft.text);
      return 0;
    }
    return draft ? countChars(draftText) : 0;
  }, [activeGroup, data, chapters, draft, draftNumber, draftText]);
  // 滚动中由 onScroll / onLayout 直接改顶栏那一行的状态（不重画整页）；这里给的是本次渲染时的值
  const metaPercent = computeProgress() ?? 0;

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
    <View
      style={styles.footer}
      testID="story-footer"
      onLayout={(e) => {
        footerH.current = e.nativeEvent.layout.height;
        refreshProgress();
        landSoon();
      }}
    >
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

      {/* 进度卡在正文下面：它每秒刷新、会变高变矮，放在读者正在读的正文上方会把正文顶来顶去 */}
      {phase.kind === 'writing' && (
        <Tracker
          stages={['prepare', 'write', 'check']}
          current={phase.stage}
          link={phase.link}
          startedAt={state.runStartedAt}
          draft={draft}
          revising={phase.revising}
          offline={state.unreachable}
          offlineReason={offlineReason}
          liveText={state.liveTextSupported}
          testID="story-tracker"
        />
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
          <FailedPanel reason={phase.reason} canRetry={phase.canRetry} busy={state.busy} onRetry={() => userStarts(() => controller.retry())} onBack={() => void controller.abandon()} />
        </FadeIn>
      )}

      {phase.kind === 'plan' && (
        <FadeIn id="plan">
          <EndMark />
          <PanelTitle
            title={phase.approval.plan.chapter_title ? `计划：${phase.approval.plan.chapter_title}` : '这一章的写作计划'}
            hint={String(phase.approval.plan.core_event || phase.approval.plan.focus_action || '这本书开了「先看计划再写」。要细改计划，请到电脑上的网页端。')}
          />
          <Button label="按这个计划写" icon="pen" onPress={() => userStarts(() => controller.approvePlan())} disabled={state.busy} testID="plan-approve" />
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

  // 列表顶上：跳到上一章的开头（不在上面拼一章——那样要靠 maintainVisibleContentPosition 稳住位置）
  const header =
    startIndex > 0 ? (
      <View
        onLayout={(e) => {
          headerH.current = e.nativeEvent.layout.height;
          refreshProgress();
        }}
      >
        <Tap onPress={() => jumpTo(startIndex - 1, 'top')} style={styles.prev} scale={1} testID="prev-chapter">
          <Icon name="arrowUp" size={13} color={palette.muted} />
          <Text style={[styles.prevText, { color: palette.muted }]}>上一章：第 {chapters[startIndex - 1].number} 章</Text>
        </Tap>
      </View>
    ) : null;

  // 有缓存的章节时直接显示章节；什么都没有才用骨架屏 / 整页报错
  const nothingToShow = phase.kind === 'loading' && chapters.length === 0;
  // 核对失败的提示浮在底部：给列表末尾多留出它的高度，最后几行不被挡住
  const verifyFailed = !nothingToShow && (state.verifying || phase.kind === 'loading') && !!state.loadError && !state.syncing;
  const showInitialSkeleton = nothingToShow && !state.loadError;
  const showLoadError = nothingToShow && !!state.loadError;

  // 现在读到第几章（屏幕顶上那一章；还没进章节列表的草稿算最新一章）
  const currentNumber = topChapter ?? chapters[startIndex]?.number ?? null;
  const currentIdx = currentNumber === null ? -1 : chapters.findIndex((c) => c.number === currentNumber);
  // 屏幕顶上是还没进章节列表的那一章（正在写 / 待点头）：算在最后一章之后
  const onDraft = currentIdx < 0 && currentNumber !== null && currentNumber > latestNumber && chapters.length > 0;
  const curIdx = currentIdx >= 0 ? currentIdx : lastIndex;
  // 在看前文：给一个「回到最新」，一点就回到最新一章末尾（行动卡 / 进度卡）
  const browsingEarlier = chapters.length > 1 && currentIdx >= 0 && currentIdx < lastIndex;

  // 浮在底部的小胶囊：读者不在章末时告诉他那边的进展；在看前文时带他回最新一章末尾
  const pill =
    !nearEnd && (phase.kind === 'writing' || phase.kind === 'review' || phase.kind === 'advancing')
      ? phase.kind === 'writing'
        ? { live: true, text: draftChars > 0 ? `正在写 · ${formatCharCount(draftChars)}` : '正在写', id: 'float-pill' }
        : phase.kind === 'review'
          ? { live: false, text: '这一章写完了', id: 'float-pill' }
          : { live: true, text: '正在准备行动卡', id: 'float-pill' }
      : browsingEarlier
        ? { live: null, text: `回到最新 · 第 ${chapters[lastIndex].number} 章`, id: 'back-to-latest' }
        : null;
  const onPill = () => (startIndex === lastIndex && pill?.id === 'float-pill' ? scrollToEnd() : goLatestEnd());

  const contentStyle = [styles.content, rs.content, verifyFailed && styles.contentUnderFloat];
  const flatContent = StyleSheet.flatten(contentStyle) as { paddingTop?: number; paddingBottom?: number };
  padTopRef.current = Number(flatContent.paddingTop ?? 0);
  padBottom.current = Number(flatContent.paddingBottom ?? 0);
  const toggleBar = useCallback(() => setBar((b) => !b), []);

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
          meta={activeGroup ? <StoryMeta key={`${listKey}:${activeGroup.key}`} ref={metaRef} chars={activeChars ?? 0} percent={metaPercent} /> : undefined}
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
            CellRendererComponent={StoryCell}
            renderItem={({ item }) =>
              item.kind === 'intent' ? (
                <IntentLine intent={item.intent} divider={chapterBlocks.length > 0} />
              ) : (
                // 点正文出 / 收底栏（和阅读页一样）；滑动时系统会取消这次点按，不影响滚动
                <Pressable onPress={toggleBar} testID={`story-block-${item.key}`} accessible={false}>
                  <StoryBlock item={item} rs={rs} />
                </Pressable>
              )
            }
            style={restoring && styles.hidden}
            contentContainerStyle={contentStyle}
            ListHeaderComponent={header}
            ListFooterComponent={footer}
            onLayout={(e) => {
              if (e.nativeEvent.layout.height > 0) viewHRef.current = e.nativeEvent.layout.height;
              refreshProgress();
            }}
            onScroll={onScroll}
            onScrollBeginDrag={() => {
              touching.current = true;
              // 读者自己动手了：排着的「回到上次位置」「落到末尾」都作废，底栏收起
              restore.current = null;
              endJump.current = false;
              setRestoring(false);
              setBar(false);
            }}
            onScrollEndDrag={() => {
              touching.current = false;
            }}
            onMomentumScrollBegin={() => {
              gliding.current = true;
            }}
            onMomentumScrollEnd={() => {
              gliding.current = false;
              touching.current = false; // 万一松手的事件没来（来电打断拖动等），别让跟随一直失效
            }}
            scrollEventThrottle={64}
            onViewableItemsChanged={onViewable}
            viewabilityConfig={viewability}
            // 不用 maintainVisibleContentPosition：iOS 上它在每次界面提交后按「第一个露出来的子视图」
            // 挪滚动位置，读者往下翻行动卡时会被拉回正文末尾（追加 2，报告第 2 节）
            initialNumToRender={restore.current ? restore.current.index + 14 : endJump.current ? Math.max(data.length, 14) : 14}
            maxToRenderPerBatch={12}
            windowSize={9}
            onContentSizeChange={(_, h) => {
              const grew = h > contentH.current;
              contentH.current = h;
              refreshProgress();
              // 正文往下长：读者停在最底下就跟着走（只在写的时候；往上翻了、手指在屏幕上都不跟）
              if (grew && phase.kind === 'writing' && atBottom.current && !touching.current && !gliding.current && !restore.current && !endJump.current && viewH.current > 0) {
                listRef.current?.scrollToOffset({ offset: Math.max(0, h - viewH.current), animated: false });
              }
              if (restore.current && h >= restore.current.offset + 200) tryRestore();
              landSoon();
            }}
            keyboardShouldPersistTaps="handled"
            keyboardDismissMode="on-drag"
            showsVerticalScrollIndicator={false}
            testID="story-list"
          />
        )}

        {pill && <FloatingPill key={pill.id} live={pill.live} text={pill.text} onPress={onPill} testID={pill.id} lifted={bar} />}
        {!nothingToShow && (state.verifying || phase.kind === 'loading') && (
          <VerifyFloat error={state.loadError} syncing={state.syncing} onRetry={() => void controller.sync()} />
        )}
        {bar && !nothingToShow && chapters.length > 0 && (
          <ChapterBar
            number={onDraft ? currentNumber! : chapters[curIdx]?.number ?? 0}
            total={onDraft ? chapters.length + 1 : chapters.length}
            canPrev={onDraft || curIdx > 0}
            atLatest={onDraft || curIdx >= lastIndex}
            onToc={() => {
              setBar(false);
              setSheet('toc');
            }}
            onPrev={() => jumpTo(onDraft ? lastIndex : curIdx - 1, 'top')}
            onNext={() => (curIdx >= lastIndex ? goLatestEnd() : jumpTo(curIdx + 1, 'top'))}
            onTypography={() => {
              setBar(false);
              setSheet('typography');
            }}
          />
        )}

        <TocSheet
          visible={sheet === 'toc'}
          chapters={chapters}
          currentNumber={currentNumber}
          draftLabel={draft && draftText ? (phase.kind === 'writing' ? '正在写的这一章' : '刚写完的这一章') : undefined}
          onClose={() => setSheet(null)}
          onSelect={(i) => {
            setSheet(null);
            jumpTo(i, 'top');
          }}
          onSelectDraft={() => {
            setSheet(null);
            setTimeout(goLatestEnd, SHEET_SWAP_MS);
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

export interface StoryMetaHandle {
  setPercent: (percent: number) => void;
}

/**
 * 章节页顶栏下面那一行：左边「本章 N 字」，右边「已读 N%」，底下一条细进度条。
 * 滚动时父组件通过 ref 只改这一行的状态，不连带正文列表一起重画（不引入滚动卡顿）。
 */
const StoryMeta = forwardRef<StoryMetaHandle, { chars: number; percent: number }>(function StoryMeta({ chars, percent }, ref) {
  const p = usePalette();
  const [pct, setPct] = useState(percent);
  const shown = Math.max(0, Math.min(100, Math.round(pct)));
  // 父组件重画时给的是按最新几何 / 滚动位置算出的值；滚动过程中父组件不重画，靠 ref 直接更新
  useEffect(() => {
    setPct(percent);
  }, [percent]);
  useImperativeHandle(
    ref,
    () => ({
      setPercent: (v: number) => setPct((prev) => (prev === v ? prev : v)),
    }),
    [],
  );
  return (
    <View style={styles.meta} testID="story-meta" accessibilityLabel={`本章 ${formatCharCount(chars)}，已读 ${shown}%`}>
      <View style={styles.metaRow}>
        <Text style={[styles.metaText, { color: p.muted }]} testID="story-meta-chars" numberOfLines={1}>
          本章 {formatCharCount(chars)}
        </Text>
        <Text style={[styles.metaText, { color: p.muted }]} testID="story-meta-percent" numberOfLines={1}>
          已读 {shown}%
        </Text>
      </View>
      <View style={[styles.metaTrack, { backgroundColor: p.hair }]} pointerEvents="none">
        <View style={[styles.metaFill, { backgroundColor: p.accent, width: `${shown}%` }]} />
      </View>
    </View>
  );
});

/**
 * 点正文出来的底栏（和阅读页的底栏同一套：目录 · 上一章 · 第几章 · 下一章 · 排版）。
 * 在最新一章时「下一章」换成「到章末」：一步回到行动卡 / 进度卡。
 */
function ChapterBar(props: {
  number: number;
  total: number;
  canPrev: boolean;
  atLatest: boolean;
  onToc: () => void;
  onPrev: () => void;
  onNext: () => void;
  onTypography: () => void;
}) {
  const p = usePalette();
  const { number, total, canPrev, atLatest } = props;
  return (
    <View style={[styles.bar, { backgroundColor: p.bg, borderTopColor: p.hair }]} testID="chapter-bar">
      <BarButton label="目录" onPress={props.onToc} testID="bar-toc" />
      <BarButton label="上一章" onPress={props.onPrev} disabled={!canPrev} testID="bar-prev" />
      <Text style={[styles.barPos, { color: p.muted }]} testID="bar-position">
        第 {number} / {total} 章
      </Text>
      <BarButton label={atLatest ? '到章末' : '下一章'} onPress={props.onNext} testID="bar-next" />
      <BarButton label="排版" onPress={props.onTypography} accent testID="bar-typography" />
    </View>
  );
}

function BarButton({ label, onPress, disabled, accent, testID }: { label: string; onPress: () => void; disabled?: boolean; accent?: boolean; testID: string }) {
  const p = usePalette();
  return (
    <Tap onPress={onPress} disabled={disabled} disabledOpacity={0.35} scale={1} style={styles.barButton} hitSlop={6} testID={testID}>
      <Text style={[styles.barButtonText, { color: accent ? p.accent : p.text }]}>{label}</Text>
    </Tap>
  );
}

/** 压在正文上的小胶囊：用反色（标题色做底、页面色做字），任何主题下都醒目。 */
/** live：true = 还在进行（跳动的点）；false = 好了（对勾）；null = 只是带路（不要前面的标记）。 */
function FloatingPill({ live, text, onPress, testID, lifted }: { live: boolean | null; text: string; onPress: () => void; testID: string; lifted?: boolean }) {
  const p = usePalette();
  const v = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    Animated.timing(v, { toValue: 1, duration: motion.base, easing: Easing.out(Easing.cubic), useNativeDriver: NATIVE_DRIVER }).start();
  }, [v]);
  return (
    <Animated.View
      style={[styles.pillWrap, lifted && { bottom: BAR_H + 12 }, { opacity: v, transform: [{ translateY: v.interpolate({ inputRange: [0, 1], outputRange: [12, 0] }) }] }]}
      pointerEvents="box-none"
    >
      <Tap onPress={onPress} style={[styles.pill, { backgroundColor: p.heading }]} accessibilityLabel={`${text}，点一下回到最新一章末尾`} testID={testID}>
        {live === true ? <PulseDot color={p.bg} size={6} /> : live === false ? <Icon name="check" size={14} color={p.bg} strokeWidth={2.2} /> : null}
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

  meta: { paddingTop: 0, paddingBottom: 6 },
  metaRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 16, minHeight: 16, gap: 12 },
  metaText: { fontSize: 12, lineHeight: 16, fontVariant: ['tabular-nums'] },
  metaTrack: { height: 2, borderRadius: 1, marginHorizontal: 16, marginTop: 3, overflow: 'hidden' },
  metaFill: { height: 2, borderRadius: 1 },

  openingHead: { marginTop: 12, marginBottom: 30 },
  openingNovel: { fontSize: 28, lineHeight: 38, fontWeight: '600' },
  openingSave: { fontSize: 13, marginTop: 6 },

  regen: { flexDirection: 'row', alignItems: 'center', gap: 5, height: 32, paddingHorizontal: 11, borderRadius: radius.pill, borderWidth: 1, marginTop: 2 },
  regenText: { fontSize: 12.5, fontWeight: '600' },
  altRow: { flexDirection: 'row', gap: 10, marginTop: 14 },
  altSolo: { marginTop: 6 },
  failedGap: { height: 18 },

  prev: { flexDirection: 'row', gap: 6, alignItems: 'center', justifyContent: 'center', minHeight: 44, marginBottom: 8 },
  prevText: { fontSize: 13 },

  bar: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 14,
    paddingTop: 8,
    paddingBottom: insets.bottom - 4,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  barButton: { minHeight: 44, minWidth: 52, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 4 },
  barButtonText: { fontSize: 14.5, fontWeight: '500' },
  barPos: { fontSize: 13, fontVariant: ['tabular-nums'], textAlign: 'center', minWidth: 76 },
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
