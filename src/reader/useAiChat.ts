/**
 * 问书对话的状态机。面板只是视图：对话线、正在生成的回答、进度阶段都住在这里，
 * 所以面板关掉后回答会继续生成，再打开还在；离开阅读页（卸载）才中止。
 *
 * 实际干活的 `run`（拼防剧透上下文 + 调模型）由阅读页注入，这里只管：
 * 追加消息 → 流式刷新（合并成每 40ms 一次重渲染）→ 终态 → 落盘。
 */
import { useCallback, useEffect, useRef, useState } from 'react';

import { AiError } from '../lib/ai/client';
import {
  historyForRequest, newTurnId, type ChatStore, type ChatTurn, type ChatTurnKind,
} from '../lib/ai/chatThread';
import type { AskHistoryTurn } from '../lib/ai/companion';
import { aiErrorNeedsSettings, aiErrorText } from '../lib/ai/errorText';

export type AiStage =
  /** 正在补最近章节的梗概 / 整理全部已读章节。 */
  | { kind: 'summarize'; done: number; total: number }
  /** 在已读内容里找依据。 */
  | { kind: 'search' }
  /** 思考型模型正在思考（还没有正文）。 */
  | { kind: 'think' }
  /** 模型正在组织回答（还没吐出第一个字）。 */
  | { kind: 'answer' };

export interface AiChatRunParams {
  kind: ChatTurnKind;
  question: string;
  /** 最近几轮问答（旧 → 新），已按当前进度做过防剧透过滤。 */
  history: AskHistoryTurn[];
  onStage: (stage: AiStage) => void;
  onDelta: (delta: string) => void;
  signal: AbortSignal;
}

export interface AiChatRunResult {
  text: string;
  coverage?: 'full' | 'partial';
  missingChapters?: number;
}

export interface UseAiChatOptions {
  store: ChatStore;
  bookId: string;
  /** 取「此刻正在读第几章」（0-based）；每次发问时调用。 */
  getChapterIdx: () => number;
  run: (p: AiChatRunParams) => Promise<AiChatRunResult>;
}

export interface AiChat {
  turns: ChatTurn[];
  /** 本书的历史对话是否已从磁盘读完。 */
  loaded: boolean;
  busy: boolean;
  stage: AiStage | null;
  /** 发一条消息；正在生成或还没加载完时忽略并返回 false。 */
  send: (text: string, kind?: 'ask' | 'recap') => boolean;
  /** 读者点了「整理全部已读章节」。 */
  backfill: () => boolean;
  stop: () => void;
  /** 重试最后一条失败/被停止的回答（不重复追加问题）。 */
  retry: () => boolean;
  clear: () => void;
}

const FLUSH_MS = 40;

