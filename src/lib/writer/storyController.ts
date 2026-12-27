/**
 * 一个存档的「写作会话」：发起生成、接实时进度、断线后改成隔几秒问一次、
 * 回到前台重新对账。界面只订阅 `StoryState`，不直接碰网络。
 *
 * 两条原则：
 *  1. 后台的生成不会因为手机断线而停。所以任何时候丢了连接，都不重发请求，
 *     而是去问后台「现在到哪了」（见 story.ts 的 reconcile）。
 *  2. 唯一会自动重发的是「点头之后接着出卡」：这个请求后端做了防重
 *     （同一轮已经在跑就回 409），重发只会重新接上进度，不会重复写入。
 */

import type { WriterApi } from './api';
import type { WriterCache } from './cache';
import { WriterError, cleanServerMessage, describeError, isConnectivityError, reasonText, toWriterError } from './errors';
import type { WriterMemory } from './memory';
import { buildStartBody, normalizeOptions, type ChapterIntent } from './options';
import type { SseEvent } from './sse';
import {
  draftAlreadySaved,
  draftFromApproval,
  initialStoryState,
  liveTextCursor,
  mergeLiveText,
  pickRunForOptionRecovery,
  reconcile,
  stageFromSteps,
  stageOfStep,
  REVISE_MAX_MS,
  type Banner,
  type Draft,
  type RunMemo,
  type StageId,
  type StoryPhase,
  type StoryState,
} from './story';
import { extractOptionsFromRun } from './options';
import type {
  ActionOption,
  AwaitingApproval,
  AwaitingArcReview,
  AwaitingDirectorApproval,
  Chapter,
  DataContext,
  LiveRun,
  ProgressEvent,
  WorkflowStep,
} from './types';

export interface StoryControllerDeps {
  api: WriterApi;
  memory: WriterMemory;
  /** 本地缓存：进存档先显示上次的章节，后台再核对。不给就不缓存。 */
  cache?: WriterCache;
  ctx: DataContext;
  names?: { novelName: string; sessionName: string };
  now?: () => number;
  /** 轮询间隔（测试里调小）。 */
  pollMs?: number;
}

const DEFAULT_POLL_MS = 4_000;
/** 流断了、正文还在往下长时，隔这么久问一次（每次只取新写的几十上百字）。 */
const LIVE_TEXT_POLL_MS = 2_000;
const FLUSH_MS = 120;
/** 流断了之后，最多自动重新接上「出卡」这么多次。 */
const MAX_REATTACH = 3;
/** 离开前台超过这么久，回来时直接放弃旧连接、改为对账。 */
const BACKGROUND_DROP_MS = 20_000;
/** 轮询连着这么多次连不上，就告诉读者「现在连不上电脑」。 */
const UNREACHABLE_AFTER = 3;
/** 连不上时轮询间隔最长拉到这么久。 */
const MAX_POLL_BACKOFF_MS = 20_000;
/** 「出卡」一直没结果的最长等待。 */
const ADVANCE_MAX_MS = 30 * 60_000;
/** 显示着缓存、却一直核对不上时，自动再试的间隔（逐次加长，最长这么久）。 */
const VERIFY_RETRY_MS = 5_000;
const MAX_VERIFY_RETRY_MS = 30_000;

type Listener = (s: StoryState) => void;

export class StoryController {
  private state: StoryState;
  private readonly listeners = new Set<Listener>();
  private readonly api: WriterApi;
  private readonly memory: WriterMemory;
  private readonly cache?: WriterCache;
  private readonly ctx: DataContext;
  private readonly pollMs: number;
  private readonly nowFn: () => number;

  private memo: RunMemo | null = null;
  private steps: WorkflowStep[] = [];
  private stream: AbortController | null = null;
  private streamGen = 0;
  private syncSeq = 0;
  private pollTimer: ReturnType<typeof setTimeout> | null = null;
  private verifyTimer: ReturnType<typeof setTimeout> | null = null;
  private verifyFailures = 0;
  private flushTimer: ReturnType<typeof setTimeout> | null = null;
  private deltaBuf = '';
  private thinkBuf = 0;
  private reattachCount = 0;
  private pollFailures = 0;
  private bannerFromSync = false;
  private disposed = false;

  constructor(deps: StoryControllerDeps) {
    this.api = deps.api;
    this.memory = deps.memory;
    this.cache = deps.cache;
    this.ctx = deps.ctx;
    this.pollMs = deps.pollMs ?? DEFAULT_POLL_MS;
    this.nowFn = deps.now ?? Date.now;
    this.state = initialStoryState(deps.ctx);
    this.names = deps.names;
  }

  private readonly names?: { novelName: string; sessionName: string };

  // ── 订阅 ────────────────────────────────────────────────────────────────
  getState(): StoryState {
    return this.state;
  }

  subscribe(fn: Listener): () => void {
    this.listeners.add(fn);
    return () => {
      this.listeners.delete(fn);
    };
  }

  private set(patch: Partial<StoryState>): void {
    if (this.disposed) return;
    this.state = { ...this.state, ...patch };
    for (const fn of this.listeners) fn(this.state);
  }

  private now(): number {
    return this.nowFn();
  }

  private get streaming(): boolean {
    return this.stream !== null;
  }

