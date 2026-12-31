/**
 * 自动封面：问电脑「哪些书的封面画好了」，有新版本就下载存到手机本地。
 *
 * 接口（电脑端 ai-writer 照同一份契约做）：
 *   GET  /api/reader-covers                    → { ok, covers: [{ bookId, version, path }], pending }
 *   GET  /api/reader-covers/image?bookId=&v=   → image/jpeg
 *   POST /api/reader-covers/regenerate {bookId} → { ok }；同一本 1 小时内第二次 429、队列满了也是 429
 *        （回包 `{ ok:false, error }`，靠 error 里的字分辨）；电脑还没见过这本书 404
 * 都带口令头 `x-reader-sync-token`（和 /api/reader-sync 同一个）。
 *
 * 地址和 upload.ts 一样：用「创作」那边的地址表 + WriterClient 探路（家里局域网 / 隧道）。
 *
 * 什么时候问（createCoverSync）：
 *  - 每次数据同步成功之后、App 回到前台、刚点了「重新生成封面」之后（外面调 check / regenerate）；
 *  - 电脑说还有在画的（pending > 0）→ 在前台就每 30 秒再问一次，从最近一次「外面触发」算起最多 10 分钟；
 *    到点时不在前台就停，等回前台那一次触发再接上。
 * 全程静默：连不上、图坏了都不打扰用户，继续显示旧图 / 色块。
 */

import type { LocalCoverStore } from '../library/localCovers';
import { isValidCoverBookId } from '../library/localCovers';
import { WriterClient } from '../writer/client';
import type { WriterConfig } from '../writer/config';
import type { Transport } from '../writer/transport';
import { READER_SYNC_TOKEN } from './upload';

export const READER_COVERS_PATH = '/api/reader-covers';
export const READER_COVERS_REGENERATE_PATH = '/api/reader-covers/regenerate';
/** 清单里的取图路径只认这个前缀（不跟着电脑给的地址跑到别处去）。 */
const IMAGE_PATH_PREFIX = '/api/reader-covers/';

const LIST_TIMEOUT_MS = 15_000;
/**
 * 「重新生成」是用户点的，等着看结果：整件事（探地址 + 发请求）最多等这么久，到点就当没连上。
 * 不设的话电脑关机时要等 15～20 秒（探地址 15 秒 + 查网 5 秒）才有回音。
 */
export const REGENERATE_TIMEOUT_MS = 8_000;

export const COVER_POLL_INTERVAL_MS = 30_000;
export const COVER_POLL_WINDOW_MS = 10 * 60_000;
/** 一张图下坏了，这么久之内不再下同一张（免得每次同步都白下一遍）。 */
export const COVER_RETRY_GAP_MS = 5 * 60_000;

export interface RemoteCover {
  bookId: string;
  version: number;
  /** 相对路径，拼在正在用的那个 base URL 后面。 */
  path: string;
}

export interface CoverList {
  /** 这次问的是哪个地址（下载图片接着用它）。 */
  baseUrl: string;
  covers: RemoteCover[];
  /** 电脑上排队 + 正在画的本数。 */
  pending: number;
}

/**
 * 「重新生成」的结果：
 *  - ok            电脑收下了，排队去画
 *  - not-synced    电脑还没收到这本书（404：刚导入，同步还没推上去）
 *  - rate-limited  这本书一小时内已经重画过一次（429）
 *  - busy          电脑那边排不上（429 的其它原因，比如队列满了）
 *  - failed        没连上 / 超时 / 别的错
 */
export type RegenerateOutcome = 'ok' | 'not-synced' | 'rate-limited' | 'busy' | 'failed';

/** 429 是哪一种：回包的 error 里提到「一小时」的是限频，其余（队列满、认不出来的）都算排不上。 */
function classifyTooMany(text: string): RegenerateOutcome {
  try {
    const error = (JSON.parse(text) as { error?: unknown } | null)?.error;
    if (typeof error === 'string' && /一小时|1\s*小时/.test(error)) return 'rate-limited';
  } catch {
    // 回的不是 JSON：按排不上算
  }
  return 'busy';
}

export interface CoversApi {
  fetchList(): Promise<CoverList>;
  regenerate(bookId: string): Promise<RegenerateOutcome>;
  /** 下载图片时要带的请求头（口令）。 */
  imageHeaders(): Record<string, string>;
}

