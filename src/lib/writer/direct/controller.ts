/**
 * 「旧版直写」一个存档的会话：一轮一轮往下写，每轮点一个选项或自己写一句。
 *
 * 后端这套接口天生适合手机：生成在后台跑，`GET /api/direct-play/:id` 随时能拿到
 * 正在写的那一轮（连已经写出来的正文都带着）。所以实时流断了就改成 3 秒问一次，
 * 读者看到的只是字来得没那么连贯。
 */

import type { WriterApi } from '../api';
import { describeError, isConnectivityError, reasonText, toWriterError } from '../errors';
import type { SseEvent } from '../sse';
import type { DirectJob, DirectSave, DirectUserKind } from '../types';

export interface DirectLive {
  userText: string;
  kind: DirectUserKind;
  regenerate: boolean;
  phase: 'connecting' | 'thinking' | 'writing' | 'error';
  thinkingChars: number;
  content: string;
  error?: string;
  startedAt: number;
  link: 'live' | 'polling';
}

export interface DirectState {
  save: DirectSave | null;
  spentUsd: number;
  live: DirectLive | null;
  loading: boolean;
  loadError: unknown | null;
}

export interface DirectTurnPayload {
  text?: string;
  kind?: DirectUserKind;
  regenerate?: boolean;
}

export interface DirectControllerDeps {
  api: WriterApi;
  id: string;
  now?: () => number;
  pollMs?: number;
  /** 请求发出后多久还看不到后台有这一轮，才认为没送到（测试里调小）。 */
  startGraceMs?: number;
}

const FLUSH_MS = 120;
const BACKGROUND_DROP_MS = 20_000;
/** 请求发出后这么久还看不到后台有这一轮，才认为没送到。 */
const START_GRACE_MS = 20_000;

type Listener = (s: DirectState) => void;

export class DirectController {
  private state: DirectState = { save: null, spentUsd: 0, live: null, loading: true, loadError: null };
  private readonly listeners = new Set<Listener>();
  private readonly api: WriterApi;
  private readonly id: string;
  private readonly pollMs: number;
  private readonly startGraceMs: number;
  private readonly nowFn: () => number;
  private stream: AbortController | null = null;
  private gen = 0;
  private pollTimer: ReturnType<typeof setTimeout> | null = null;
  private flushTimer: ReturnType<typeof setTimeout> | null = null;
  private deltaBuf = '';
  private disposed = false;
  /** 发出这一轮之前存档的「指纹」，用来判断断线后这一轮到底写成了没有。 */
  private beforeMark = '';
  private sawJob = false;
  private lastPayload: DirectTurnPayload | null = null;

  constructor(deps: DirectControllerDeps) {
    this.api = deps.api;
    this.id = deps.id;
    this.pollMs = deps.pollMs ?? 3_000;
    this.startGraceMs = deps.startGraceMs ?? START_GRACE_MS;
    this.nowFn = deps.now ?? Date.now;
  }

  getState(): DirectState {
    return this.state;
  }

  subscribe(fn: Listener): () => void {
    this.listeners.add(fn);
    return () => {
      this.listeners.delete(fn);
    };
  }

  private set(patch: Partial<DirectState>): void {
    if (this.disposed) return;
    this.state = { ...this.state, ...patch };
    for (const fn of this.listeners) fn(this.state);
  }

  private patchLive(patch: Partial<DirectLive>): void {
    if (this.state.live) this.set({ live: { ...this.state.live, ...patch } });
  }

  get busy(): boolean {
    return !!this.state.live && this.state.live.phase !== 'error';
  }

  /** 进入：读存档；后台正好有一轮在写就接着显示。 */
  async open(): Promise<void> {
    try {
      const job = await this.load();
      if (job) this.adoptJob(job);
      this.set({ loading: false, loadError: null });
    } catch (e) {
      this.set({ loading: false, loadError: toWriterError(e) });
    }
  }

  /** 重新读一次（下拉刷新 / 加载失败后重试）。 */
  async reload(): Promise<void> {
    if (this.busy) return;
    this.set({ loading: !this.state.save, loadError: null });
    await this.open();
  }

  dispose(): void {
    this.disposed = true;
    this.gen += 1;
    this.stream?.abort();
    this.stream = null;
    if (this.pollTimer) clearTimeout(this.pollTimer);
    if (this.flushTimer) clearTimeout(this.flushTimer);
    this.listeners.clear();
  }

  onForeground(awayMs: number): void {
    if (this.disposed) return;
    if (this.stream) {
      if (awayMs < BACKGROUND_DROP_MS) return;
      this.dropStream();
      this.startPolling(0);
    } else if (this.busy) {
      this.startPolling(0);
    } else if (awayMs > 3_000 && !this.state.live) {
      void this.load().then((job) => job && this.adoptJob(job)).catch(() => {});
    }
  }

  private async load(): Promise<DirectJob | null> {
    const d = await this.api.directGet(this.id);
    if (this.disposed) return null;
    this.set({ save: d.save, spentUsd: d.spentUsd ?? 0 });
    return d.job ?? null;
  }

  private mark(save: DirectSave | null): string {
    const turns = save?.turns ?? [];
    return `${turns.length}:${turns[turns.length - 1]?.id ?? ''}`;
  }

  /** 发一轮：点了选项、自己写了一句、开局，或者重写上一轮。 */
  send(payload: DirectTurnPayload, userText: string): void {
    if (this.busy || !this.state.save) return;
    this.dropStream();
    this.lastPayload = payload;
    this.beforeMark = this.mark(this.state.save);
    this.sawJob = false;
    this.set({
      live: {
        userText,
        kind: payload.kind ?? 'custom',
        regenerate: !!payload.regenerate,
        phase: 'connecting',
        thinkingChars: 0,
        content: '',
        startedAt: this.nowFn(),
        link: 'live',
      },
    });
    void this.runStream(payload);
  }