  // ── 生命周期 ────────────────────────────────────────────────────────────
  /** 进入存档：读本地记忆，然后和后台对账。 */
  async open(): Promise<void> {
    await this.memory.ready();
    const mem = this.memory.getSave(this.ctx);
    this.memo = mem?.memo ?? null;
    this.memory.patchSave(this.ctx, {
      openedAt: this.now(),
      ...(this.names?.novelName ? { novelName: this.names.novelName } : {}),
      ...(this.names?.sessionName ? { sessionName: this.names.sessionName } : {}),
    });
    this.set({ intent: mem?.intent ?? null, runStartedAt: this.memo?.startedAt ?? null });
    await this.showCached();
    await this.sync();
  }

  /** 先把上次缓存的章节（和当时的行动卡）显示出来；核对完之前标成 verifying。 */
  private async showCached(): Promise<void> {
    if (!this.cache) return;
    let snap: Awaited<ReturnType<WriterCache['getStory']>> = null;
    try {
      snap = await this.cache.getStory(this.ctx.novelId, this.ctx.sessionId);
    } catch {
      return;
    }
    if (!snap || this.disposed || this.state.phase.kind !== 'loading' || this.state.chapters.length > 0) return;
    if (snap.chapters.length === 0 && !snap.phase) return;
    // 本地记着有一轮在跑：缓存里的「等选卡」肯定过时了，只显示章节
    const phase: StoryPhase = this.memo ? { kind: 'loading' } : (snap.phase ?? { kind: 'loading' });
    this.set({ chapters: snap.chapters, phase, verifying: true });
  }

  /** 把现在的章节和稳定状态记进缓存，下次进来秒开。 */
  private persistSnapshot(): void {
    if (!this.cache || this.disposed) return;
    const { chapters, phase } = this.state;
    const p =
      phase.kind === 'choose' ? { kind: 'choose' as const, options: phase.options } : phase.kind === 'opening' ? { kind: 'opening' as const } : null;
    void this.cache.setStory(this.ctx.novelId, this.ctx.sessionId, { chapters, phase: p }).catch(() => {});
  }

  /** 离开存档：断开连接、停掉定时器。后台的生成不受影响，下次进来会对上。 */
  dispose(): void {
    this.flushDeltas();
    this.disposed = true;
    this.streamGen += 1;
    this.stream?.abort();
    this.stream = null;
    this.stopPolling();
    this.stopVerifyRetry();
    if (this.flushTimer) clearTimeout(this.flushTimer);
    this.listeners.clear();
    void this.memory.flush();
  }

  /** App 从后台回到前台。awayMs = 离开了多久。 */
  onForeground(awayMs: number): void {
    if (this.disposed) return;
    // 在后台时系统会掐网络，那段时间的失败不算数：重新开始数，不带着「连不上」回来
    if (awayMs > 0) {
      this.pollFailures = 0;
      if (this.state.unreachable) this.set({ unreachable: false, linkError: null });
    }
    if (this.streaming) {
      if (awayMs < BACKGROUND_DROP_MS) return; // 短暂切走，连接多半还在
      // 系统多半已经把连接掐了，但不一定通知我们：主动放弃，改成对账
      this.dropStream();
      this.toPolling(0);
      return;
    }
    const k = this.state.phase.kind;
    if (k === 'writing' || k === 'advancing') this.schedulePoll(0);
    else if (awayMs > 3_000 || this.state.loadError) void this.sync({ quiet: !this.state.loadError });
  }

