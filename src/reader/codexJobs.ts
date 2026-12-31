/**
 * 已读图鉴的整理任务，住在这里（模块级），不跟着阅读页 / 图鉴弹窗走。
 *
 * 为什么（2026-12-30 用户）：一本书读到三百章再整理要很久，不可能一直开着等。原来离开阅读页
 * 就中止、屏幕自动锁了也断。现在的规矩是「开始了就一直跑，除非用户按停」：
 *  - 关弹窗、退出这本书、去别的页面：照跑。页面只是「挂上来看」（subscribeCodexJob）。
 *  - 整理时屏幕不自动锁（和入戏写番外同一套 keep-awake，标记不同）。
 *  - 切到别的 App / 手动锁屏：iOS 会把 App 挂起，这里没法在后台跑，也不假装在跑。
 *    期间断掉的请求不算失败；回到前台自动接着整理，不用用户再点。
 *  - 断网 / 请求出错：等几秒自己再试，连续失败 3 次（中间一点进展都没有）才报错停下，不无限重试。
 *  - 只有 stopCodexJob（图鉴里的「停止」）才真的停；已经做完的部分都在存档里。
 *
 * 做不到的：App 被系统彻底收走（或用户划掉）之后任务就没了；下次打开图鉴会从存档接着来。
 */
import { AppState, type NativeEventSubscription } from 'react-native';

import { FallbackTracker } from '../lib/ai/blockedFallback';
import { AiError } from '../lib/ai/client';
import { ensureCodex, type CodexPhase, type EnsureCodexDeps, type EnsureCodexResult } from '../lib/ai/ensureCodex';
import { aiErrorNeedsSettings, aiErrorText } from '../lib/ai/errorText';
import type { BookRecord, ChapterRecord } from '../lib/import/repository';
import { setKeepAwake } from '../lib/keepAwake';

export const CODEX_KEEP_AWAKE_TAG = 'codex-organizing';

/** 连续第 1、2 次失败后各等这么久再试；第 3 次失败才报错。 */
export const CODEX_RETRY_DELAYS_MS = [3000, 8000];

export interface CodexProgress {
  done: number;
  total: number;
  phase?: CodexPhase;
  /** 按章数的进度（从已存档的位置数起）；润色阶段没有。ratio = 进度条用的总进度。 */
  chapters?: { done: number; total: number; ratio?: number };
}

/** 整理要用的东西。页面挂着时会不断放进最新的（比如用户改了模型），重试 / 续跑时现取。 */
export interface CodexJobEnv {
  deps: EnsureCodexDeps;
  book: BookRecord;
  chapters: ChapterRecord[];
  model: string;
  autoOn: boolean;
}

export interface CodexJobState {
  bookId: string;
  /** 任务还在（正在跑、等着重试、等着回前台都算）。 */
  busy: boolean;
  /** App 在后台，等回来再接着跑。 */
  waiting: boolean;
  progress: CodexProgress | null;
  error: string | null;
  /** 最近一次跑完的结果（cutoff = 那次整理到哪一章）。 */
  result: { cutoff: number; res: EnsureCodexResult } | null;
  /** 每次收场（跑完 / 按停 / 报错）加一；页面据此把存档读回来。 */
  settled: number;
}

interface Job {
  env: CodexJobEnv;
  cutoff: number;
  /** 重建：直到第一次落库之前，重试也要带着「从零重抽」；落过库之后就只是接着来。 */
  rebuildPending: boolean;
  stopped: boolean;
  ctrl: AbortController | null;
  /** 这一次尝试期间 App 去过后台。 */
  sawBackground: boolean;
  /** 叫醒正在等的（重试的等待、等回前台）。 */
  wake: (() => void) | null;
  /** 换 Pro 的记账：一次整理（含出错重试、回前台续跑）共用一个上限。 */
  tracker: FallbackTracker;
  /** 重建是什么时候开始的：这之前的占位重做一次；出错重试不改它（刚记的占位不重复做）。 */
  rebuildStartedAt: number;
  state: CodexJobState;
}

