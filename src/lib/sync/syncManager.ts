/**
 * 数据同步：什么时候推（纯逻辑，时钟和「在不在前台」都是注入的）。
 *
 *  - 数据变了（notifyChanged）：从第一次变化起等 debounceMs（30 秒）推一次，期间再变不重新计时
 *    ——一直在读书也是每 30 秒一次，不会被越推越晚。
 *  - 回到前台（onForeground）：距上次推成功超过 foregroundGapMs（2 分钟），或者有没推出去的变化，就推。
 *  - 手动（syncNow）：马上推，不管节流和退避。
 *  - 同一时刻只有一个请求在路上；路上又有新变化，等它回来再排下一次。
 *  - 只有在前台才自动推；后台到点的不推，留着等回前台。
 *  - 失败：静默。按 backoffMs（1 → 2 → 5 → 15 分钟）退避后自动再试，一成功就清零。
 *  - 走隧道（多半是蜂窝流量）时，自动推的间隔拉长到 tunnelGapMs（10 分钟）：每次都是整份快照，
 *    30 秒一次太费流量。手动的不受限。
 */

export interface SyncStatus {
  syncing: boolean;
  lastSuccessAt: number | null;
  lastAttemptAt: number | null;
  /** 最近一次没推上的原因（一句人话）；最近一次成功了就是 null。 */
  lastError: string | null;
  lastBytes: number | null;
  lastVia: 'lan' | 'tunnel' | null;
}

export const INITIAL_SYNC_STATUS: SyncStatus = {
  syncing: false,
  lastSuccessAt: null,
  lastAttemptAt: null,
  lastError: null,
  lastBytes: null,
  lastVia: null,
};

export interface SyncOutcome {
  ok: boolean;
  error?: string;
}

export interface ReaderSyncDeps {
  /** 装一份快照并推出去。失败就抛。 */
  push: () => Promise<{ bytes: number; via: 'lan' | 'tunnel' }>;
  /** App 现在是不是在前台。 */
  isForeground: () => boolean;
  describeError?: (e: unknown) => string;
  now?: () => number;
  debounceMs?: number;
  foregroundGapMs?: number;
  tunnelGapMs?: number;
  backoffMs?: number[];
  /** 上次留下的状态（重开 App 后「最近同步时间」还在）。 */
  initialStatus?: Partial<SyncStatus>;
}

export interface ReaderSync {
  notifyChanged(reason?: string): void;
  onForeground(): void;
  syncNow(): Promise<SyncOutcome>;
  getStatus(): SyncStatus;
  subscribe(listener: (status: SyncStatus) => void): () => void;
  /** 把上次留下的状态补进来（从磁盘读出来比较晚）。已经推过就不覆盖。 */
  hydrate(status: Partial<SyncStatus>): void;
  dispose(): void;
}

export const SYNC_DEBOUNCE_MS = 30_000;
export const SYNC_FOREGROUND_GAP_MS = 2 * 60_000;
export const SYNC_TUNNEL_GAP_MS = 10 * 60_000;
export const SYNC_BACKOFF_MS = [60_000, 2 * 60_000, 5 * 60_000, 15 * 60_000];

export function createReaderSync(deps: ReaderSyncDeps): ReaderSync {
  const now = deps.now ?? Date.now;
  const debounceMs = deps.debounceMs ?? SYNC_DEBOUNCE_MS;
  const foregroundGapMs = deps.foregroundGapMs ?? SYNC_FOREGROUND_GAP_MS;
  const tunnelGapMs = deps.tunnelGapMs ?? SYNC_TUNNEL_GAP_MS;
  const backoffMs = deps.backoffMs && deps.backoffMs.length > 0 ? deps.backoffMs : SYNC_BACKOFF_MS;
  const describe = deps.describeError ?? (() => '没同步上');

  let status: SyncStatus = { ...INITIAL_SYNC_STATUS, ...deps.initialStatus, syncing: false };
  const listeners = new Set<(s: SyncStatus) => void>();
  let dirty = false;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let inFlight: Promise<SyncOutcome> | null = null;
  let failures = 0;
  /** 自动推最早什么时候可以发（节流 + 退避）。 */
  let notBefore = 0;
  let attempted = false;
  let disposed = false;

  const emit = (patch: Partial<SyncStatus>) => {
    status = { ...status, ...patch };
    for (const l of Array.from(listeners)) {
      try {
        l(status);
      } catch {
        // 界面那边出错不影响同步
      }
    }
  };

  const clearTimer = () => {
    if (timer) clearTimeout(timer);
    timer = null;
  };

  const schedule = (delayMs: number) => {
    if (disposed || timer) return;
    timer = setTimeout(() => {
      timer = null;
      auto();
    }, Math.max(0, delayMs));
  };

  const run = (): Promise<SyncOutcome> => {
    if (inFlight) return inFlight;
    clearTimer();
    dirty = false;
    attempted = true;
    emit({ syncing: true, lastAttemptAt: now() });
    const job = (async (): Promise<SyncOutcome> => {
      let outcome: SyncOutcome;
      try {
        const result = await deps.push();
        failures = 0;
        notBefore = now() + (result.via === 'tunnel' ? tunnelGapMs : debounceMs);
        outcome = { ok: true };
        inFlight = null;
        emit({ syncing: false, lastSuccessAt: now(), lastError: null, lastBytes: result.bytes, lastVia: result.via });
      } catch (e) {
        failures += 1;
        dirty = true;
        notBefore = now() + backoffMs[Math.min(failures, backoffMs.length) - 1];
        let error = '没同步上';
        try {
          error = describe(e);
        } catch {
          // 用默认的那句
        }
        outcome = { ok: false, error };
        inFlight = null;
        emit({ syncing: false, lastError: error });
      }
      // 路上又有新变化 / 这次没推上：排下一次（只在前台）
      if (dirty && !disposed && deps.isForeground()) schedule(Math.max(debounceMs, notBefore - now()));
      return outcome;
    })();
    inFlight = job;
    return job;
  };

  const auto = () => {
    if (disposed || inFlight || !deps.isForeground()) return;
    const wait = notBefore - now();
    if (wait > 0) {
      schedule(wait);
      return;
    }
    void run();
  };

  return {
    notifyChanged() {
      if (disposed) return;
      dirty = true;
      if (inFlight || !deps.isForeground()) return;
      schedule(Math.max(debounceMs, notBefore - now()));
    },
    onForeground() {
      if (disposed || inFlight) return;
      const stale = status.lastSuccessAt === null || now() - status.lastSuccessAt >= foregroundGapMs;
      if (!dirty && !stale) return;
      const wait = notBefore - now();
      if (wait > 0) schedule(wait);
      else void run();
    },
    syncNow() {
      if (disposed) return Promise.resolve({ ok: false, error: '没同步上' });
      return run();
    },
    getStatus: () => status,
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    hydrate(saved) {
      if (attempted || disposed) return;
      emit({ ...saved, syncing: false });
    },
    dispose() {
      disposed = true;
      clearTimer();
      listeners.clear();
    },
  };
}