  // ── 对账 ────────────────────────────────────────────────────────────────
  /** 从后台取最新状态。quiet = 失败了不打扰（轮询、自动刷新用）。 */
  async sync(opts: { quiet?: boolean } = {}): Promise<void> {
    if (this.disposed || this.streaming) return;
    const seq = ++this.syncSeq;
    const stale = () => this.disposed || seq !== this.syncSeq || this.streaming;
    if (!opts.quiet) {
      this.stopVerifyRetry(); // 读者手动再试：排着的自动重试不用了
      this.set({ syncing: true });
    }
    try {
      const [chapters, pending, live] = await Promise.all([
        this.api.listChapters(this.ctx),
        this.api.getPending(this.ctx),
        this.api.getLive(this.ctx, this.liveCursor()),
      ]);
      if (stale()) return;
      this.pollFailures = 0;
      this.verifyFailures = 0;
      this.stopVerifyRetry();
      if (this.state.unreachable) this.set({ unreachable: false, linkError: null });
      const input = {
        ctx: this.ctx,
        snapshot: { chapters, pending, live } as Parameters<typeof reconcile>[0]['snapshot'],
        memo: this.memo,
        hasIntent: !!this.state.intent,
        now: this.now(),
      };
      let r = reconcile(input);
      if (r.needLatestRun) {
        const latestRun = await this.api.getLatestRun(this.ctx);
        if (stale()) return;
        input.snapshot = { ...input.snapshot, latestRun };
        r = reconcile(input);
      }

      // 润色等太久：不再等，回到原稿
      if (r.phase.kind === 'writing' && r.phase.revising && this.memo && this.now() - this.memo.startedAt > REVISE_MAX_MS) {
        this.setMemo(null);
        r = reconcile({ ...input, memo: null });
        this.applyReconciled(r.phase, r.draft, chapters, {
          banner: { tone: 'error', title: '润色没成功', hint: '稿子还是原来那一版，可以再试一次。' },
        });
      } else {
        if (r.clearMemo) this.setMemo(null);
        if (r.clearIntent) this.setIntent(null);
        // 「连不上」的提示在重新连上之后就该消失；别的提示（比如出卡失败的原因）留着
        const clearBanner = this.bannerFromSync;
        this.bannerFromSync = false;
        // 「出卡」等了太久还没结果：停止自动等待，让读者自己决定
        if (r.phase.kind === 'advancing' && this.memo && this.now() - this.memo.startedAt > ADVANCE_MAX_MS) {
          this.setMemo(null);
          const again = reconcile({ ...input, memo: null });
          this.applyReconciled(again.phase, again.draft, chapters, {
            banner: { tone: 'error', title: '行动卡迟迟没出来', hint: '可以再试一次。' },
          });
        } else {
          const lr = this.withLiveText(r.phase, r.draft, live);
          this.applyReconciled(lr.phase, lr.draft, chapters, clearBanner ? { banner: null } : {}, lr.grew ? this.livePollMs : undefined);
        }
      }

      if (this.state.phase.kind === 'choose' && this.state.phase.options.length === 0 && chapters.length > 0) {
        await this.recoverOptions(seq, chapters);
      }
      this.persistSnapshot();
    } catch (e) {
      if (stale()) return;
      const err = toWriterError(e);
      if (err.kind === 'aborted') return;
      if (this.state.phase.kind === 'loading' || this.state.verifying) {
        // 还没对上账：有缓存的内容照常显示，出错只占一行；没缓存才整页报错。
        // 连接类的错过一会儿自动再试；存档没了、服务报错这类不会自己好的，只留手动「再试一次」
        this.set({ loadError: err });
        if (isConnectivityError(err)) this.scheduleVerifyRetry();
      } else if (!opts.quiet) {
        const copy = describeError(err);
        this.bannerFromSync = true;
        this.set({ banner: { tone: 'error', title: copy.title, hint: copy.hint } });
      }
      // 轮询中连不上：保持原状态，稍后再问；连着几次都不通就明说，不能一直「还在写」
      const k = this.state.phase.kind;
      if (k === 'writing' || k === 'advancing') {
        this.pollFailures += 1;
        if (this.pollFailures >= UNREACHABLE_AFTER) this.set({ unreachable: true, linkError: err });
        this.schedulePoll(Math.min(this.pollMs * 2 * Math.max(1, this.pollFailures), MAX_POLL_BACKOFF_MS));
      }
    } finally {
      // 不管这次是不是 quiet：之前一次非 quiet 的对账被它顶掉（作废）时，syncing 要由最后这一次复位
      if (!this.disposed && seq === this.syncSeq && this.state.syncing) this.set({ syncing: false });
    }
  }

  /** 问 live 时带上的位置（手上这一轮已经有的正文）。 */
  private liveCursor(): { from: number; tail: string } {
    return liveTextCursor(this.state.draft, this.state.phase.kind === 'writing');
  }

  /** 正文在长的时候问得勤一点（隔 2 秒），读者看到的是一段一段往下长，而不是隔 4 秒跳一大截。 */
  private get livePollMs(): number {
    return Math.min(this.pollMs, LIVE_TEXT_POLL_MS);
  }

  /**
   * 流断了以后，把电脑端回的正在写的正文并进草稿（见 story.ts 的 mergeLiveText）。
   * 顺手记下电脑端支不支持（旧版没有 liveText 这个键）。grew = 这次有新字。
   */
  private withLiveText(phase: StoryPhase, reconciled: Draft | null, live: LiveRun | null): { phase: StoryPhase; draft: Draft | null; grew: boolean } {
    if (live && typeof live === 'object') {
      const supported = 'liveText' in live;
      if (this.state.liveTextSupported !== supported) this.set({ liveTextSupported: supported });
    }
    const lt = live?.liveText;
    if (phase.kind !== 'writing' || !lt) return { phase, draft: reconciled, grew: false };
    // 润色时只认这一轮的（电脑端在没有 live_run 时也会回正文，用 runId 再核对一次）
    if (phase.revising && this.memo?.kind === 'revising' && this.memo.runId && lt.runId !== this.memo.runId) return { phase, draft: reconciled, grew: false };
    // 手上已经在显示这一轮的正文就接着它；不然从后台给的起点（润色时带着章号、标题）开始
    const current = this.state.phase.kind === 'writing' && this.state.draft?.text ? this.state.draft : null;
    const base = current ?? reconciled;
    const merged = mergeLiveText(base, lt);
    if (!merged) return { phase, draft: base, grew: false };
    const grew = merged.text !== (base?.text ?? '');
    let stage = phase.stage;
    if (merged.text && stage === 'prepare') stage = 'write';
    if (lt.writerDone && stage === 'write') stage = 'check';
    return { phase: stage === phase.stage ? phase : { ...phase, stage }, draft: merged, grew };
  }