type Listener = (state: CodexJobState) => void;

const jobs = new Map<string, Job>();
const listeners = new Map<string, Set<Listener>>();
let awake = false;
let inBackground = false;
let appState: NativeEventSubscription | null = null;

function running(job: Job): boolean {
  return job.state.busy;
}

function refreshAwake(): void {
  const any = [...jobs.values()].some((j) => j.state.busy && !j.state.waiting);
  if (any !== awake) {
    awake = any;
    setKeepAwake(CODEX_KEEP_AWAKE_TAG, any);
  }
}

function watchAppState(): void {
  if (appState) return;
  appState = AppState.addEventListener('change', (next) => {
    if (next === 'background') {
      inBackground = true;
      for (const j of jobs.values()) if (running(j)) j.sawBackground = true;
    } else if (next === 'active') {
      if (!inBackground) return;
      inBackground = false;
      // 回到前台：等着的任务自己接着跑。
      for (const j of jobs.values()) j.wake?.();
    }
  });
}

function patch(job: Job, next: Partial<CodexJobState>): void {
  job.state = { ...job.state, ...next };
  refreshAwake();
  // 被顶替掉的旧任务（换了数据库，只在测试里出现）不再往外报。
  if (jobs.get(job.state.bookId) !== job) return;
  for (const fn of [...(listeners.get(job.state.bookId) ?? [])]) fn(job.state);
}

/** 等一会儿；按停 / 回前台会提前叫醒。 */
function pause(job: Job, ms: number | null): Promise<void> {
  return new Promise((resolve) => {
    let timer: ReturnType<typeof setTimeout> | null = null;
    const done = () => {
      if (timer) clearTimeout(timer);
      if (job.wake === done) job.wake = null;
      resolve();
    };
    job.wake = done;
    if (ms !== null) timer = setTimeout(done, ms);
  });
}

/** 这种错等一等再试可能就好了（断网、超时、限流、服务端出错）；key 不对、余额不足这类再试也没用。 */
function retryable(e: unknown): boolean {
  if (!(e instanceof AiError)) return true;
  if (aiErrorNeedsSettings(e)) return false;
  if (e.kind === 'insufficient-balance' || e.kind === 'cancelled') return false;
  if (e.kind === 'http') return e.status == null || e.status >= 500 || e.status === 408 || e.status === 429;
  return true;
}

async function run(job: Job): Promise<void> {
  let failures = 0;
  const settle = (next: Partial<CodexJobState>) => {
    job.ctrl = null;
    patch(job, { busy: false, waiting: false, progress: null, ...next, settled: job.state.settled + 1 });
  };

  for (;;) {
    // 在后台就先等着：不发请求，也不假装在跑。
    if (inBackground) {
      patch(job, { waiting: true });
      await pause(job, null);
      if (job.stopped) return settle({});
      patch(job, { waiting: false });
    }

    const ctrl = new AbortController();
    job.ctrl = ctrl;
    job.sawBackground = false;
    const { env } = job;
    try {
      const res = await ensureCodex(env.deps, {
        book: env.book,
        chapters: env.chapters,
        cutoff: job.cutoff,
        model: env.model,
        autoOn: env.autoOn,
        forceRebuild: job.rebuildPending,
        fallbackTracker: job.tracker,
        rebuildStartedAt: job.rebuildStartedAt,
        signal: ctrl.signal,
        onProgress: (done, total, phase, chapters) => {
          if (ctrl.signal.aborted) return; // 已经被掐掉的尝试，晚到的回调不算数
          // 只有「梳理章节」每章做完就存了，才算真进展；抽人物（3 路并发，块要等存档）和
          // 润色（整轮才存）的进度会虚报，不能拿它清零——否则永远在重试、不报错。
          if (phase === 'summarize') failures = 0;
          patch(job, { progress: { done, total, phase, chapters } });
        },
        onCheckpoint: () => {
          if (ctrl.signal.aborted) return;
          failures = 0;
          job.rebuildPending = false;
        },
      });
      return settle({ result: { cutoff: job.cutoff, res }, error: null });
    } catch (e) {
      // 这一次尝试收场：同一批里还在路上的请求一并掐掉，别在重试的同时白白多发。
      ctrl.abort();
      if (job.stopped) return settle({});
      // 切走 / 锁屏期间断的：不是真失败，回来接着跑（循环开头会等到回前台）。
      if (job.sawBackground || inBackground) continue;
      if (!retryable(e) || failures >= CODEX_RETRY_DELAYS_MS.length) return settle({ error: aiErrorText(e) });
      await pause(job, CODEX_RETRY_DELAYS_MS[failures]);
      failures += 1;
      if (job.stopped) return settle({});
    }
  }
}