export interface CoversApiDeps {
  transport: Transport;
  /** 读「创作」那边的地址表（每次请求前调一次）。 */
  loadConfig: () => Promise<WriterConfig>;
  now?: () => number;
}

/** 把电脑回的清单收拾干净：不合规矩的条目直接丢。 */
export function parseCoverList(text: string): { covers: RemoteCover[]; pending: number } | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== 'object') return null;
  const reply = parsed as { ok?: unknown; covers?: unknown; pending?: unknown };
  if (reply.ok !== true) return null;
  const covers: RemoteCover[] = [];
  if (Array.isArray(reply.covers)) {
    for (const raw of reply.covers) {
      if (!raw || typeof raw !== 'object') continue;
      const c = raw as { bookId?: unknown; version?: unknown; path?: unknown };
      if (typeof c.bookId !== 'string' || !isValidCoverBookId(c.bookId)) continue;
      if (typeof c.version !== 'number' || !Number.isInteger(c.version) || c.version < 0) continue;
      if (typeof c.path !== 'string' || !c.path.startsWith(IMAGE_PATH_PREFIX)) continue;
      covers.push({ bookId: c.bookId, version: c.version, path: c.path });
    }
  }
  const pending = typeof reply.pending === 'number' && Number.isFinite(reply.pending) && reply.pending > 0 ? Math.floor(reply.pending) : 0;
  return { covers, pending };
}

function isGatewayDown(status: number): boolean {
  return status === 0 || status === 502 || status === 503 || status === 504 || (status >= 520 && status <= 530);
}

export function createCoversApi(deps: CoversApiDeps): CoversApi {
  let config: WriterConfig = { servers: [], lastGoodId: null };
  let configKey = '';
  const client = new WriterClient({
    transport: deps.transport,
    getConfig: () => config,
    checkInternet: WriterClient.internetChecker(deps.transport),
    now: deps.now,
  });

  const baseUrl = async (): Promise<string> => {
    const loaded = await deps.loadConfig();
    const key = JSON.stringify(loaded.servers.map((s) => s.url));
    if (key !== configKey) client.invalidate();
    config = loaded;
    configKey = key;
    return (await client.resolve()).url;
  };

  const send = async (method: 'GET' | 'POST', url: string, body?: string) => {
    try {
      const res = await deps.transport({
        method,
        url,
        headers: {
          accept: 'application/json',
          'x-reader-sync-token': READER_SYNC_TOKEN,
          ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
        },
        body,
        connectTimeoutMs: LIST_TIMEOUT_MS,
        totalTimeoutMs: LIST_TIMEOUT_MS,
      });
      if (isGatewayDown(res.status)) client.invalidate();
      return res;
    } catch (e) {
      client.invalidate();
      throw e;
    }
  };

  return {
    async fetchList() {
      const base = await baseUrl();
      const res = await send('GET', base + READER_COVERS_PATH);
      const list = res.status >= 200 && res.status < 300 ? parseCoverList(res.text) : null;
      if (!list) throw new Error(`封面清单没拿到（${res.status}）`);
      return { baseUrl: base, ...list };
    },

    async regenerate(bookId) {
      if (!isValidCoverBookId(bookId)) return 'failed';
      const attempt = async (): Promise<RegenerateOutcome> => {
        try {
          const base = await baseUrl();
          const res = await send('POST', base + READER_COVERS_REGENERATE_PATH, JSON.stringify({ bookId }));
          if (res.status === 404) return 'not-synced';
          if (res.status === 429) return classifyTooMany(res.text);
          if (res.status < 200 || res.status >= 300) return 'failed';
          try {
            return (JSON.parse(res.text) as { ok?: unknown } | null)?.ok === true ? 'ok' : 'failed';
          } catch {
            return 'failed';
          }
        } catch {
          return 'failed';
        }
      };
      let timer: ReturnType<typeof setTimeout> | undefined;
      const timedOut = new Promise<RegenerateOutcome>((resolve) => {
        timer = setTimeout(() => resolve('failed'), REGENERATE_TIMEOUT_MS);
      });
      try {
        return await Promise.race([attempt(), timedOut]);
      } finally {
        clearTimeout(timer);
      }
    },

    imageHeaders: () => ({ 'x-reader-sync-token': READER_SYNC_TOKEN }),
  };
}

// ── 什么时候问 ───────────────────────────────────────────────────────────────