  private applyReconciled(phase: StoryPhase, draft: Draft | null, chapters: Chapter[], extra: Partial<StoryState> = {}, pollDelay?: number): void {
    let nextDraft = draft;
    // 流里已经收到的正文，比轮询能给的（没有）更完整：保留
    if (phase.kind === 'writing' && !phase.revising && !draft?.text && this.state.draft?.text) nextDraft = this.state.draft;
    if (draftAlreadySaved(nextDraft, chapters)) nextDraft = null;
    this.set({
      phase,
      draft: nextDraft,
      chapters,
      loadError: null,
      verifying: false,
      runStartedAt: this.memo?.startedAt ?? (phase.kind === 'writing' || phase.kind === 'advancing' ? this.state.runStartedAt : null),
      ...extra,
    });
    this.rememberHints();
    if (phase.kind === 'writing' || phase.kind === 'advancing') this.schedulePoll(pollDelay ?? this.pollMs);
    else this.stopPolling();
  }

  /** 最新一轮没有可用的行动卡时，翻运行记录找最近一批还对得上的。 */
  private async recoverOptions(seq: number, chapters: Chapter[]): Promise<void> {
    try {
      const runs = await this.api.listRuns(this.ctx);
      const runId = pickRunForOptionRecovery(runs, chapters);
      if (!runId) return;
      const run = await this.api.getRun(this.ctx, runId);
      if (this.disposed || seq !== this.syncSeq || this.state.phase.kind !== 'choose') return;
      const options = extractOptionsFromRun(run);
      if (options.length > 0) this.set({ phase: { kind: 'choose', options } });
      this.persistSnapshot();
    } catch {
      /* 找不回来就让读者「换一批」或自己写 */
    }
  }

  // ── 轮询 ────────────────────────────────────────────────────────────────
  private schedulePoll(delay: number): void {
    if (this.disposed) return;
    this.stopPolling();
    this.pollTimer = setTimeout(() => {
      this.pollTimer = null;
      void this.pollTick();
    }, delay);
  }

  private stopPolling(): void {
    if (this.pollTimer) clearTimeout(this.pollTimer);
    this.pollTimer = null;
  }

  private scheduleVerifyRetry(): void {
    if (this.disposed) return;
    this.stopVerifyRetry();
    this.verifyFailures += 1;
    const delay = Math.min(VERIFY_RETRY_MS * 2 ** (this.verifyFailures - 1), MAX_VERIFY_RETRY_MS);
    this.verifyTimer = setTimeout(() => {
      this.verifyTimer = null;
      void this.sync({ quiet: true });
    }, delay);
  }

  private stopVerifyRetry(): void {
    if (this.verifyTimer) clearTimeout(this.verifyTimer);
    this.verifyTimer = null;
  }

  private async pollTick(): Promise<void> {
    if (this.disposed || this.streaming) return;
    const phase = this.state.phase;
    if (phase.kind === 'advancing') {
      await this.advancingTick(phase.runId);
    } else if (phase.kind === 'writing') {
      await this.pollWriting();
    }
  }

  /**
   * 写章期间（流断了、改成隔几秒问一次）：只问进度（待审记录 + 进行中的步骤，各几百字节），
   * 不每次取整份章节（最大一百多 KB，隧道 + 蜂窝数据上费流量）。还在写就只更新进度；
   * 状态一变（写完待审、失败、被别处收尾……）再走一次完整对账，把章节取回来。
   */
  private async pollWriting(): Promise<void> {
    const seq = ++this.syncSeq;
    const stale = () => this.disposed || seq !== this.syncSeq || this.streaming;
    let stillWriting = false;
    try {
      const [pending, live] = await Promise.all([this.api.getPending(this.ctx), this.api.getLive(this.ctx, this.liveCursor())]);
      if (stale()) return;
      this.pollFailures = 0;
      if (this.state.unreachable) this.set({ unreachable: false, linkError: null });
      const r = reconcile({
        ctx: this.ctx,
        snapshot: { chapters: this.state.chapters, pending, live } as Parameters<typeof reconcile>[0]['snapshot'],
        memo: this.memo,
        hasIntent: !!this.state.intent,
        now: this.now(),
      });
      const tooLong = r.phase.kind === 'writing' && r.phase.revising && !!this.memo && this.now() - this.memo.startedAt > REVISE_MAX_MS;
      stillWriting = r.phase.kind === 'writing' && !r.needLatestRun && !r.clearMemo && !r.clearIntent && !tooLong;
      if (stillWriting) {
        const clearBanner = this.bannerFromSync;
        this.bannerFromSync = false;
        // 流断了以后正文靠这里接着往下长（新版电脑端的 live 接口带正在写的正文）
        const lr = this.withLiveText(r.phase, r.draft, live);
        // 它顶掉了一次手动刷新时，「正在刷新」要由这里复位（和 sync 的 finally 一样）
        this.applyReconciled(
          lr.phase,
          lr.draft,
          this.state.chapters,
          { ...(clearBanner ? { banner: null } : {}), ...(this.state.syncing ? { syncing: false } : {}) },
          lr.grew ? this.livePollMs : undefined,
        );
        return;
      }
    } catch (e) {
      if (stale()) return;
      const err = toWriterError(e);
      if (err.kind === 'aborted') return;
      // 和完整对账同一套：连不上就保持原状、拉长间隔再问；连着几次都不通才明说
      this.pollFailures += 1;
      if (this.pollFailures >= UNREACHABLE_AFTER) this.set({ unreachable: true, linkError: err });
      this.schedulePoll(Math.min(this.pollMs * 2 * Math.max(1, this.pollFailures), MAX_POLL_BACKOFF_MS));
      return;
    }
    if (!stale()) await this.sync({ quiet: true });
  }