/** 这本书的整理任务现在的样子（没有过任务 = null）。给了 repo 就只认同一个数据库上的任务。 */
export function getCodexJobState(bookId: string, repo?: EnsureCodexDeps['repo']): CodexJobState | null {
  const job = jobs.get(bookId);
  if (!job || (repo && job.env.deps.repo !== repo)) return null;
  return job.state;
}

/** 页面挂上来看。返回取消订阅；取消订阅不会停任务。 */
export function subscribeCodexJob(bookId: string, fn: Listener): () => void {
  let set = listeners.get(bookId);
  if (!set) listeners.set(bookId, (set = new Set()));
  set.add(fn);
  return () => {
    set.delete(fn);
    if (set.size === 0 && listeners.get(bookId) === set) listeners.delete(bookId);
  };
}

/** 页面把最新的环境放进来（改了模型 / key 之后，重试和续跑用新的）。 */
export function updateCodexJobEnv(env: CodexJobEnv): void {
  const job = jobs.get(env.book.id);
  if (job && job.env.deps.repo === env.deps.repo) job.env = env;
}

/**
 * 开始整理到 cutoff（含）。这本书已经有任务在跑就什么都不做（返回 false）。
 * forceRebuild = 重建图鉴。
 */
export function startCodexJob(env: CodexJobEnv, opts: { cutoff: number; forceRebuild?: boolean }): boolean {
  if (opts.cutoff < 0) return false;
  const bookId = env.book.id;
  const prev = jobs.get(bookId);
  if (prev && running(prev)) {
    if (prev.env.deps.repo === env.deps.repo) return false;
    // 同一个 id 却换了数据库（只在测试里出现）：旧的悄悄停掉，以新的为准。
    prev.stopped = true;
    prev.ctrl?.abort();
    prev.wake?.();
  }
  const job: Job = {
    env,
    cutoff: opts.cutoff,
    rebuildPending: !!opts.forceRebuild,
    stopped: false,
    ctrl: null,
    sawBackground: false,
    wake: null,
    tracker: new FallbackTracker(),
    rebuildStartedAt: Date.now(),
    state: {
      bookId,
      busy: true,
      waiting: false,
      progress: null,
      error: null,
      result: null,
      settled: prev && prev.env.deps.repo === env.deps.repo ? prev.state.settled : 0,
    },
  };
  jobs.set(bookId, job);
  watchAppState();
  patch(job, {});
  void run(job);
  return true;
}

/** 用户按了「停止」：真的停。已经做完的部分在存档里，下次接着来。 */
export function stopCodexJob(bookId: string): void {
  const job = jobs.get(bookId);
  if (!job || !running(job)) return;
  job.stopped = true;
  job.ctrl?.abort();
  job.wake?.();
}

/** 不能再往外发内容了（关了 AI / 撤了同意）：所有正在跑的整理都停下。 */
export function stopAllCodexJobs(): void {
  for (const id of jobs.keys()) stopCodexJob(id);
}

/** 测试用：全部停掉、清空。 */
export function __resetCodexJobs(): void {
  for (const j of jobs.values()) {
    j.stopped = true;
    j.ctrl?.abort();
    j.wake?.();
  }
  jobs.clear();
  listeners.clear();
  appState?.remove();
  appState = null;
  inBackground = false;
  if (awake) {
    awake = false;
    setKeepAwake(CODEX_KEEP_AWAKE_TAG, false);
  }
}
