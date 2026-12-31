/**
 * 已读图鉴在阅读页里的会话状态：
 *  - 即开即看：第一次需要时先把本地缓存的图鉴读出来立刻显示，不用等任何网络请求；
 *  - 打开弹窗（且已配置、已同意）时在后台做增量更新，已有内容始终可见；
 *  - 整理任务本身住在 codexJobs（模块级）：关掉弹窗、离开阅读页都照跑，这里只是挂上去看；
 *    回到这本书能看到它还在跑、还能按停。只有 cancel（图鉴里的「停止」）才真的停；
 *    按过停之后，这次进书期间不再因为「打开图鉴」自动开始，要用户自己点整理。
 *
 * 返回的是「裸」图鉴（可能含读者还没读到的内容）。纪律不变：只有阅读页用 codexForCutoff
 * 过滤之后才能交给界面，本 hook 不做展示。
 */
import { useCallback, useEffect, useRef, useState } from 'react';

import type { FileGateway } from '../lib/import/importBook';
import type { BookRecord, BookRepository, ChapterRecord } from '../lib/import/repository';
import type { ChatMessage, ChatResult } from '../lib/ai/client';
import { EMPTY_CODEX, type Codex } from '../lib/ai/codex';
import type { PolishChatFn } from '../lib/ai/codexPolish';
import { CODEX_PROMPT_VERSION } from '../lib/ai/ensureCodex';
import type { SummarizeFn, SummaryFallback } from '../lib/ai/summarize';
import {
  getCodexJobState,
  startCodexJob,
  stopCodexJob,
  subscribeCodexJob,
  updateCodexJobEnv,
  type CodexJobEnv,
  type CodexJobState,
  type CodexProgress,
} from './codexJobs';

export type { CodexProgress };

export interface UseCodexSessionParams {
  repo: BookRepository;
  fs: FileGateway;
  book: BookRecord | null;
  chapters: ChapterRecord[] | null;
  /** 读者正在读的章（0-based）；图鉴只覆盖它之前读完的章。 */
  currentChapterIndex: number;
  model: string;
  /** 跟随「自动整理已读章节」开关：开 = 整理时顺带补齐章节梗概；关 = 只用已有梗概。 */
  autoOn: boolean;
  /** 需要用到图鉴数据了（图鉴或问书面板打开过）→ 读本地缓存。只读库，不发请求。 */
  wantCache: boolean;
  /** 图鉴弹窗开着，并且 AI 已配置、已同意 → 允许自动增量更新。 */
  active: boolean;
  chat: (messages: ChatMessage[], signal?: AbortSignal) => Promise<ChatResult>;
  polishChat: PolishChatFn;
  summarizeChat: SummarizeFn;
  /** 内容审核挡章的兜底（见 EnsureCodexDeps）。 */
  summaryFallback?: Omit<SummaryFallback, 'tracker'>;
  extractProChat?: (messages: ChatMessage[], signal?: AbortSignal) => Promise<ChatResult>;
}

export interface CodexSession {
  /** 裸图鉴——必须先过 codexForCutoff 再展示。 */
  codex: Codex;
  /** 本地缓存是否已读完。 */
  loaded: boolean;
  /** 已覆盖到当前进度。 */
  complete: boolean;
  versionMismatch: boolean;
  busy: boolean;
  progress: CodexProgress | null;
  error: string | null;
  /** 还有多少章读完的内容没整理进图鉴。 */
  pendingChapters: number;
  /** 手动触发整理（forceRebuild = 重建）。已经在跑就什么都不做。 */
  ensure: (forceRebuild: boolean) => void;
  /** 用户按停：真的停下（已经做完的在存档里）。 */
  cancel: () => void;
}

function envOf(cur: UseCodexSessionParams): CodexJobEnv | null {
  if (!cur.book || !cur.chapters) return null;
  return {
    deps: {
      chat: cur.chat, polishChat: cur.polishChat, summarizeChat: cur.summarizeChat,
      summaryFallback: cur.summaryFallback, extractProChat: cur.extractProChat, fs: cur.fs, repo: cur.repo,
    },
    book: cur.book,
    chapters: cur.chapters,
    model: cur.model,
    autoOn: cur.autoOn,
  };
}

