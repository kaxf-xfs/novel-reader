/**
 * 已读图鉴在阅读页里的会话状态：
 *  - 即开即看：第一次需要时先把本地缓存的图鉴读出来立刻显示，不用等任何网络请求；
 *  - 打开弹窗（且已配置、已同意）时在后台做增量更新，已有内容始终可见；
 *  - 关掉弹窗整理继续进行，再打开能看到进度；离开阅读页（卸载）才中止——有检查点，下次接着来。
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
import { CODEX_PROMPT_VERSION, ensureCodex, type CodexPhase } from '../lib/ai/ensureCodex';
import { aiErrorText } from '../lib/ai/errorText';
import type { SummarizeFn } from '../lib/ai/summarize';

export interface CodexProgress {
  done: number;
  total: number;
  phase?: CodexPhase;
}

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
  /** 手动触发整理（forceRebuild = 重建）。 */
  ensure: (forceRebuild: boolean) => void;
  cancel: () => void;
}

export function useCodexSession(p: UseCodexSessionParams): CodexSession {
  const { repo, book, chapters, currentChapterIndex, model, wantCache, active } = p;
  const [codex, setCodex] = useState<Codex>(EMPTY_CODEX);
  const [loaded, setLoaded] = useState(false);
  const [coveredUptoIdx, setCoveredUptoIdx] = useState(-1);
  const [versionMismatch, setVersionMismatch] = useState(false);
  /** 最近一次整理给出的「是否追上进度」结论，以及它对应的 cutoff。 */
  const [ensured, setEnsured] = useState<{ cutoff: number; complete: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState<CodexProgress | null>(null);
  const [error, setError] = useState<string | null>(null);

  const abortRef = useRef<AbortController | null>(null);
  const runningRef = useRef(false);
  const mountedRef = useRef(true);
  const cacheReadForRef = useRef<string | null>(null);
  // 整理可能跑很久；用 ref 取最新参数，回调保持稳定。
  const latest = useRef(p);
  latest.current = p;

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      // 离开阅读页：别再往外发书的内容，也放开这本书的整理锁。
      abortRef.current?.abort();
    };
  }, []);

  const cutoff = currentChapterIndex - 1;
  const bookId = book?.id ?? null;

  // 读本地缓存（一次）。
  useEffect(() => {
    if (!wantCache || !bookId || cacheReadForRef.current === bookId) return;
    cacheReadForRef.current = bookId;
    let cancelled = false;
    repo
      .getCodex(bookId)
      .then((record) => {
        if (cancelled || !mountedRef.current) return;
        // 整理已经在跑并先一步写回了结果时，不用旧缓存覆盖它。
        if (record && !runningRef.current) {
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

  const ensure = useCallback((forceRebuild: boolean) => {
    const cur = latest.current;
    if (!cur.book || !cur.chapters || runningRef.current) return;
    const runCutoff = cur.currentChapterIndex - 1;
    if (runCutoff < 0) return;
    runningRef.current = true;
    setBusy(true);
    setError(null);
    setProgress(null);
    const ctrl = new AbortController();
    abortRef.current = ctrl;
    ensureCodex(
      { chat: cur.chat, polishChat: cur.polishChat, summarizeChat: cur.summarizeChat, fs: cur.fs, repo: cur.repo },
      {
        book: cur.book,
        chapters: cur.chapters,
        cutoff: runCutoff,
        model: cur.model,
        autoOn: cur.autoOn,
        forceRebuild,
        signal: ctrl.signal,
        onProgress: (done, total, phase) => {
          if (mountedRef.current && !ctrl.signal.aborted) setProgress({ done, total, phase });
        },
      },
    )
      .then((res) => {
        if (!mountedRef.current) return;
        // 被停止也采用已经落库的部分结果（检查点），读者能看到整理到哪了。
        setCodex(res.codex);
        setCoveredUptoIdx(res.coveredUptoIdx);
        setVersionMismatch(res.versionMismatch);
        setEnsured({ cutoff: runCutoff, complete: res.complete });
        setLoaded(true);
      })
      .catch(async (e) => {
        if (!mountedRef.current) return;
        if (!ctrl.signal.aborted) setError(aiErrorText(e));
        // 中途停下 / 出错：把已经保存的检查点读回来，别让界面停在更旧的状态。
        try {
          const record = await cur.repo.getCodex(cur.book!.id);
          if (record && mountedRef.current) {
            setCodex(JSON.parse(record.json) as Codex);
            setCoveredUptoIdx(record.coveredUptoIdx);
          }
        } catch {
          // 读不回来就保持现状。
        }
      })
      .finally(() => {
        runningRef.current = false;
        if (abortRef.current === ctrl) abortRef.current = null;
        if (mountedRef.current) {
          setBusy(false);
          setProgress(null);
        }
      });
  }, []);

  const cancel = useCallback(() => {
    abortRef.current?.abort();
  }, []);

  // 弹窗打开（且门控通过）时自动做一次增量更新；缓存读完之后才开始，避免空白一闪。
  const hasBook = !!book && !!chapters;
  useEffect(() => {
    if (active && loaded && hasBook) ensure(false);
    // 只在「打开」这个动作上触发；翻页不触发。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, loaded, hasBook]);

  const complete =
    cutoff < 0 ? true : ensured && ensured.cutoff === cutoff ? ensured.complete : coveredUptoIdx >= cutoff;
  const pendingChapters = cutoff < 0 ? 0 : Math.max(0, cutoff - coveredUptoIdx);

  return {
    codex, loaded, complete, versionMismatch, busy, progress, error, pendingChapters, ensure, cancel,
  };
}