  /** 失败后原样再发一次。 */
  retry(): void {
    const live = this.state.live;
    if (!live || live.phase !== 'error') return;
    const payload = this.lastPayload ?? (live.regenerate ? { regenerate: true } : { text: live.userText, kind: live.kind });
    this.set({ live: null });
    this.send(payload, live.userText);
  }

  /** 失败后先不写了。 */
  dismissError(): void {
    if (this.state.live?.phase === 'error') {
      this.set({ live: null });
      void this.load().catch(() => {});
    }
  }

  private dropStream(): void {
    this.flush();
    this.gen += 1;
    this.stream?.abort();
    this.stream = null;
  }

  private async runStream(payload: DirectTurnPayload): Promise<void> {
    const gen = ++this.gen;
    const ac = new AbortController();
    this.stream = ac;
    let finished = false;

    const onEvent = (ev: SseEvent) => {
      if (gen !== this.gen || finished) return;
      const d = (ev.data ?? {}) as { type?: string; chars?: number; delta?: string; message?: string };
      if (d.type === 'thinking') {
        this.sawJob = true;
        this.patchLive({ phase: 'thinking', thinkingChars: Number(d.chars) || 0 });
      } else if (d.type === 'content' && d.delta) {
        this.sawJob = true;
        this.deltaBuf += d.delta;
        if (!this.flushTimer) this.flushTimer = setTimeout(() => this.flush(), FLUSH_MS);
      } else if (d.type === 'done') {
        finished = true;
        this.stream = null;
        this.flush();
        void this.finishTurn();
      } else if (d.type === 'error') {
        finished = true;
        this.stream = null;
        this.flush();
        this.patchLive({ phase: 'error', error: reasonText(d.message, '后台没说原因。') });
      }
    };

    try {
      await this.api.directTurn(this.id, payload, { onEvent, signal: ac.signal });
      if (gen !== this.gen || finished) return;
      this.stream = null;
      this.flush();
      this.startPolling(300); // 流结束了却没说写完：问后台
    } catch (e) {
      if (gen !== this.gen || finished) return;
      this.stream = null;
      this.flush();
      const err = toWriterError(e);
      if (err.kind === 'aborted') return;
      if (isConnectivityError(err) || err.kind === 'busy') {
        // 断线：后台可能还在写；409：这一档本来就在生成。都转去看后台
        if (err.kind === 'busy') this.sawJob = true;
        this.startPolling(err.kind === 'busy' ? 0 : Math.min(1_200, this.pollMs));
        return;
      }
      const copy = describeError(err);
      this.patchLive({ phase: 'error', error: err.kind === 'server' ? reasonText(err.detail, '后台没说原因。') : `${copy.title}。${copy.hint}` });
    }
  }

  private flush(): void {
    if (this.flushTimer) {
      clearTimeout(this.flushTimer);
      this.flushTimer = null;
    }
    if (!this.deltaBuf) return;
    const live = this.state.live;
    if (live) this.set({ live: { ...live, phase: 'writing', content: live.content + this.deltaBuf } });
    this.deltaBuf = '';
  }

  private async finishTurn(): Promise<void> {
    try {
      await this.load();
    } catch {
      // 写完了但读不回来：转轮询，连上了自然会显示
      this.startPolling(this.pollMs);
      return;
    }
    this.set({ live: null });
  }

  private startPolling(delay: number): void {
    if (this.disposed) return;
    this.patchLive({ link: 'polling' });
    if (this.pollTimer) clearTimeout(this.pollTimer);
    this.pollTimer = setTimeout(() => {
      this.pollTimer = null;
      void this.pollTick();
    }, delay);
  }

  private adoptJob(job: DirectJob): void {
    this.sawJob = true;
    const base = {
      userText: job.userText,
      kind: job.userKind ?? this.state.live?.kind ?? 'custom',
      regenerate: !!job.regenerate,
      startedAt: job.startedAt ?? this.state.live?.startedAt ?? this.nowFn(),
      link: 'polling' as const,
    };
    if (job.phase === 'error') {
      this.set({ live: { ...base, phase: 'error', thinkingChars: 0, content: '', error: reasonText(job.error, '后台没说原因。') } });
      return;
    }
    this.set({
      live: { ...base, phase: job.phase, thinkingChars: job.thinkingChars ?? 0, content: job.content ?? '' },
    });
    this.startPolling(this.pollMs);
  }

  private async pollTick(): Promise<void> {
    if (this.disposed || this.stream) return;
    let job: DirectJob | null;
    try {
      job = await this.load();
    } catch {
      this.startPolling(this.pollMs * 2); // 连不上：慢一点再问
      return;
    }
    if (this.disposed || this.stream) return;
    if (job) {
      this.adoptJob(job);
      return;
    }
    // 后台没有在写的了：要么写完了，要么请求根本没送到
    const live = this.state.live;
    if (!live || live.phase === 'error') return;
    const landed = this.sawJob || this.mark(this.state.save) !== this.beforeMark;
    if (landed) {
      this.set({ live: null });
    } else if (this.nowFn() - live.startedAt < this.startGraceMs) {
      // 请求可能只是还在路上、后台还没登记：先别下结论，再问几次
      this.startPolling(this.pollMs);
    } else {
      this.set({ live: { ...live, phase: 'error', error: '这一轮好像没有送到电脑上。' } });
    }
  }
}