  /** 「出卡」阶段丢了连接：先看待审记录还在不在；还在就试着重新接上。 */
  private async advancingTick(runId: string): Promise<void> {
    try {
      const pending = await this.api.getPending(this.ctx);
      if (this.disposed || this.streaming) return;
      const still = pending.awaitingApproval?.runId === runId;
      if (still && this.reattachCount < MAX_REATTACH) {
        this.reattachCount += 1;
        void this.runAdvanceStream(runId, true);
        return;
      }
    } catch {
      /* 连不上：走下面的 sync，它会安排下一次 */
    }
    await this.sync({ quiet: true });
  }

  private toPolling(delay = Math.min(1_500, this.pollMs)): void {
    const phase = this.state.phase;
    if (phase.kind === 'writing' || phase.kind === 'advancing') {
      this.set({ phase: { ...phase, link: 'polling' } });
      this.schedulePoll(delay);
    }
  }

  private dropStream(): void {
    this.flushDeltas();
    this.syncSeq += 1; // 在飞的对账结果作废：它看到的是发起这一轮之前的后台
    if (this.state.syncing) this.set({ syncing: false });
    this.streamGen += 1;
    this.stream?.abort();
    this.stream = null;
  }

  // ── 本地记忆 ────────────────────────────────────────────────────────────
  private setMemo(memo: RunMemo | null): void {
    this.memo = memo;
    this.memory.patchSave(this.ctx, { memo });
  }

  private setIntent(intent: ChapterIntent | null): void {
    this.memory.patchSave(this.ctx, { intent });
    this.set({ intent });
  }

  private rememberHints(): void {
    const { chapters, phase } = this.state;
    const last = chapters[chapters.length - 1];
    const k = phase.kind;
    this.memory.patchSave(this.ctx, {
      chapterCount: chapters.length,
      lastTitle: last?.title ?? '',
      status:
        k === 'writing' || k === 'advancing'
          ? 'writing'
          : k === 'review' || k === 'plan' || k === 'arcs'
            ? 'review'
            : k === 'choose'
              ? 'choose'
              : k === 'opening'
                ? 'opening'
                : k === 'failed'
                  ? 'failed'
                  : null,
    });
  }

  // ── 读者的动作 ──────────────────────────────────────────────────────────
  /** 写一章：点了行动卡 / 自己写 / 顺着写 / 开篇。 */
  start(intent: ChapterIntent): void {
    const k = this.state.phase.kind;
    if (k !== 'choose' && k !== 'opening' && k !== 'failed') return;
    if (this.state.verifying) return; // 显示的是缓存，还没和电脑核对过
    this.dropStream();
    this.stopPolling();
    const now = this.now();
    this.steps = [];
    this.setMemo({ kind: 'writing', runId: null, startedAt: now });
    this.memory.patchSave(this.ctx, { intent, activeAt: now });
    this.set({
      phase: { kind: 'writing', stage: 'prepare', link: 'connecting', revising: false },
      draft: { text: '', thinkingChars: 0 },
      intent,
      banner: null,
      runStartedAt: now,
    });
    this.rememberHints();
    void this.runWriteStream((h) => this.api.startChapter(buildStartBody(this.ctx, intent), h));
  }

  /** 失败后原样再来一次。 */
  retry(): void {
    if (this.state.phase.kind === 'failed' && this.state.intent) this.start(this.state.intent);
  }

  /** 满意这一章：记事、出行动卡。 */
  approve(): void {
    const phase = this.state.phase;
    if (phase.kind !== 'review' || phase.stale) return;
    const runId = phase.approval.runId;
    const now = this.now();
    this.dropStream();
    this.stopPolling();
    this.steps = [];
    this.reattachCount = 0;
    this.setMemo({ kind: 'advancing', runId, startedAt: now });
    this.set({
      phase: { kind: 'advancing', stage: phase.approval.phase2Applied ? 'cards' : 'memory', link: 'connecting', runId },
      banner: null,
      runStartedAt: now,
    });
    this.rememberHints();
    void this.runAdvanceStream(runId, false);
  }

  /** 不满意：带着意见让它重写这一章。 */
  revise(instructions: string): void {
    const phase = this.state.phase;
    if (phase.kind !== 'review' || phase.stale || phase.approval.phase2Applied) return;
    const { runId, chapter_number, chapter_title } = phase.approval;
    const now = this.now();
    this.dropStream();
    this.stopPolling();
    this.steps = [];
    this.setMemo({ kind: 'revising', runId, startedAt: now });
    this.set({
      phase: { kind: 'writing', stage: 'write', link: 'connecting', revising: true },
      draft: { text: '', number: chapter_number, title: chapter_title, thinkingChars: 0 },
      banner: null,
      runStartedAt: now,
    });
    this.rememberHints();
    void this.runWriteStream((h) => this.api.revise(runId, instructions, h));
  }