export function useCodexSession(p: UseCodexSessionParams): CodexSession {
  const { repo, book, chapters, currentChapterIndex, wantCache, active } = p;
  const [codex, setCodex] = useState<Codex>(EMPTY_CODEX);
  const [loaded, setLoaded] = useState(false);
  const [coveredUptoIdx, setCoveredUptoIdx] = useState(-1);
  const [versionMismatch, setVersionMismatch] = useState(false);
  const bookId = book?.id ?? null;
  const [job, setJob] = useState<CodexJobState | null>(() => (bookId ? getCodexJobState(bookId, repo) : null));

  const mountedRef = useRef(true);
  const cacheReadForRef = useRef<string | null>(null);
  /** 任务收场后的结果已经写进界面：之后才回来的旧缓存不许盖掉它。 */
  const settledAppliedRef = useRef(false);
  // 整理可能跑很久；用 ref 取最新参数，回调保持稳定。
  const latest = useRef(p);
  latest.current = p;

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      // 离开阅读页：只是不再看着，整理任务照跑（要停得按「停止」）。
      mountedRef.current = false;
    };
  }, []);

  const cutoff = currentChapterIndex - 1;

  // 挂到这本书的整理任务上（可能是上次离开时还在跑的那一个）。
  useEffect(() => {
    if (!bookId) return;
    setJob(getCodexJobState(bookId, repo));
    return subscribeCodexJob(bookId, setJob);
  }, [bookId, repo]);

  // 页面挂着时把最新的环境（模型、key、开关）放进任务：重试、回前台续跑用新的。
  useEffect(() => {
    const env = envOf(latest.current);
    if (env) updateCodexJobEnv(env);
  }, [p.chat, p.polishChat, p.summarizeChat, p.summaryFallback, p.extractProChat, p.model, p.autoOn, p.fs, repo, book, chapters]);

  // 读本地缓存（一次）。
  useEffect(() => {
    if (!wantCache || !bookId || cacheReadForRef.current === bookId) return;
    cacheReadForRef.current = bookId;
    let cancelled = false;
    repo
      .getCodex(bookId)
      .then((record) => {
        if (cancelled || !mountedRef.current) return;
        // 任务已经先一步收场并把结果写进界面时，不用旧缓存覆盖它。
        if (record && !settledAppliedRef.current) {
          try {
            setCodex(JSON.parse(record.json) as Codex);
            setCoveredUptoIdx(record.coveredUptoIdx);
            setVersionMismatch(record.model !== latest.current.model || record.promptVersion !== CODEX_PROMPT_VERSION);
          } catch {
            // 缓存损坏：当作没有，重新整理时会覆盖。
          }
        }
        setLoaded(true);
      })
      .catch(() => {
        if (!cancelled && mountedRef.current) setLoaded(true);
      });
    return () => {
      cancelled = true;
    };
  }, [wantCache, bookId, repo]);

  // 任务收场（跑完 / 按停 / 报错）：跑完用它的结果；停下或出错就把已经保存的检查点读回来，
  // 别让界面停在更旧的状态。
  const settled = job?.settled ?? 0;
  const seenSettledRef = useRef<{ bookId: string | null; settled: number } | null>(null);
  useEffect(() => {
    const seen = seenSettledRef.current;
    seenSettledRef.current = { bookId, settled };
    // 只处理「挂着的时候发生的收场」；刚挂上来时已经收过场的，读缓存那一步会拿到。
    if (!bookId || !seen || seen.bookId !== bookId || seen.settled === settled) return;
    const state = getCodexJobState(bookId, repo);
    if (!state || state.busy) return;
    if (state.result) {
      settledAppliedRef.current = true;
      setCodex(state.result.res.codex);
      setCoveredUptoIdx(state.result.res.coveredUptoIdx);
      setVersionMismatch(state.result.res.versionMismatch);
      setLoaded(true);
      return;
    }
    repo
      .getCodex(bookId)
      .then((record) => {
        if (!mountedRef.current || !record) return;
        try {
          const parsed = JSON.parse(record.json) as Codex;
          settledAppliedRef.current = true;
          setCodex(parsed);
          setCoveredUptoIdx(record.coveredUptoIdx);
        } catch {
          // 读不回来就保持现状。
        }
      })
      .catch(() => {});
  }, [bookId, settled, repo]);

  /** 用户按过「停止」：之后不再因为「打开图鉴」自动开始，要他自己点整理才重新开始。 */
  const userStoppedRef = useRef(false);

  const start = useCallback((forceRebuild: boolean) => {
    const cur = latest.current;
    const env = envOf(cur);
    if (!env) return;
    startCodexJob(env, { cutoff: cur.currentChapterIndex - 1, forceRebuild });
  }, []);

  const ensure = useCallback(
    (forceRebuild: boolean) => {
      userStoppedRef.current = false;
      start(forceRebuild);
    },
    [start],
  );

  const cancel = useCallback(() => {
    userStoppedRef.current = true;
    const id = latest.current.book?.id;
    if (id) stopCodexJob(id);
  }, []);

  // 弹窗打开（且门控通过）时自动做一次增量更新；缓存读完之后才开始，避免空白一闪。
  const hasBook = !!book && !!chapters;
  useEffect(() => {
    if (active && loaded && hasBook && !userStoppedRef.current) start(false);
    // 只在「打开」这个动作上触发；翻页不触发。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, loaded, hasBook]);

  const busy = !!job?.busy;
  const ensured = job?.result ? { cutoff: job.result.cutoff, complete: job.result.res.complete } : null;
  const complete =
    cutoff < 0 ? true : ensured && ensured.cutoff === cutoff ? ensured.complete : coveredUptoIdx >= cutoff;
  const pendingChapters = cutoff < 0 ? 0 : Math.max(0, cutoff - coveredUptoIdx);

  return {
    codex,
    loaded,
    complete,
    versionMismatch,
    busy,
    progress: busy ? (job?.progress ?? null) : null,
    error: job?.error ?? null,
    pendingChapters,
    ensure,
    cancel,
  };
}