export interface CoverSyncDeps {
  api: CoversApi;
  store: Pick<LocalCoverStore, 'versions' | 'save'>;
  /**
   * 哪些书要下封面：手机上现有的、没有内置插画的书。不给就清单里有什么下什么。
   * （电脑那份清单是全量的，删掉的书、有内置插画的书不用下。）
   */
  wantedBookIds?: () => Promise<ReadonlySet<string>>;
  /** App 现在是不是在前台。 */
  isForeground: () => boolean;
  now?: () => number;
  pollIntervalMs?: number;
  pollWindowMs?: number;
  retryGapMs?: number;
}

export interface CoverSync {
  /** 外面触发的一次（同步成功了 / 回前台了）：问清单、下新图；还有在画的就开始轮询。 */
  check(): Promise<void>;
  /** 让电脑重画这本书的封面；成了就马上问一次并开始轮询。 */
  regenerate(bookId: string): Promise<RegenerateOutcome>;
  /** 现在是不是排着下一次轮询（测试用）。 */
  isPolling(): boolean;
  dispose(): void;
}

export function createCoverSync(deps: CoverSyncDeps): CoverSync {
  const now = deps.now ?? Date.now;
  const pollIntervalMs = deps.pollIntervalMs ?? COVER_POLL_INTERVAL_MS;
  const pollWindowMs = deps.pollWindowMs ?? COVER_POLL_WINDOW_MS;
  const retryGapMs = deps.retryGapMs ?? COVER_RETRY_GAP_MS;

  let timer: ReturnType<typeof setTimeout> | null = null;
  let inFlight: Promise<void> | null = null;
  /** 路上那一次还没回来时又被触发了：回来后再问一次（这样「刚点了重新生成」不会被吞掉）。 */
  let again = false;
  /** 轮询最晚到什么时候（外面每触发一次往后推）。 */
  let deadline = 0;
  /** 最近一次清单说还有几本在画（问失败时沿用上一次的）。 */
  let pending = 0;
  let disposed = false;
  const failedAt = new Map<string, number>();

  const clearTimer = () => {
    if (timer) clearTimeout(timer);
    timer = null;
  };

  const downloadNew = async (list: CoverList) => {
    const [local, wanted] = await Promise.all([
      deps.store.versions(),
      deps.wantedBookIds ? deps.wantedBookIds().catch(() => null) : Promise.resolve(null),
    ]);
    for (const cover of list.covers) {
      if (disposed) return;
      if (wanted && !wanted.has(cover.bookId)) continue;
      if (local.get(cover.bookId) === cover.version) continue;
      const key = `${cover.bookId}@${cover.version}`;
      const failed = failedAt.get(key);
      if (failed !== undefined && now() - failed < retryGapMs) continue;
      const result = await deps.store.save(cover.bookId, cover.version, list.baseUrl + cover.path, deps.api.imageHeaders());
      if (result.ok) failedAt.delete(key);
      else failedAt.set(key, now());
    }
  };

  const runOnce = async () => {
    try {
      const list = await deps.api.fetchList();
      pending = list.pending;
      await downloadNew(list);
    } catch {
      // 静默：电脑没开 / 不在家 / 接口还没有。pending 沿用上一次的
    }
  };

  const schedule = () => {
    clearTimer();
    if (disposed || pending <= 0) return;
    if (now() + pollIntervalMs > deadline) return; // 10 分钟到了
    timer = setTimeout(() => {
      timer = null;
      if (disposed || !deps.isForeground()) return; // 不在前台就停，回前台那次触发再接上
      void run();
    }, pollIntervalMs);
  };

  const run = (): Promise<void> => {
    if (inFlight) return inFlight;
    clearTimer();
    const job = (async () => {
      do {
        again = false;
        await runOnce();
      } while (again && !disposed);
      inFlight = null;
      schedule();
    })();
    inFlight = job;
    return job;
  };

  const trigger = (): Promise<void> => {
    if (disposed) return Promise.resolve();
    deadline = now() + pollWindowMs;
    if (inFlight) {
      again = true;
      return inFlight;
    }
    return run();
  };

  return {
    check: trigger,
    async regenerate(bookId) {
      if (disposed) return 'failed';
      const outcome = await deps.api.regenerate(bookId);
      if (outcome === 'ok') {
        pending = Math.max(pending, 1); // 清单一时问不到也先轮询着
        void trigger();
      }
      return outcome;
    },
    isPolling: () => timer !== null,
    dispose() {
      disposed = true;
      clearTimer();
    },
  };
}