  /** 丢掉待确认的这一章（或计划）。 */
  async discard(): Promise<void> {
    const phase = this.state.phase;
    const target =
      phase.kind === 'review'
        ? { runId: phase.approval.runId, type: 'critic' as const }
        : phase.kind === 'plan'
          ? { runId: phase.approval.runId, type: 'director' as const }
          : null;
    if (!target || this.state.busy) return;
    this.set({ busy: true, banner: null });
    try {
      await this.api.discardPending(target.runId, target.type);
      this.setMemo(null);
      this.set({ draft: null });
    } catch (e) {
      const err = toWriterError(e);
      if (err.kind !== 'not-found') this.set({ banner: bannerFromError(err) });
    } finally {
      this.set({ busy: false });
    }
    await this.sync({ quiet: true });
  }

  /** 放弃正在跑的这一轮，回到上一批行动卡。 */
  async abandon(): Promise<void> {
    if (this.state.busy) return;
    this.dropStream();
    this.stopPolling();
    this.set({ busy: true, banner: null });
    try {
      const r = await this.api.resetSession(this.ctx);
      this.setMemo(null);
      this.setIntent(null);
      const options = normalizeOptions(r.recoveredOptions);
      this.set({
        draft: null,
        phase: this.state.chapters.length === 0 && options.length === 0 ? { kind: 'opening' } : { kind: 'choose', options },
        runStartedAt: null,
      });
      this.rememberHints();
    } catch (e) {
      this.set({ banner: bannerFromError(e) });
    } finally {
      this.set({ busy: false });
    }
    await this.sync({ quiet: true });
  }

  /** 换一批行动卡。hint = 读者想往哪个方向。 */
  async regenerate(hint: string): Promise<void> {
    const phase = this.state.phase;
    if (phase.kind !== 'choose' || this.state.regenerating || this.state.verifying) return;
    const pov = phase.options.find((o) => o.pov_character)?.pov_character ?? '';
    this.set({ regenerating: true, banner: null });
    try {
      const options = normalizeOptions(await this.api.regenerateOptions(this.ctx, phase.options, hint.trim(), pov));
      if (this.state.phase.kind === 'choose') {
        if (options.length > 0) this.set({ phase: { kind: 'choose', options } });
        else this.set({ banner: { tone: 'error', title: '这一批没出成', hint: '可以再试一次，或者自己写一句。' } });
      }
    } catch (e) {
      const err = toWriterError(e);
      if (isConnectivityError(err)) {
        // 请求可能已经送到：后台出完会写进运行记录，对一次账就能拿到
        this.set({ banner: { tone: 'info', title: '连接断了一下', hint: '新的一批如果已经出好，刷新就能看到。' } });
        this.set({ regenerating: false });
        await this.sync({ quiet: true });
        return;
      }
      this.set({ banner: bannerFromError(err, '这一批没出成') });
    } finally {
      this.set({ regenerating: false });
    }
  }

  /** 按后台给的计划写（开了「先看计划」的书）。 */
  approvePlan(): void {
    const phase = this.state.phase;
    if (phase.kind !== 'plan') return;
    const { runId, plan } = phase.approval;
    const now = this.now();
    this.steps = [];
    this.setMemo({ kind: 'writing', runId, startedAt: now });
    this.set({
      phase: { kind: 'writing', stage: 'write', link: 'connecting', revising: false },
      draft: { text: '', number: plan.chapter_number, title: plan.chapter_title, thinkingChars: 0 },
      banner: null,
      runStartedAt: now,
    });
    void this.runWriteStream((h) => this.api.approvePlan(runId, plan, h));
  }

  /** 接受后台对剧情线的更新，接着出卡（开了剧情线的书）。 */
  confirmArcs(): void {
    const phase = this.state.phase;
    if (phase.kind !== 'arcs') return;
    const { runId, arc_updates } = phase.review;
    const now = this.now();
    this.steps = [];
    this.reattachCount = MAX_REATTACH; // 这个请求后端没有防重，断了不自动重发
    this.setMemo(null);
    this.set({ phase: { kind: 'advancing', stage: 'cards', link: 'connecting', runId }, banner: null, runStartedAt: now });
    void this.runAdvanceStream(runId, false, (h) => this.api.confirmArcs(runId, arc_updates, h));
  }

  dismissBanner(): void {
    if (this.state.banner) this.set({ banner: null });
  }

