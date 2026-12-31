/**
 * T4/T7: ReaderScreen — vertical continuous-scroll reader over a sliding
 * window of chapters, backed by byte-range reads so the whole book is never
 * loaded into memory.
 *
 * T7 chrome: top + bottom bars are immersive overlays toggled by tapping the
 * center of the page. The top bar shows the chapter title + system clock &
 * battery; the bottom toolbar (reader/toolbar/ReadingToolbar, shared with the
 * writer's chapter page) carries the thumb-reachable controls in two rows:
 * 上一章 · 进度 · 下一章 on top, 目录 / 书签 / AI / 图鉴 / 排版 below. A
 * table-of-contents sheet (with search) jumps to any chapter.
 *
 * Scrolling model: downward is seamless infinite scroll (onEndReached appends
 * the next chapter); upward uses a "加载上一章" header button with
 * maintainVisibleContentPosition to keep the scroll position stable.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  FlatList,
  Pressable,
  StyleSheet,
  Text,
  View,
  useWindowDimensions,
  type GestureResponderEvent,
  type ViewToken,
} from 'react-native';
import { StatusBar } from 'expo-status-bar';

import type { FileGateway } from '../lib/import/importBook';
import type { Bookmark, BookRecord, BookRepository, ChapterRecord } from '../lib/import/repository';
import { isReaderEdgeSwipeBack } from '../lib/gesture/edgeBack';
import { readChapterText } from '../lib/reader/readChapter';
import { splitBlocks } from '../lib/reader/blocks';
import { findBlockArrayIndex } from '../lib/reader/restore';
import { chapterProgressPercent, chapterProgressPercentPrecise } from '../lib/reader/progress';
import { makeSnippet } from '../lib/reader/snippet';
import { TypesetBlock } from '../reader/typeset/TypesetBlock';
import { BookAtlas } from '../reader/atlas/BookAtlas';
import { usePaceTracker } from '../reader/atlas/usePaceTracker';
import { defaultPaceGateway } from '../lib/atlas/paceStore';
import { searchBook } from '../lib/reader/searchBook';
import { useReaderStatus } from '../lib/reader/useReaderStatus';
import { computeReaderStyles } from '../lib/settings/styles';
import { useSettings } from '../settings/SettingsContext';
import { useTextGrid } from '../settings/useTextGrid';
import { useAiConfig } from '../settings/AiConfigContext';
import { ReaderSettingsSheet } from '../settings/ReaderSettingsSheet';
import { AiSettingsModal } from '../settings/AiSettingsModal';
import { TocSheet } from '../reader/TocSheet';
import { ProgressJumpSheet } from '../reader/ProgressJumpSheet';
import { ReadingToolbar, TOOLBAR_LIFT } from '../reader/toolbar/ReadingToolbar';
import { paletteFromTheme } from '../writer/theme';
import { BookmarksSheet } from '../reader/BookmarksSheet';
import { AiPanel, type AiSuggestion } from '../reader/AiPanel';
import { useAiChat, type AiChatRunParams, type AiChatRunResult } from '../reader/useAiChat';
import { useCodexSession } from '../reader/useCodexSession';
import { stopAllCodexJobs } from '../reader/codexJobs';
import { useReadingSession } from '../reader/useReadingSession';
import { useAutoSummarize } from '../reader/useAutoSummarize';
import {
  backfillAllSummaries,
  buildReadContext,
  buildAskContext,
  askBookMessages,
  storySoFarMessages,
} from '../lib/ai/companion';
import type { ChatStore } from '../lib/ai/chatThread';
import { defaultChatStore } from '../lib/ai/expoChatStore';
import { getStreamingFetch } from '../lib/ai/streamFetch';
import { charactersInText } from '../lib/ai/codexPresence';
import { rankCharacters } from '../lib/ai/codexRank';
import { isRecapDue, buildResumeRecap, generateRecentRecap } from '../lib/ai/recap';
import { ResumeRecapCard } from '../reader/ResumeRecapCard';
import { chatComplete, chatStream, type ChatMessage, type ChatResult } from '../lib/ai/client';
import type { SummarizeFn, SummaryFallback } from '../lib/ai/summarize';
import { fallbackPlan } from '../lib/ai/blockedFallback';
import { codexFallbackForCutoff } from '../lib/ai/ensureCodex';
import { CodexModal } from '../reader/CodexModal';
import { RoleplayModal } from '../reader/roleplay/RoleplayModal';
import type { RoleplayStore } from '../lib/roleplay/store';
import { defaultRoleplayStore } from '../lib/roleplay/expoRoleplayStore';
import { createFurthestTracker } from '../lib/roleplay/furthest';
import type { PolishChatFn } from '../lib/ai/codexPolish';
import { codexForCutoff } from '../lib/ai/codex';

interface ReaderScreenProps {
  repo: BookRepository;
  fs: FileGateway;
  bookId: string;
  onBack: () => void;
  /** 问书对话的存储；不传就用按书落盘的默认实现（测试里注入内存版）。 */
  chatStore?: ChatStore;
  /** 入戏存档的存储；不传就用按书落盘的默认实现（测试里注入内存版）。 */
  roleplayStore?: RoleplayStore;
}

/** 点了回答里的出处、跳去看原文之前读到的位置。 */
interface ReturnPoint {
  chapterIndex: number;
  blockIndex: number;
  title: string;
}

/** 「本章出场」多看一屏：读者眼前正在看的这几段也算。 */
const PRESENT_LOOKAHEAD_BLOCKS = 10;
/** 章小结的输出上限（自动小结、图鉴补小结、续读回顾共用）。1200 时 332 条里还有 1 条打满，放到 1600。 */
const SUMMARY_MAX_TOKENS = 1600;
/**
 * 图鉴抽取的输出上限。8000 时离线验证最长一次写到 6617（83%），余量太小；DeepSeek 官方文档两个模型的
 * `max_tokens` 都可填到 384K，放到 16000。
 */
const CODEX_EXTRACT_MAX_TOKENS = 16000;
/**
 * 图鉴润色的输出上限。900 时人合对了、每人碎片变多，一批 6 人写不完：无职 25 批里 3 批被截断、
 * 整批丢掉，18 个人物没有简介（2026-12-30 离线验证）。
 */
const CODEX_POLISH_MAX_TOKENS = 2000;

interface FlatBlockItem {
  key: string;
  chapterIndex: number;
  blockIndex: number;
  text: string;
  isTitle: boolean;
}

const WINDOW_RADIUS = 1;
const PROGRESS_SAVE_DEBOUNCE_MS = 800;

async function loadChapterBlocks(
  fs: FileGateway,
  normalizedPath: string,
  chapter: ChapterRecord,
  cache: Map<number, string>,
): Promise<FlatBlockItem[]> {
  let text = cache.get(chapter.index);
  if (text === undefined) {
    text = await readChapterText(fs, normalizedPath, chapter);
    cache.set(chapter.index, text);
  }
  return splitBlocks(text).map((blockText, i) => ({
    key: `${chapter.index}-${i}`,
    chapterIndex: chapter.index,
    blockIndex: i,
    text: blockText,
    isTitle: i === 0,
  }));
}