export function useAiChat({ store, bookId, getChapterIdx, run }: UseAiChatOptions): AiChat {
  const [turns, setTurns] = useState<ChatTurn[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [busy, setBusy] = useState(false);
  const [stage, setStage] = useState<AiStage | null>(null);

  const turnsRef = useRef<ChatTurn[]>([]);
  const runningRef = useRef(false);
  const abortRef = useRef<AbortController | null>(null);
  const mountedRef = useRef(true);
  const loadedRef = useRef(false);
  // run / getChapterIdx 每次渲染都可能是新函数；用 ref 取最新的，send 等回调保持稳定。
  const runRef = useRef(run);
  runRef.current = run;
  const chapterRef = useRef(getChapterIdx);
  chapterRef.current = getChapterIdx;
  const bookRef = useRef(bookId);
  bookRef.current = bookId;

  const commit = useCallback((next: ChatTurn[]) => {
    turnsRef.current = next;
    if (mountedRef.current) setTurns(next);
  }, []);

  const patch = useCallback(
    (id: string, change: Partial<ChatTurn>) => {
      commit(turnsRef.current.map((t) => (t.id === id ? { ...t, ...change } : t)));
    },
    [commit],
  );

  const persist = useCallback(() => {
    void store.save(bookRef.current, turnsRef.current);
  }, [store]);

  // 换书（或首次挂载）时读这本书的历史对话。
  useEffect(() => {
    let cancelled = false;
    loadedRef.current = false;
    setLoaded(false);
    commit([]);
    store.load(bookId).then((saved) => {
      if (cancelled) return;
      // 加载期间不可能有新消息（send 在 loaded 前被拒），直接采用磁盘内容。
      commit(saved);
      loadedRef.current = true;
      setLoaded(true);
    });
    return () => {
      cancelled = true;
    };
  }, [store, bookId, commit]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      abortRef.current?.abort();
    };
  }, []);

  const execute = useCallback(
    async (answerId: string, kind: ChatTurnKind, question: string, history: AskHistoryTurn[]) => {
      runningRef.current = true;
      setBusy(true);
      setStage(null);
      const ctrl = new AbortController();
      abortRef.current = ctrl;

      // 流式增量先攒着，定时合并刷新——不让每个字都触发整个列表重渲染。
      let buffered = '';
      let shown = '';
      let timer: ReturnType<typeof setTimeout> | null = null;
      const flush = () => {
        timer = null;
        if (buffered === shown) return;
        shown = buffered;
        patch(answerId, { text: shown });
      };

      try {
        const res = await runRef.current({
          kind,
          question,
          history,
          signal: ctrl.signal,
          onStage: (s) => {
            if (mountedRef.current && !ctrl.signal.aborted) setStage(s);
          },
          onDelta: (delta) => {
            if (ctrl.signal.aborted) return;
            buffered += delta;
            if (!timer) timer = setTimeout(flush, FLUSH_MS);
          },
        });
        if (timer) clearTimeout(timer);
        if (ctrl.signal.aborted) {
          patch(answerId, { text: buffered, status: 'stopped' });
        } else {
          const change: Partial<ChatTurn> = { text: res.text || buffered, status: 'done' };
          if (res.coverage) change.coverage = res.coverage;
          if (res.coverage === 'partial' && res.missingChapters) change.missingChapters = res.missingChapters;
          patch(answerId, change);
        }
      } catch (e) {
        if (timer) clearTimeout(timer);
        const cancelled = ctrl.signal.aborted || (e instanceof AiError && e.kind === 'cancelled');
        if (cancelled) {
          patch(answerId, { text: buffered, status: 'stopped' });
        } else {
          // 已经显示出来的半截回答留着，读者不至于眼看着字消失。
          patch(answerId, {
            text: buffered,
            status: 'error',
            errorText: aiErrorText(e),
            needsSettings: aiErrorNeedsSettings(e) || undefined,
            // 脱敏诊断落进本地对话记录，界面上收在「详情」里。
            errorDetail: e instanceof AiError && e.detail ? e.detail : undefined,
          });
        }
      } finally {
        runningRef.current = false;
        if (abortRef.current === ctrl) abortRef.current = null;
        if (mountedRef.current) {
          setBusy(false);
          setStage(null);
        }
        persist();
      }
    },
    [patch, persist],
  );

  const send = useCallback(
    (text: string, kind: 'ask' | 'recap' = 'ask'): boolean => {
      const question = text.trim();
      if (!question || runningRef.current || !loadedRef.current) return false;
      const chapterIdx = Math.max(0, chapterRef.current());
      const now = Date.now();
      const history = kind === 'ask' ? historyForRequest(turnsRef.current, chapterIdx) : [];
      const userTurn: ChatTurn = { id: newTurnId(now), role: 'user', kind, text: question, chapterIdx, createdAt: now, status: 'done' };
      const answer: ChatTurn = { id: newTurnId(now), role: 'assistant', kind, text: '', chapterIdx, createdAt: now, status: 'streaming' };
      commit([...turnsRef.current, userTurn, answer]);
      persist(); // 问题先落盘：就算中途被杀，重开也知道问过什么
      void execute(answer.id, kind, question, history);
      return true;
    },
    [commit, execute, persist],
  );

  const backfill = useCallback((): boolean => {
    if (runningRef.current || !loadedRef.current) return false;
    const chapterIdx = Math.max(0, chapterRef.current());
    const now = Date.now();
    const notice: ChatTurn = { id: newTurnId(now), role: 'notice', kind: 'backfill', text: '', chapterIdx, createdAt: now, status: 'streaming' };
    commit([...turnsRef.current, notice]);
    void execute(notice.id, 'backfill', '', []);
    return true;
  }, [commit, execute]);

  const retry = useCallback((): boolean => {
    if (runningRef.current || !loadedRef.current) return false;
    const all = turnsRef.current;
    const last = all[all.length - 1];
    if (!last || last.role === 'user' || (last.status !== 'error' && last.status !== 'stopped')) return false;
    const chapterIdx = Math.max(0, chapterRef.current());
    let question = '';
    let history: AskHistoryTurn[] = [];
    if (last.role === 'assistant') {
      const asked = all[all.length - 2];
      if (!asked || asked.role !== 'user') return false;
      question = asked.text;
      if (last.kind === 'ask') history = historyForRequest(all, chapterIdx, asked.id);
    }
    const { errorText: _e, needsSettings: _n, errorDetail: _d, coverage: _c, missingChapters: _m, ...rest } = last;
    commit([...all.slice(0, -1), { ...rest, text: '', status: 'streaming', chapterIdx }]);
    void execute(last.id, last.kind, question, history);
    return true;
  }, [commit, execute]);

  const stop = useCallback(() => {
    abortRef.current?.abort();
  }, []);

  const clear = useCallback(() => {
    abortRef.current?.abort();
    commit([]);
    persist();
  }, [commit, persist]);

  return { turns, loaded, busy, stage, send, backfill, stop, retry, clear };
}