  // ── 流：写正文（到审读结束） ────────────────────────────────────────────
  private async runWriteStream(
    launch: (h: { onEvent: (ev: SseEvent) => void; signal: AbortSignal }) => Promise<void>,
  ): Promise<void> {
    const gen = ++this.streamGen;
    const ac = new AbortController();
    this.stream = ac;
    let terminal = false;
    let stepError = '';

    const finish = (apply: () => void) => {
      terminal = true;
      this.flushDeltas();
      this.stream = null;
      apply();
      this.rememberHints();
    };

    const onEvent = (ev: SseEvent) => {
      if (gen !== this.streamGen || terminal) return;
      const data = (ev.data ?? {}) as Record<string, unknown>;
      switch (ev.event) {
        case 'progress': {
          const p = data as ProgressEvent;
          this.noteRunId(p.runId);
          if (p.step === 'error' || p.status === 'failed') stepError = cleanServerMessage(p.error ?? p.detail ?? '');
          this.handleWriteProgress(p);
          break;
        }
        case 'awaiting_approval': {
          const approval = { ...(data as unknown as AwaitingApproval), _pendingCtx: this.ctx };
          finish(() => {
            this.setMemo(null);
            const draft = draftFromApproval(approval);
            this.set({
              phase: { kind: 'review', approval, stale: !(approval.chapter_text ?? '').trim() },
              draft: draft.text ? draft : this.state.draft,
            });
          });
          break;
        }
        case 'awaiting_director_approval': {
          const approval: AwaitingDirectorApproval = {
            runId: String(data.runId ?? ''),
            plan: (data.plan ?? {}) as AwaitingDirectorApproval['plan'],
            userActionChoice: this.state.intent?.body.user_action_choice,
          };
          finish(() => {
            this.setMemo(null);
            this.set({ phase: { kind: 'plan', approval }, draft: null });
          });
          break;
        }
        case 'awaiting_arc_review': {
          const review = toArcReview(data);
          finish(() => {
            this.setMemo(null);
            this.set({ phase: { kind: 'arcs', review } });
          });
          break;
        }
        case 'error': {
          const reason = reasonText(data.message, '后台没说原因。');
          finish(() => this.failWrite(reason));
          break;
        }
        case 'done': {
          if (data.phase === 'failed') finish(() => this.failWrite(reasonText(stepError, '后台没说原因。')));
          break;
        }
        default:
          break;
      }
    };

    try {
      await launch({ onEvent, signal: ac.signal });
      if (gen !== this.streamGen || terminal) return;
      // 流正常结束却没有结论：去问后台
      this.flushDeltas();
      this.stream = null;
      this.toPolling(300);
    } catch (e) {
      if (gen !== this.streamGen || terminal) return;
      this.flushDeltas();
      this.stream = null;
      const err = toWriterError(e);
      if (err.kind === 'aborted') return;
      if (isConnectivityError(err)) {
        this.toPolling();
        return;
      }
      // 后台在开始之前就拒绝了（比如待审记录已经不在）
      const copy = describeError(err);
      if (this.memo?.kind === 'revising' || err.kind === 'not-found' || err.kind === 'busy') {
        this.setMemo(null);
        this.set({ banner: { tone: 'error', title: copy.title, hint: copy.hint } });
        await this.sync({ quiet: true });
      } else {
        this.failWrite(err.kind === 'server' ? reasonText(err.detail, '后台没说原因。') : `${copy.title}。${copy.hint}`);
      }
    }
  }

  private failWrite(reason: string): void {
    const revising = this.memo?.kind === 'revising';
    this.setMemo(null);
    if (revising) {
      // 润色失败：原稿还在待审里，回去就行
      this.set({ banner: { tone: 'error', title: '润色没成功', hint: reason } });
      void this.sync({ quiet: true });
      return;
    }
    this.set({ phase: { kind: 'failed', reason, canRetry: !!this.state.intent }, runStartedAt: null });
  }

  private noteRunId(runId: string | undefined): void {
    if (!runId || !this.memo || this.memo.runId === runId) return;
    // 润色用旧 runId 当标识（新稿出来才换），不覆盖
    if (this.memo.kind === 'revising') return;
    this.setMemo({ ...this.memo, runId });
  }

  private handleWriteProgress(p: ProgressEvent): void {
    const phase = this.state.phase;
    if (phase.kind !== 'writing') return;
    let stage: StageId = phase.stage;
    if (p.step === 'writer' && p.status === 'streaming' && p.delta) {
      this.deltaBuf += p.delta;
      stage = 'write';
      this.scheduleFlush();
    } else if (p.step === 'writer' && p.status === 'thinking_delta' && p.delta) {
      this.thinkBuf += p.delta.length;
      stage = 'write';
      this.scheduleFlush();
    } else if (p.step && (p.status === 'running' || p.status === 'done' || p.status === 'failed')) {
      this.upsertStep(p);
      stage = stageFromSteps(this.steps, stage);
      if (p.step === 'writer' && p.status === 'done' && typeof p.fullOutput === 'string' && p.fullOutput) {
        this.deltaBuf = '';
        const truncated = (p.payload as { truncated?: boolean } | undefined)?.truncated === true;
        this.set({ draft: { ...(this.state.draft ?? { thinkingChars: 0 }), text: p.fullOutput, truncated } });
      }
    }
    if (stage !== phase.stage || phase.link !== 'live') {
      this.set({ phase: { ...phase, stage, link: 'live' } });
    }
  }

  private upsertStep(p: ProgressEvent): void {
    if (!p.step || stageOfStep(p.step) === null) return;
    const step: WorkflowStep = { stepId: p.step, status: p.status, label: p.label };
    const i = this.steps.findIndex((s) => s.stepId === p.step);
    if (i >= 0) this.steps[i] = step;
    else this.steps.push(step);
  }

  private scheduleFlush(): void {
    if (this.flushTimer) return;
    this.flushTimer = setTimeout(() => {
      this.flushTimer = null;
      this.flushDeltas();
    }, FLUSH_MS);
  }