export function ReaderScreen({ repo, fs, bookId, onBack, chatStore, roleplayStore }: ReaderScreenProps) {
  const { settings } = useSettings();
  const textGrid = useTextGrid();
  const rs = useMemo(() => computeReaderStyles(settings, textGrid), [settings, textGrid]);
  const status = useReaderStatus();
  const { width: screenWidth } = useWindowDimensions();
  const { registerActivity } = useReadingSession({
    bookId,
    persist: (s) => {
      void repo.addSession(s);
    },
  });
  const { aiConfig, ready: aiConfigReady, update: updateAiConfig } = useAiConfig();

  const [showSettings, setShowSettings] = useState(false);
  const [showToc, setShowToc] = useState(false);
  const [showJump, setShowJump] = useState(false);
  const [showBookmarks, setShowBookmarks] = useState(false);
  const [showAi, setShowAi] = useState(false);
  const [showAiSettings, setShowAiSettings] = useState(false);
  const [showCodex, setShowCodex] = useState(false);
  // 入戏（和书里的人对话 / 写番外）。roleplayTarget：从人物卡进来时预选的对方。
  const [showRoleplay, setShowRoleplay] = useState(false);
  const [roleplayTarget, setRoleplayTarget] = useState<string | null>(null);
  // 图鉴/问书面板只要打开过一次，就把本地缓存的图鉴读进来（建议问题、本章出场都要用）。
  const [aiDataWanted, setAiDataWanted] = useState(false);
  const [returnPoint, setReturnPoint] = useState<ReturnPoint | null>(null);
  const returnPointRef = useRef<ReturnPoint | null>(null);
  returnPointRef.current = returnPoint;
  const [showRecap, setShowRecap] = useState(false);
  const [bookmarks, setBookmarks] = useState<Bookmark[]>([]);
  const [highlightTerm, setHighlightTerm] = useState<string | null>(null);
  // The slim top bar is always visible; tapping the page toggles the bottom
  // control bar. Start immersive (controls hidden), 起点-style.
  const [chromeVisible, setChromeVisible] = useState(false);

  const [book, setBook] = useState<BookRecord | null>(null);
  const [chapters, setChapters] = useState<ChapterRecord[] | null>(null);
  const [blocks, setBlocks] = useState<FlatBlockItem[]>([]);
  const [lo, setLo] = useState(0);
  const [hi, setHi] = useState(0);
  const [currentChapterIndex, setCurrentChapterIndex] = useState(0);
  // While true, the reading surface is masked (opacity 0) so the user never
  // sees the list settle from the top to a restored/jumped position.
  const [restoring, setRestoring] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [loadingAbove, setLoadingAbove] = useState(false);
  const [loadingBelow, setLoadingBelow] = useState(false);

  const chapterTextCache = useRef(new Map<number, string>());
  const saveTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const listRef = useRef<FlatList<FlatBlockItem>>(null);
  const currentBlockIndexRef = useRef(0);
  const pendingRestoreRef = useRef<{ chapterIndex: number; blockIndex: number } | null>(null);
  // While a mid-chapter restore/jump is settling, holds the anchor we're
  // scrolling toward so onViewableItemsChanged can reveal the surface the
  // moment the anchor reaches the top (rather than after a guessed delay).
  const restoreTargetRef = useRef<{ chapterIndex: number; blockIndex: number } | null>(null);
  const revealTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Mirrors `restoring` for use inside async callbacks, plus a mounted flag so a
  // late timer/rAF reveal never setState after unmount (avoids act() warnings
  // and no-op reveals when the surface was never masked).
  const restoringRef = useRef(false);
  const mountedRef = useRef(true);
  // 入戏要知道「读到过的最远的地方」（新开一档往前挑时间点的上限）：每次存进度顺带记一笔，只进不退。
  const furthestTracker = useMemo(() => createFurthestTracker(roleplayStore ?? defaultRoleplayStore(), bookId), [roleplayStore, bookId]);
  const furthestRef = useRef(furthestTracker);
  furthestRef.current = furthestTracker;
  // Guards the once-per-mount recap-due evaluation (runs once `ready` &&
  // `book` && `chapters` are all set, in a dedicated effect — see below).
  const recapEvaluatedRef = useRef(false);
  // Captured by the init effect for the recap-due evaluation: the chapter the
  // reader opened on and the saved progress timestamp. Refs (not state) so the
  // due-check effect reads the *initial* position rather than wherever the
  // user has scrolled to since mount.
  const initStartIndexRef = useRef(0);
  const lastReadAtRef = useRef<number | null>(null);

  const mask = useCallback(() => {
    restoringRef.current = true;
    setRestoring(true);
  }, []);
  const reveal = useCallback(() => {
    if (!mountedRef.current || !restoringRef.current) return;
    restoringRef.current = false;
    setRestoring(false);
  }, []);

  // ── Tap-vs-scroll detection for toggling the chrome ───────────────────
  // Passive touch handlers on a plain View wrapper: they observe touches
  // WITHOUT claiming the responder, so the FlatList scrolls normally. A tap
  // is a touch that ends near where it began, quickly, with no drag.
  const touchStartRef = useRef<{ x: number; y: number; t: number } | null>(null);
  const touchMovedRef = useRef(false);

  const onSurfaceTouchStart = useCallback((e: GestureResponderEvent) => {
    const touch = e.nativeEvent.touches[0];
    if (!touch) return;
    touchStartRef.current = { x: touch.pageX, y: touch.pageY, t: Date.now() };
    touchMovedRef.current = false;
  }, []);

  const onSurfaceTouchMove = useCallback((e: GestureResponderEvent) => {
    const start = touchStartRef.current;
    const touch = e.nativeEvent.touches[0];
    if (!start || !touch) return;
    if (Math.abs(touch.pageX - start.x) > 8 || Math.abs(touch.pageY - start.y) > 8) {
      touchMovedRef.current = true;
    }
  }, []);

  const onSurfaceTouchEnd = useCallback(
    (e: GestureResponderEvent) => {
      const start = touchStartRef.current;
      touchStartRef.current = null;
      if (!start) return;

      // Tap (no drag, quick) → toggle chrome.
      if (!touchMovedRef.current && Date.now() - start.t < 300) {
        setChromeVisible((v) => !v);
        return;
      }

      // 边缘横划 → 回书架：左边缘往右（iOS 习惯，左手拇指），右边缘往左（右手拇指）。
      // 左上角「‹」右手拇指够不着，右边缘这一划是给单手右手用的。阈值见 lib/gesture/edgeBack。
      const end = e.nativeEvent.changedTouches[0];
      if (end) {
        const dx = end.pageX - start.x;
        const dy = end.pageY - start.y;
        if (isReaderEdgeSwipeBack(start.x, dx, dy, screenWidth)) {
          onBack();
        }
      }
    },
    [onBack, screenWidth],
  );

  // Load a forward window STARTING at `index` (the target chapter sits at the
  // top of the list, so an open/jump lands exactly on that chapter — not the
  // previous one). Upward chapters load on demand via the "加载上一章" header.
  const loadWindow = useCallback(
    async (bk: BookRecord, chs: ChapterRecord[], index: number) => {
      const start = Math.min(Math.max(index, 0), chs.length - 1);
      const end = Math.min(chs.length - 1, start + WINDOW_RADIUS);
      const indices: number[] = [];
      for (let i = start; i <= end; i++) indices.push(i);
      const built: FlatBlockItem[] = [];
      for (const idx of indices) {
        built.push(
          ...(await loadChapterBlocks(fs, bk.normalizedPath, chs[idx], chapterTextCache.current)),
        );
      }
      return { indices, blocks: built };
    },
    [fs],
  );

  // ── Initial load: book record + chapters + saved progress ─────────────
  useEffect(() => {
    let cancelled = false;

    async function init() {
      setLoading(true);
      setError(null);
      try {
        const [books, chs, progress] = await Promise.all([
          repo.listBooks(),
          repo.getChapters(bookId),
          repo.getProgress(bookId),
        ]);
        const foundBook = books.find((b) => b.id === bookId) ?? null;
        if (!foundBook) throw new Error('未找到这本书');
        if (chs.length === 0) throw new Error('这本书没有解析出章节');

        const startIndex = Math.min(progress?.chapterIndex ?? 0, chs.length - 1);
        const { indices, blocks: initialBlocks } = await loadWindow(foundBook, chs, startIndex);
        if (cancelled) return;

        setBook(foundBook);
        setChapters(chs);
        setLo(indices[0]);
        setHi(indices[indices.length - 1]);
        setBlocks(initialBlocks);
        setCurrentChapterIndex(startIndex);

        // Recap-due evaluation happens in a separate effect once `aiConfig` has
        // finished loading from disk (see below) — stash the inputs it needs.
        initStartIndexRef.current = startIndex;
        lastReadAtRef.current = progress?.updatedAt ?? null;

        const savedBlock = progress?.charOffset ?? 0;
        currentBlockIndexRef.current = savedBlock;
        // 刚打开书：在这儿待够一阵才算「读到过」（上次可能只是跳过来看了一眼就退出了）。
        furthestRef.current.land({ chapterIdx: startIndex, blockIdx: savedBlock });
        if (savedBlock > 0) {
          // Mid-chapter position: mask the surface and let the restore effect
          // scroll to the block once it is rendered (no visible scroll journey).
          pendingRestoreRef.current = { chapterIndex: startIndex, blockIndex: savedBlock };
          mask();
        }
      } catch (e) {
        if (!cancelled) setError(e instanceof Error ? e.message : '加载失败');
      } finally {
        if (!cancelled) setLoading(false);
      }
    }

    init();
    return () => {
      cancelled = true;
    };
  }, [bookId, repo, fs, loadWindow]);

  // Recap-due evaluation — separate from the init effect above because
  // `aiConfig` loads asynchronously from disk (initial value is
  // DEFAULT_AI_CONFIG, enabled=false). Evaluating inside the once-only init
  // effect would close over that stale default and the card would never show.
  // Waits for `ready` (aiConfig loaded), `book`, and `chapters` before running
  // once per mount; uses the *initial* chapter/timestamp captured by the init
  // effect (refs), not live state, so scrolling before this effect fires can't
  // skew the due check.
  useEffect(() => {
    if (recapEvaluatedRef.current) return;
    if (!aiConfigReady || !book || chapters == null) return;
    recapEvaluatedRef.current = true;
    const startIndex = initStartIndexRef.current;
    const due =
      isRecapDue({
        lastReadAt: lastReadAtRef.current,
        now: Date.now(),
        gapDays: aiConfig.recapGapDays,
        currentChapterIndex: startIndex,
      }) &&
      aiConfig.recapEnabled &&
      aiConfig.enabled &&
      aiConfig.apiKey.length > 0 &&
      aiConfig.consentAt !== null;
    if (due) setShowRecap(true);
  }, [aiConfigReady, book, chapters, aiConfig]);

  // Clear any pending timers on unmount.
  useEffect(() => {
    return () => {
      mountedRef.current = false;
      furthestRef.current.flush();
      if (saveTimeoutRef.current) clearTimeout(saveTimeoutRef.current);
      if (revealTimerRef.current) clearTimeout(revealTimerRef.current);
      // 读者点出处跳去看了前面的章节、还没决定留下就退出了：把进度放回原来读到的地方，
      // 不让「查一下出处」变成「进度倒退一百章」。（图鉴/问书各自的 hook 会在卸载时中止
      // 在途请求，不会在阅读页关掉之后继续往外发书的内容。）
      const rp = returnPointRef.current;
      if (rp) {
        void repo.saveProgress({
          bookId,
          chapterIndex: rp.chapterIndex,
          charOffset: rp.blockIndex,
          updatedAt: Date.now(),
        });
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Position the list at the pending anchor (initial restore OR a jump) once
  // the target block is present, then reveal the surface. The reveal timer is
  // NOT tied to this effect's cleanup, so an unrelated `blocks` change (e.g. a
  // chapter append) can't cancel it and leave the surface stuck hidden.
  useEffect(() => {
    const pending = pendingRestoreRef.current;
    if (!pending || blocks.length === 0) return;
    const arrayIndex = findBlockArrayIndex(blocks, pending.chapterIndex, pending.blockIndex);
    pendingRestoreRef.current = null;

    if (arrayIndex > 0) {
      // Scroll down into the chapter. Reveal is driven by arrival detection in
      // onViewableItemsChanged (so long chapters don't reveal mid-scroll); the
      // timer is only a safety net if viewability never reports the anchor.
      restoreTargetRef.current = pending;
      requestAnimationFrame(() => {
        listRef.current?.scrollToIndex({ index: arrayIndex, animated: false });
      });
      if (revealTimerRef.current) clearTimeout(revealTimerRef.current);
      revealTimerRef.current = setTimeout(() => {
        restoreTargetRef.current = null;
        reveal();
      }, 1500);
    } else {
      // block 0 (or anchor missing) → the chapter is already at the top.
      requestAnimationFrame(() => {
        listRef.current?.scrollToOffset({ offset: 0, animated: false });
        reveal();
      });
    }
  }, [blocks]);

  const loadMoreBelow = useCallback(async () => {
    if (!chapters || !book) return;
    if (loadingBelow || hi >= chapters.length - 1) return;
    setLoadingBelow(true);
    try {
      const nextIndex = hi + 1;
      const chBlocks = await loadChapterBlocks(
        fs,
        book.normalizedPath,
        chapters[nextIndex],
        chapterTextCache.current,
      );
      setBlocks((prev) => [...prev, ...chBlocks]);
      setHi(nextIndex);
    } finally {
      setLoadingBelow(false);
    }
  }, [chapters, book, hi, fs, loadingBelow]);

  const loadPreviousChapter = useCallback(async () => {
    if (!chapters || !book) return;
    if (loadingAbove || lo <= 0) return;
    setLoadingAbove(true);
    try {
      const prevIndex = lo - 1;
      const chBlocks = await loadChapterBlocks(
        fs,
        book.normalizedPath,
        chapters[prevIndex],
        chapterTextCache.current,
      );
      setBlocks((prev) => [...chBlocks, ...prev]);
      setLo(prevIndex);
    } finally {
      setLoadingAbove(false);
    }
  }, [chapters, book, lo, fs, loadingAbove]);

  // Jump to a chapter (optionally to a specific in-chapter block, e.g. a
  // bookmark). Rebuild the forward window and let the restore effect land the
  // list on the anchor while the surface is masked — no visible scroll.
  const jumpToChapter = useCallback(
    async (target: number, targetBlockIndex = 0, term: string | null = null) => {
      if (!book || !chapters) return;
      const clamped = Math.min(Math.max(target, 0), chapters.length - 1);
      const { indices, blocks: newBlocks } = await loadWindow(book, chapters, clamped);
      setHighlightTerm(term);
      pendingRestoreRef.current = { chapterIndex: clamped, blockIndex: targetBlockIndex };
      // Chapter-start jumps land at the top with no scroll, so no mask needed;
      // only mask when we have to scroll down into the chapter (a bookmark).
      if (targetBlockIndex > 0) mask();
      setBlocks(newBlocks);
      setLo(indices[0]);
      setHi(indices[indices.length - 1]);
      setCurrentChapterIndex(clamped);
      currentBlockIndexRef.current = targetBlockIndex;
      // 跳过去的（目录 / 搜索 / 书签 / 上下章）不直接算读到：待够一阵才记，看一眼就走的不抬高上限。
      furthestRef.current.land({ chapterIdx: clamped, blockIdx: targetBlockIndex });
      repo.saveProgress({
        bookId,
        chapterIndex: clamped,
        charOffset: targetBlockIndex,
        updatedAt: Date.now(),
      });
    },
    [book, chapters, loadWindow, repo, bookId, mask],
  );

  const runFullTextSearch = useCallback(
    (term: string) =>
      searchBook({ fs, normalizedPath: book?.normalizedPath ?? '', chapters: chapters ?? [], term }),
    [fs, book, chapters],
  );

  // 增量7 T3：后台自动小结——章节前进后台静默补建/升级已读章的小结缓存，供
  // AI 伴读复用（不打断阅读、无进度 UI）。上限见 SUMMARY_MAX_TOKENS：v3 小结实际常写到 700 多字，
  // 700 时三成停在半句（砍掉的多是后面的关系 / 设定 / 伏笔）。
  const aiChat: SummarizeFn = useCallback(
    async (messages, sig) =>
      (
        await chatComplete({ config: aiConfig, messages, signal: sig, maxTokens: SUMMARY_MAX_TOKENS, temperature: 0.3 })
      ).content,
    [aiConfig],
  );

  // 内容审核挡章的兜底（2026-12-30）：小结 / 抽取被挡时换 DeepSeek Pro（同一把 key，只换模型，参数不变）。
  // 不是 DeepSeek、或者本来就设的 Pro：没有 Pro 可换（proConfig 为 null），见 blockedFallback.ts。
  const blockedPlan = useMemo(() => fallbackPlan(aiConfig), [aiConfig]);
  const summaryFallback = useMemo<Omit<SummaryFallback, 'tracker'>>(() => {
    const pro = blockedPlan.proConfig;
    if (!pro) return { retrySame: blockedPlan.retrySame };
    return {
      retrySame: blockedPlan.retrySame,
      proChat: async (messages, sig) =>
        (await chatComplete({ config: pro, messages, signal: sig, maxTokens: SUMMARY_MAX_TOKENS, temperature: 0.3 })).content,
    };
  }, [blockedPlan]);
  const codexProChat = useMemo(() => {
    const pro = blockedPlan.proConfig;
    if (!pro) return undefined;
    return async (messages: ChatMessage[], sig?: AbortSignal): Promise<ChatResult> =>
      chatComplete({ config: pro, messages, signal: sig, maxTokens: CODEX_EXTRACT_MAX_TOKENS, temperature: 0.2, responseFormat: 'json_object' });
  }, [blockedPlan]);

  // 抽取要 finishReason 做截断二分判断，所以不能复用只返回 content 字符串的
  // SummarizeFn；直接透传 chatComplete 的完整 ChatResult。上限见 CODEX_EXTRACT_MAX_TOKENS：1600 时
  // 一块根本写不完 JSON，一半请求被截断重来、整章作废（审计 2026-12-30）。换别家模型要先试一块，
  // 看它的输出上限够不够。
  const codexChat = useCallback(
    async (messages: ChatMessage[], sig?: AbortSignal): Promise<ChatResult> =>
      chatComplete({ config: aiConfig, messages, signal: sig, maxTokens: CODEX_EXTRACT_MAX_TOKENS, temperature: 0.2, responseFormat: 'json_object' }),
    [aiConfig],
  );

  // 润色 pass 的独立 chat 适配器：比抽取低的 maxTokens（简介本身要求 60-140 字，
  // 批量~6个实体一次调用；上限见 CODEX_POLISH_MAX_TOKENS）；同样开 JSON mode。
  const polishChat: PolishChatFn = useCallback(
    async (messages: ChatMessage[], sig?: AbortSignal): Promise<ChatResult> =>
      chatComplete({ config: aiConfig, messages, signal: sig, maxTokens: CODEX_POLISH_MAX_TOKENS, temperature: 0.3, responseFormat: 'json_object' }),
    [aiConfig],
  );
  useAutoSummarize(
    { chat: aiChat, fs, repo, fallback: summaryFallback },
    {
      enabled:
        aiConfig.autoSummarize && aiConfig.enabled && aiConfig.apiKey.length > 0 && aiConfig.consentAt !== null,
      book,
      chapters,
      currentChapterIndex,
      restoring,
      model: aiConfig.model,
    },
  );

  // 续读回顾卡：缓存读取走 buildResumeRecap（只读已缓存的章节小结 + 合成），
  // 生成走 generateRecentRecap（有界回填最近窗口缺失的章小结后再合成）。两者
  // 共用同一个 chat 适配器。generateRecentRecap 会用它生成章小结，上限要和上面一致；
  // 合成回顾本就短，这只是上限不会拉长。
  const cachedChat: SummarizeFn = useCallback(
    async (messages, sig) =>
      (
        await chatComplete({ config: aiConfig, messages, signal: sig, maxTokens: SUMMARY_MAX_TOKENS, temperature: 0.3 })
      ).content,
    [aiConfig],
  );

  const loadCachedRecap = useCallback(
    (signal: AbortSignal) =>
      buildResumeRecap(
        { chat: cachedChat, repo },
        { bookId, currentChapterIndex, model: aiConfig.model, signal },
      ),
    [cachedChat, repo, bookId, currentChapterIndex, aiConfig.model],
  );

  const generateRecap = useCallback(
    (onProgress: (done: number, total: number) => void, signal: AbortSignal) => {
      if (!book || !chapters) return Promise.reject(new Error('book not loaded'));
      return generateRecentRecap(
        { chat: cachedChat, fs, repo, fallback: summaryFallback },
        { book, chapters, currentChapterIndex, model: aiConfig.model, onProgress, signal },
      );
    },
    [cachedChat, summaryFallback, book, chapters, fs, repo, currentChapterIndex, aiConfig.model],
  );

  // AI 已启用 + 已填 key（configured）且已同意外发（consented）——所有会往外发书内容的
  // 自动动作都必须过这两道门；面板和图鉴弹窗用的是同一组布尔值。
  const aiConfigured = aiConfig.enabled && aiConfig.apiKey.length > 0;
  const aiConsented = aiConfig.consentAt !== null;

  // 已读图鉴：打开即显示本地缓存；弹窗开着（且过了门）时自动增量更新。整理任务住在
  // reader/codexJobs（模块级）：关掉弹窗、离开阅读页都照跑，只有弹窗里的「停止」才停。
  // 同意门仍然在前：没同意时 active=false，不会在同意页出现之前悄悄发请求；读者在弹窗里
  // 点「同意并继续」后 active 变 true，立刻开始，不用关掉重开。
  const codexSession = useCodexSession({
    repo,
    fs,
    book,
    chapters,
    currentChapterIndex,
    model: aiConfig.model,
    autoOn: aiConfig.autoSummarize,
    wantCache: aiDataWanted,
    active: showCodex && aiConfigured && aiConsented,
    chat: codexChat,
    polishChat,
    summarizeChat: aiChat,
    summaryFallback,
    extractProChat: codexProChat,
  });

  // 关了 AI / 撤了同意：正在跑的整理（不管哪本书）都停下，别还拿着开始时的旧配置往外发。
  // 等配置读出来（ready）再判断：刚挂载时 aiConfig 还是默认值（关着），不能那时就停。
  useEffect(() => {
    if (aiConfigReady && (!aiConfigured || !aiConsented)) stopAllCodexJobs();
  }, [aiConfigReady, aiConfigured, aiConsented]);

  // 防剧透的唯一展示门：裸图鉴只在这里按「读完的最后一章」过滤一次，之后所有界面
  // （图鉴弹窗、建议问题、本章出场）都只拿过滤后的结果。
  const cutoff = currentChapterIndex - 1;
  const displayCodex = useMemo(() => codexForCutoff(codexSession.codex, cutoff), [codexSession.codex, cutoff]);
  // 抽取时没整理全的章（标题），给图鉴状态条提示用；已经过了上面那道门，只含读完的章。
  const missedChapterTitles = useMemo(
    () => (displayCodex.missedIdx ?? []).map((i) => chapters?.[i]?.title?.trim() || `第 ${i + 1} 节`),
    [displayCodex, chapters],
  );

  // 挡章兜底那一行小字：哪几章没整理出来、几章换了 Pro。同样只含读完的章。
  const codexFallbackNote = useMemo(() => {
    const info = codexFallbackForCutoff(codexSession.codex, cutoff);
    if (!info) return undefined;
    return {
      skipped: info.skippedIdx.map((i) => chapters?.[i]?.title?.trim() || `第 ${i + 1} 节`),
      proCount: info.proIdx.length,
      proUsd: info.proUsd,
      capHit: !!info.capHit,
    };
  }, [codexSession.codex, cutoff, chapters]);

  // 「本章出场」：在当前章读到的位置（外加眼前这一屏）里出现过的已知人物。纯本地匹配。
  // 面板/弹窗打开时算一次即可（阅读位置是 ref，不随滚动重渲染）。
  const presentNames = useMemo(() => {
    if (!(showCodex || showAi || showRoleplay) || displayCodex.characters.length === 0) return [];
    const upto = currentBlockIndexRef.current + PRESENT_LOOKAHEAD_BLOCKS;
    const text = blocks
      .filter((b) => b.chapterIndex === currentChapterIndex && b.blockIndex <= upto)
      .map((b) => b.text)
      .join('\n');
    return charactersInText(displayCodex.characters, text);
  }, [showCodex, showAi, showRoleplay, displayCodex, blocks, currentChapterIndex]);

  // 问书：拼「已读内容」上下文（最近章节的梗概 + 检索到的已读原文 + 当前章读到的位置），
  // 再流式生成回答。防剧透边界在 buildReadContext / buildAskContext 内部。
  const runChat = useCallback(
    async ({ kind, question, history, onStage, onDelta, signal }: AiChatRunParams): Promise<AiChatRunResult> => {
      if (!book || !chapters) throw new Error('book not loaded');
      const deps = { chat: aiChat, fs, repo, fallback: summaryFallback };
      const onProgress = (done: number, total: number) => onStage({ kind: 'summarize', done, total });
      if (kind === 'backfill') {
        await backfillAllSummaries(deps, {
          book, chapters, currentChapterIndex, model: aiConfig.model, signal, onProgress,
        });
        return { text: '已整理完全部读过的章节，之后的回答会参考完整的前情。' };
      }
      const base = {
        book,
        chapters,
        currentChapterIndex,
        currentBlockIndex: currentBlockIndexRef.current,
        model: aiConfig.model,
        signal,
        onProgress,
      };
      const ctx =
        kind === 'ask'
          ? await buildAskContext(deps, {
              ...base,
              question,
              previous: history.length > 0 ? history[history.length - 1] : null,
              onSearchStart: () => onStage({ kind: 'search' }),
            })
          : await buildReadContext(deps, base);
      onStage({ kind: 'answer' });
      const messages =
        kind === 'ask'
          ? askBookMessages(ctx.contextText, question, {
              bookTitle: book.title,
              currentChapterNo: currentChapterIndex + 1,
              history,
            })
          : storySoFarMessages(ctx.contextText);
      const res = await chatStream({
        config: aiConfig,
        messages,
        signal,
        temperature: 0.4,
        onDelta,
        onReasoning: () => onStage({ kind: 'think' }),
        fetchImpl: getStreamingFetch() ?? undefined,
      });
      return { text: res.content, coverage: ctx.coverage, missingChapters: ctx.missingChapters };
    },
    [aiConfig, aiChat, book, chapters, currentChapterIndex, fs, repo],
  );

  const chatStoreResolved = useMemo(() => chatStore ?? defaultChatStore(), [chatStore]);
  const aiChatSession = useAiChat({
    store: chatStoreResolved,
    bookId,
    getChapterIdx: () => currentChapterIndex,
    run: runChat,
  });

  // 建议问题：前情提要 + 眼前这章 + 本章出场（没有就取最重要的）两个人物 + 两个通用问题。
  const aiSuggestions = useMemo<AiSuggestion[]>(() => {
    const list: AiSuggestion[] = [];
    if (currentChapterIndex > 0) list.push({ label: '前情提要', text: '前情提要', kind: 'recap' });
    list.push({ label: '这一章讲到哪了？', text: '这一章到目前为止讲了什么？', kind: 'ask' });
    const present = new Set(presentNames);
    const ranked = rankCharacters(displayCodex.characters, displayCodex.relations);
    const names = [...ranked.filter((c) => present.has(c.name)), ...ranked.filter((c) => !present.has(c.name))]
      .slice(0, 2)
      .map((c) => c.name);
    for (const name of names) {
      list.push({ label: `${name}是谁？`, text: `${name}是谁？到目前为止做过哪些事，和哪些人有关系？`, kind: 'ask' });
    }
    list.push({ label: '目前出场的主要人物有哪些？', text: '目前出场的主要人物有哪些？各自是什么身份？', kind: 'ask' });
    list.push({ label: '有哪些还没解开的谜团？', text: '到目前为止，有哪些还没解开的谜团或伏笔？', kind: 'ask' });
    return list;
  }, [currentChapterIndex, presentNames, displayCodex]);

  const openAi = useCallback(() => {
    setAiDataWanted(true);
    setShowAi(true);
  }, []);
  const openCodex = useCallback(() => {
    setAiDataWanted(true);
    setShowCodex(true);
  }, []);

  // 人物卡上的「问 AI」：先关图鉴再开问书（iOS 上两个 Modal 不能同时可见），并直接把问题发出去。
  const askAboutCharacter = useCallback(
    (name: string) => {
      setShowCodex(false);
      setShowAi(true);
      if (aiConfigured && aiConsented) {
        aiChatSession.send(`${name}是谁？到目前为止做过哪些事，和哪些人有关系？`, 'ask');
      }
    },
    [aiConfigured, aiConsented, aiChatSession],
  );

  // 入戏：要读本地图鉴（选角色用），所以和问书、图鉴一样先把图鉴读进来。
  // 入口在问书面板顶栏（底栏功能行只放 5 个，入戏并在「AI」里）：先关问书再开入戏，两个 Modal 不同时可见。
  const openRoleplay = useCallback(() => {
    setShowAi(false);
    setAiDataWanted(true);
    setRoleplayTarget(null);
    setShowRoleplay(true);
  }, []);
  // 人物卡上的「和 TA 入戏」：先关图鉴再开入戏（iOS 上两个 Modal 不能同时可见），把这个人预选成对方。
  const roleplayWithCharacter = useCallback((name: string) => {
    setShowCodex(false);
    setAiDataWanted(true);
    setRoleplayTarget(name);
    setShowRoleplay(true);
  }, []);
  // 入戏的存档钉着自己的时间点（可能比眼下早，也可能晚）：它要的图鉴按那个时间点另筛一份。
  // 展示门还是这一个函数（codexForCutoff），只是 cutoff 由存档的时间点给。
  const roleplayCodexAt = useCallback((cut: number) => codexForCutoff(codexSession.codex, cut), [codexSession.codex]);
  // 读者眼下读到的位置：新开入戏默认从这里起；存档定下之后不再跟着它变。
  const roleplayPos = useCallback(
    () => ({ chapterIdx: currentChapterIndex, blockIdx: currentBlockIndexRef.current }),
    [currentChapterIndex],
  );

  // 打开书签列表时刷新（先展示 sheet，再异步填充列表，避免列表加载延迟阻塞开关反馈）
  const openBookmarks = useCallback(async () => {
    setShowBookmarks(true);
    setBookmarks(await repo.listBookmarks(bookId));
  }, [repo, bookId]);

  // 章标题查表（供列表展示）
  const chapterTitles = useMemo(() => {
    const map: Record<number, string> = {};
    for (const c of chapters ?? []) map[c.index] = c.title;
    return map;
  }, [chapters]);

  // 收藏当前位置：取当前顶部锚点 + 该段摘要
  const addCurrentBookmark = useCallback(async () => {
    const ci = currentChapterIndex;
    const bi = currentBlockIndexRef.current;
    const item = blocks.find((b) => b.chapterIndex === ci && b.blockIndex === bi);
    // 标题块无正文内容时，退回到该章首个正文段作摘要
    const snippetSource =
      item && !item.isTitle
        ? item.text
        : blocks.find((b) => b.chapterIndex === ci && !b.isTitle)?.text ?? '';
    await repo.addBookmark({
      id: `bm_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
      bookId,
      chapterIndex: ci,
      blockIndex: bi,
      snippet: makeSnippet(snippetSource),
      createdAt: Date.now(),
    });
    setBookmarks(await repo.listBookmarks(bookId));
  }, [repo, bookId, currentChapterIndex, blocks]);

  // 回跳：跳到书签的章 + 章内段落（jumpToChapter 内部会设 pendingRestore + 遮罩）
  const jumpToBookmark = useCallback(
    (chapterIndex: number, blockIndex: number) => {
      jumpToChapter(chapterIndex, blockIndex);
    },
    [jumpToChapter],
  );

  const deleteBookmark = useCallback(
    async (id: string) => {
      await repo.deleteBookmark(id);
      setBookmarks(await repo.listBookmarks(bookId));
    },
    [repo, bookId],
  );

  const viewabilityConfig = useRef({ itemVisiblePercentThreshold: 20 }).current;

  const onViewableItemsChanged = useRef(
    ({ viewableItems }: { viewableItems: ViewToken[] }) => {
      if (viewableItems.length === 0) return;
      const topItem = viewableItems[0].item as FlatBlockItem;
      setCurrentChapterIndex(topItem.chapterIndex);
      currentBlockIndexRef.current = topItem.blockIndex;

      // Mid-chapter restore/jump in progress: reveal the surface the instant
      // the anchor block reaches the top, and skip saving intermediate
      // positions passed during the settle scroll.
      const target = restoreTargetRef.current;
      if (target) {
        const arrived =
          topItem.chapterIndex > target.chapterIndex ||
          (topItem.chapterIndex === target.chapterIndex && topItem.blockIndex >= target.blockIndex);
        if (arrived) {
          restoreTargetRef.current = null;
          if (revealTimerRef.current) clearTimeout(revealTimerRef.current);
          reveal();
        }
        return;
      }

      if (saveTimeoutRef.current) clearTimeout(saveTimeoutRef.current);
      saveTimeoutRef.current = setTimeout(() => {
        furthestRef.current.note({ chapterIdx: topItem.chapterIndex, blockIdx: topItem.blockIndex });
        repo.saveProgress({
          bookId,
          chapterIndex: topItem.chapterIndex,
          charOffset: topItem.blockIndex,
          updatedAt: Date.now(),
        });
      }, PROGRESS_SAVE_DEBOUNCE_MS);
    },
  ).current;

  const currentTitle = useMemo(() => {
    if (!chapters) return '';
    return chapters[currentChapterIndex]?.title ?? book?.title ?? '';
  }, [chapters, currentChapterIndex, book]);

  const bookPercent = useMemo(() => {
    const total = chapters?.length ?? 0;
    return chapterProgressPercent(currentChapterIndex, total) ?? 0;
  }, [chapters, currentChapterIndex]);

  const bookPercentText = useMemo(() => {
    const total = chapters?.length ?? 0;
    const p = chapterProgressPercentPrecise(currentChapterIndex, total);
    return p == null ? null : p.toFixed(1);
  }, [chapters, currentChapterIndex]);

  const tocEntries = useMemo(
    () => (chapters ?? []).map((c) => ({ index: c.index, title: c.title })),
    [chapters],
  );

  // ── 底部工具栏 ────────────────────────────────────────────────────────
  // 配色和创作区同一套推法（从阅读主题推出描边、浅底、次要文字）。
  const palette = useMemo(() => paletteFromTheme(rs.theme), [rs.theme]);
  const totalChapters = chapters?.length ?? 0;
  /** 从工具栏点开二级面板：先把工具栏收起，面板关掉后回到干净的正文。 */
  const fromBar = (open: () => void) => () => {
    setChromeVisible(false);
    open();
  };
  const hideChrome = useCallback(() => setChromeVisible(false), []);

  // 点回答里的出处 → 关面板、跳到那一章，并记住刚才读到哪（只记第一次：连着点几个出处，
  // 「回去」回的始终是真正在读的位置）。
  const openCitation = useCallback(
    (chapterIdx: number) => {
      setShowAi(false);
      if (chapterIdx === currentChapterIndex) return;
      setReturnPoint(
        (prev) =>
          prev ?? {
            chapterIndex: currentChapterIndex,
            blockIndex: currentBlockIndexRef.current,
            title: chapters?.[currentChapterIndex]?.title ?? '',
          },
      );
      void jumpToChapter(chapterIdx);
    },
    [currentChapterIndex, chapters, jumpToChapter],
  );

  const backToReturnPoint = useCallback(() => {
    const rp = returnPointRef.current;
    if (!rp) return;
    setReturnPoint(null);
    void jumpToChapter(rp.chapterIndex, rp.blockIndex);
  }, [jumpToChapter]);

  const listHeader = useMemo(() => {
    if (lo <= 0) return null;
    return (
      <Pressable
        style={({ pressed }) => [styles.prevButton, pressed && styles.pressed]}
        onPress={loadPreviousChapter}
        disabled={loadingAbove}
      >
        {loadingAbove ? (
          <ActivityIndicator color={rs.theme.subtle} size="small" />
        ) : (
          <Text style={[styles.prevButtonText, { color: rs.theme.subtle }]}>加载上一章</Text>
        )}
      </Pressable>
    );
  }, [lo, loadingAbove, loadPreviousChapter, rs.theme.subtle]);

  const listFooter = useMemo(() => {
    if (!loadingBelow) return null;
    return <ActivityIndicator color={rs.theme.subtle} style={styles.footerSpinner} />;
  }, [loadingBelow, rs.theme.subtle]);

  // 精排（章首版式 / 对话着色 / 净化）：只影响怎么画，段落序号不变。
  const typeset = useMemo(
    () => ({
      layout: settings.typesetLayout,
      dialogue: settings.typesetDialogue,
      cleanup: settings.typesetCleanup,
    }),
    [settings.typesetLayout, settings.typesetDialogue, settings.typesetCleanup],
  );

  // 长卷（全书地图 + 阅读节奏）：入口在进度面板里；节奏样本在读者自然读完一章时记一笔。
  const [showAtlas, setShowAtlas] = useState(false);
  const paceGateway = useMemo(() => defaultPaceGateway(), []);
  usePaceTracker({ gateway: paceGateway, chapters, currentChapterIndex, paused: restoring, windowStart: lo });
  const chapterFraction = useCallback(() => {
    const inChapter = blocks.reduce((n, b) => (b.chapterIndex === currentChapterIndex ? n + 1 : n), 0);
    return inChapter > 1 ? currentBlockIndexRef.current / inChapter : 0;
  }, [blocks, currentChapterIndex]);

  return (
    <View testID="reader-root" style={[styles.container, rs.container]}>
      {/* Hide the OS status bar so our slim bar owns the top (like 起点). */}
      <StatusBar hidden />
      {loading ? (
        <ActivityIndicator color={rs.theme.subtle} style={styles.centerSpinner} />
      ) : error !== null ? (
        <View style={styles.centerMessage}>
          <Text style={styles.errorText}>{error}</Text>
        </View>
      ) : (
        <View
          testID="reader-surface"
          style={[styles.surface, restoring && styles.surfaceHidden]}
          onTouchStart={onSurfaceTouchStart}
          onTouchMove={onSurfaceTouchMove}
          onTouchEnd={onSurfaceTouchEnd}
        >
          <FlatList
            ref={listRef}
            data={blocks}
            keyExtractor={(item) => item.key}
            renderItem={({ item }) => (
              <TypesetBlock
                text={item.text}
                isTitle={item.isTitle}
                rs={rs}
                options={typeset}
                highlightTerm={highlightTerm}
              />
            )}
            contentContainerStyle={[styles.content, rs.content]}
            ListHeaderComponent={listHeader}
            ListFooterComponent={listFooter}
            onEndReached={loadMoreBelow}
            onEndReachedThreshold={0.6}
            maintainVisibleContentPosition={{ minIndexForVisible: 0 }}
            onViewableItemsChanged={onViewableItemsChanged}
            viewabilityConfig={viewabilityConfig}
            onScroll={registerActivity}
            // 读者开始滑了：工具栏收起（和创作区章节页一样），不挡着接下来要读的那几行
            onScrollBeginDrag={hideChrome}
            scrollEventThrottle={250}
            onScrollToIndexFailed={(info) => {
              listRef.current?.scrollToOffset({
                offset: info.averageItemLength * info.index,
                animated: false,
              });
              setTimeout(() => {
                listRef.current?.scrollToIndex({ index: info.index, animated: false });
              }, 50);
            }}
          />
        </View>
      )}

      {/* Slim top bar — always visible, replaces the OS status bar. */}
      {!loading && error === null && (
        <View
          testID="reader-topbar"
          style={[styles.slimBar, { backgroundColor: rs.theme.background, borderBottomColor: rs.theme.border }]}
        >
          <Pressable onPress={onBack} hitSlop={14} style={styles.slimBack}>
            <Text style={[styles.slimArrow, { color: rs.theme.subtle }]}>‹</Text>
          </Pressable>
          <View style={styles.slimTitleGroup}>
            <Text style={[styles.slimTitle, { color: rs.theme.subtle }]} numberOfLines={1}>
              {currentTitle}
            </Text>
            {bookPercentText !== null && (
              <Text style={[styles.slimPct, { color: rs.theme.subtle }]}>
                {' · '}
                {bookPercentText}%
              </Text>
            )}
          </View>
          <View style={styles.slimSpacer} />
          <View style={styles.slimStatus}>
            <Text style={[styles.slimStatusText, { color: rs.theme.subtle }]}>{status.clock}</Text>
            <Text style={[styles.slimStatusText, { color: rs.theme.subtle }]}>{status.battery}</Text>
          </View>
        </View>
      )}

      {/* 点一下正文出来的工具栏（和创作区章节页同一个组件）：上面一行翻章，下面一行功能入口。
          点开任何一个二级面板，工具栏就收起——面板关掉后回到干净的正文。 */}
      <ReadingToolbar
        testID="reader-bottombar"
        visible={chromeVisible && !loading && error === null}
        palette={palette}
        prev={{
          label: '上一章',
          disabled: currentChapterIndex <= 0,
          onPress: () => jumpToChapter(currentChapterIndex - 1),
          testID: 'reader-bar-prev',
        }}
        position={{
          label: `${currentChapterIndex + 1} / ${totalChapters} 章`,
          accessibilityLabel: `进度：第 ${currentChapterIndex + 1} 章，共 ${totalChapters} 章，全书 ${bookPercent}%。点一下拖动跳转`,
          onPress: fromBar(() => setShowJump(true)),
          testID: 'progress-jump-open',
        }}
        next={{
          label: '下一章',
          disabled: currentChapterIndex >= totalChapters - 1,
          onPress: () => jumpToChapter(currentChapterIndex + 1),
          testID: 'reader-bar-next',
        }}
        actions={[
          { key: 'toc', label: '目录', icon: 'list', onPress: fromBar(() => setShowToc(true)), testID: 'reader-bar-toc' },
          { key: 'bookmarks', label: '书签', icon: 'bookmark', onPress: fromBar(openBookmarks), testID: 'reader-bar-bookmarks' },
          { key: 'ai', label: 'AI', icon: 'sparkle', onPress: fromBar(openAi), testID: 'reader-bar-ai', accessibilityLabel: 'AI：问书、入戏' },
          { key: 'codex', label: '图鉴', icon: 'people', onPress: fromBar(openCodex), testID: 'reader-bar-codex', accessibilityLabel: '人物图鉴' },
          { key: 'typography', label: '排版', icon: 'type', onPress: fromBar(() => setShowSettings(true)), testID: 'reader-bar-typography' },
        ]}
      />

      {/* 点出处跳走之后的「回去」胶囊：反色实底，浮在正文上；底栏出现时往上让。 */}
      {returnPoint && !loading && error === null && (
        <View
          testID="reader-return-pill"
          pointerEvents="box-none"
          style={[styles.returnWrap, { bottom: chromeVisible ? TOOLBAR_LIFT : 40 }]}
        >
          <View style={[styles.returnPill, { backgroundColor: rs.theme.heading }]}>
            <Pressable
              testID="reader-return"
              accessibilityRole="button"
              onPress={backToReturnPoint}
              style={({ pressed }) => [styles.returnMain, pressed && styles.pressed]}
            >
              <Text numberOfLines={1} style={[styles.returnText, { color: rs.theme.background }]}>
                回到刚才读的位置
                {returnPoint.title ? <Text style={styles.returnTitle}>{`  ${returnPoint.title}`}</Text> : null}
              </Text>
            </Pressable>
            <View style={[styles.returnDivider, { backgroundColor: rs.theme.background }]} />
            <Pressable
              testID="reader-return-dismiss"
              accessibilityRole="button"
              accessibilityLabel="留在这里"
              onPress={() => setReturnPoint(null)}
              hitSlop={10}
              style={({ pressed }) => [styles.returnClose, pressed && styles.pressed]}
            >
              <Text style={[styles.returnCloseText, { color: rs.theme.background }]}>留在这</Text>
            </Pressable>
          </View>
        </View>
      )}

      <ReaderSettingsSheet visible={showSettings} onClose={() => setShowSettings(false)} />
      <TocSheet
        visible={showToc}
        chapters={tocEntries}
        currentIndex={currentChapterIndex}
        onSelect={jumpToChapter}
        onClose={() => setShowToc(false)}
        onFullTextSearch={runFullTextSearch}
        onSelectResult={(c, b, t) => jumpToChapter(c, b, t)}
      />
      <ProgressJumpSheet
        visible={showJump}
        chapters={tocEntries}
        currentIndex={currentChapterIndex}
        onJump={jumpToChapter}
        onClose={() => setShowJump(false)}
        onOpenAtlas={() => {
          // 先关进度面板再开地图：不同时叠两个 Modal。
          setShowJump(false);
          setShowAtlas(true);
        }}
      />
      {book && chapters ? (
        <BookAtlas
          visible={showAtlas}
          onClose={() => setShowAtlas(false)}
          onJump={jumpToChapter}
          repo={repo}
          bookId={bookId}
          bookTitle={book.title}
          chapters={chapters}
          currentChapterIndex={currentChapterIndex}
          getChapterFraction={chapterFraction}
          paceGateway={paceGateway}
        />
      ) : null}
      <BookmarksSheet
        visible={showBookmarks}
        bookmarks={bookmarks}
        chapterTitles={chapterTitles}
        onAddCurrent={addCurrentBookmark}
        onJump={jumpToBookmark}
        onDelete={deleteBookmark}
        onClose={() => setShowBookmarks(false)}
      />
      {showRecap && book && (
        <ResumeRecapCard
          visible={showRecap}
          chapterLabel={currentTitle}
          daysSinceRead={
            lastReadAtRef.current != null
              ? Math.floor((Date.now() - lastReadAtRef.current) / 86_400_000)
              : 0
          }
          loadCachedRecap={loadCachedRecap}
          generateRecap={generateRecap}
          onDismiss={() => setShowRecap(false)}
        />
      )}
      <AiPanel
        visible={showAi}
        onClose={() => setShowAi(false)}
        configured={aiConfigured}
        consented={aiConsented}
        onOpenSettings={() => {
          // Close this panel before opening settings — never have two
          // Modal-backed sheets simultaneously visible (see Bug B in the
          // hotfix report: two stacked native modals froze the app on
          // dismiss on real iOS devices).
          setShowAi(false);
          setShowAiSettings(true);
        }}
        onConsent={() => updateAiConfig({ consentAt: Date.now() })}
        chat={aiChatSession}
        scopeLabel={currentTitle}
        suggestions={aiSuggestions}
        currentChapterIdx={currentChapterIndex}
        chapterTitleOf={(idx) => chapterTitles[idx]}
        onOpenCitation={openCitation}
        onRoleplay={book && chapters ? openRoleplay : undefined}
      />
      <AiSettingsModal visible={showAiSettings} onClose={() => setShowAiSettings(false)} />
      <CodexModal
        visible={showCodex}
        onClose={() => setShowCodex(false)}
        configured={aiConfigured}
        consented={aiConsented}
        onOpenSettings={() => {
          setShowCodex(false);
          setShowAiSettings(true);
        }}
        onConsent={() => updateAiConfig({ consentAt: Date.now() })}
        codex={displayCodex}
        loaded={codexSession.loaded}
        hasReadChapters={cutoff >= 0}
        pendingChapters={codexSession.pendingChapters}
        presentNames={presentNames}
        complete={codexSession.complete}
        versionMismatch={codexSession.versionMismatch}
        missedChapters={missedChapterTitles}
        fallbackNote={codexFallbackNote}
        currentChapterLabel={currentTitle}
        busy={codexSession.busy}
        progress={codexSession.progress}
        error={codexSession.error}
        onComplete={() => codexSession.ensure(false)}
        onRebuild={() => codexSession.ensure(true)}
        onCancel={codexSession.cancel}
        onAskAbout={askAboutCharacter}
        onRoleplay={roleplayWithCharacter}
      />
      {book && chapters ? (
        <RoleplayModal
          visible={showRoleplay}
          onClose={() => setShowRoleplay(false)}
          configured={aiConfigured}
          consented={aiConsented}
          onOpenSettings={() => {
            // 先关入戏再开设置：两个 Modal 不同时可见（同上面问书面板的说明）。
            setShowRoleplay(false);
            setShowAiSettings(true);
          }}
          onConsent={() => updateAiConfig({ consentAt: Date.now() })}
          book={book}
          chapters={chapters}
          fs={fs}
          aiConfig={aiConfig}
          getPos={roleplayPos}
          currentChapterLabel={currentTitle}
          codex={displayCodex}
          codexAt={roleplayCodexAt}
          presentNames={presentNames}
          initialTarget={roleplayTarget}
          store={roleplayStore}
        />
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#15171c' },
  surface: { flex: 1 },
  // Masked while the list settles onto a restored/jumped anchor.
  surfaceHidden: { opacity: 0 },
  // Slim always-on top bar (起点-style): ‹ back · title · % ······ time battery
  slimBar: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    flexDirection: 'row',
    alignItems: 'center',
    paddingTop: 52,
    paddingBottom: 8,
    paddingHorizontal: 14,
    gap: 7,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  slimBack: { paddingRight: 2 },
  slimArrow: { fontSize: 22, fontWeight: '400', lineHeight: 22, marginTop: -2 },
  slimTitleGroup: { flexDirection: 'row', alignItems: 'center', flexShrink: 1, minWidth: 0 },
  slimTitle: { flexShrink: 1, fontSize: 12, fontWeight: '500' },
  slimPct: { fontSize: 11, fontVariant: ['tabular-nums'] },
  slimSpacer: { flex: 1, minWidth: 8 },
  slimStatus: { flexDirection: 'row', gap: 6 },
  slimStatusText: { fontSize: 11.5, fontVariant: ['tabular-nums'] },
  returnWrap: { position: 'absolute', left: 0, right: 0, alignItems: 'center' },
  returnPill: { flexDirection: 'row', alignItems: 'center', height: 44, maxWidth: '88%', borderRadius: 22, paddingLeft: 18, paddingRight: 6 },
  returnMain: { flexShrink: 1, height: 44, justifyContent: 'center', paddingRight: 14 },
  returnText: { fontSize: 14, fontWeight: '600' },
  returnTitle: { fontWeight: '400', opacity: 0.7 },
  returnDivider: { width: StyleSheet.hairlineWidth, height: 18, opacity: 0.35 },
  returnClose: { height: 44, justifyContent: 'center', paddingHorizontal: 12 },
  returnCloseText: { fontSize: 13.5, opacity: 0.75 },
  centerSpinner: { flex: 1 },
  centerMessage: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 24 },
  errorText: { color: '#e0a0a0', fontSize: 15, textAlign: 'center' },
  content: { paddingHorizontal: 24, paddingTop: 78, paddingBottom: 48 },
  chapterHeadingSpacing: { fontWeight: '600', marginTop: 28, marginBottom: 16 },
  prevButton: { alignSelf: 'center', paddingVertical: 10, paddingHorizontal: 20, marginBottom: 12 },
  prevButtonText: { fontSize: 14 },
  pressed: { opacity: 0.6 },
  footerSpinner: { marginVertical: 20 },
});