  /** 把攒着的正文增量一次性并进状态（逐字 setState 会把界面拖慢）。 */
  private flushDeltas(): void {
    if (this.flushTimer) {
      clearTimeout(this.flushTimer);
      this.flushTimer = null;
    }
    if (!this.deltaBuf && !this.thinkBuf) return;
    const prev = this.state.draft ?? { text: '', thinkingChars: 0 };
    const next: Draft = { ...prev, text: prev.text + this.deltaBuf, thinkingChars: prev.thinkingChars + this.thinkBuf };
    this.deltaBuf = '';
    this.thinkBuf = 0;
    this.set({ draft: next });
  }

  // ── 流：点头之后（记事、出卡） ──────────────────────────────────────────
  private async runAdvanceStream(
    runId: string,
    reattach: boolean,
    launch: (h: { onEvent: (ev: SseEvent) => void; signal: AbortSignal }) => Promise<void> = (h) => this.api.approve(runId, h),
  ): Promise<void> {
    const gen = ++this.streamGen;
    const ac = new AbortController();
    this.stream = ac;
    let terminal = false;

    const onEvent = (ev: SseEvent) => {
      if (gen !== this.streamGen || terminal) return;
      const data = (ev.data ?? {}) as Record<string, unknown>;
      if (ev.event === 'progress') {
        const p = data as ProgressEvent;
        const phase = this.state.phase;
        if (phase.kind !== 'advancing') return;
        if (p.step && p.step !== 'background_precompute') this.upsertStep(p);
        const stage = stageFromSteps(this.steps, phase.stage);
        if (stage !== phase.stage || phase.link !== 'live') this.set({ phase: { ...phase, stage, link: 'live' } });
      } else if (ev.event === 'awaiting_arc_review') {
        terminal = true;
        this.stream = null;
        this.setMemo(null);
        this.set({ phase: { kind: 'arcs', review: toArcReview(data) } });
        this.rememberHints();
      } else if (ev.event === 'done') {
        if (Array.isArray(data.options)) {
          terminal = true;
          this.stream = null;
          void this.finishAdvance(normalizeOptions(data.options));
        } else if (data.direct_continue_ready) {
          terminal = true;
          this.stream = null;
          this.setMemo(null);
          void this.sync({ quiet: true });
        }
      } else if (ev.event === 'error') {
        terminal = true;
        this.stream = null;
        this.setMemo(null);
        this.set({ banner: { tone: 'error', title: '行动卡没出成', hint: reasonText(data.message, '可以再试一次。') } });
        void this.sync({ quiet: true });
      }
    };

    try {
      await launch({ onEvent, signal: ac.signal });
      if (gen !== this.streamGen || terminal) return;
      this.stream = null;
      this.toPolling(300);
    } catch (e) {
      if (gen !== this.streamGen || terminal) return;
      this.stream = null;
      const err = toWriterError(e);
      if (err.kind === 'aborted') return;
      if (err.kind === 'busy') {
        // 同一轮已经在后台跑着：不算一次重连，接着等；顺便对一次账，更新进度、检查有没有等太久
        if (reattach) this.reattachCount = Math.max(0, this.reattachCount - 1);
        this.toPolling(this.pollMs);
        void this.sync({ quiet: true });
        return;
      }
      if (isConnectivityError(err)) {
        this.toPolling();
        return;
      }
      if (err.kind === 'not-found') {
        // 待审记录没了：要么已经做完，要么在别处处理过
        await this.sync({ quiet: true });
        return;
      }
      this.setMemo(null);
      this.set({ banner: bannerFromError(err, '行动卡没出成') });
      await this.sync({ quiet: true });
    }
  }

  private async finishAdvance(options: ActionOption[]): Promise<void> {
    this.setMemo(null);
    let chapters = this.state.chapters;
    try {
      chapters = await this.api.listChapters(this.ctx);
    } catch {
      /* 章节列表稍后对账时再补 */
    }
    if (this.disposed) return;
    this.memory.patchSave(this.ctx, { intent: null, activeAt: this.now() });
    const draft = draftAlreadySaved(this.state.draft, chapters) ? null : this.state.draft;
    this.set({ phase: { kind: 'choose', options }, chapters, draft, intent: null, runStartedAt: null, banner: null });
    this.rememberHints();
    this.persistSnapshot();
    this.stopPolling();
    if (draft) void this.sync({ quiet: true });
  }
}

function toArcReview(data: Record<string, unknown>): AwaitingArcReview {
  return {
    runId: String(data.runId ?? ''),
    chapter_text: typeof data.chapter_text === 'string' ? data.chapter_text : undefined,
    suggestions: Array.isArray(data.plot_arc_suggestions) ? (data.plot_arc_suggestions as AwaitingArcReview['suggestions']) : [],
    arc_updates: Array.isArray(data.arc_updates) ? (data.arc_updates as AwaitingArcReview['arc_updates']) : [],
    next_mode: data.next_mode === 'direct_continue' ? 'direct_continue' : 'actions',
  };
}

function bannerFromError(e: unknown, title?: string): Banner {
  const err = e instanceof WriterError ? e : toWriterError(e);
  const copy = describeError(err);
  if (title && err.kind === 'server') return { tone: 'error', title, hint: copy.hint };
  return { tone: 'error', title: copy.title, hint: copy.hint };
}
