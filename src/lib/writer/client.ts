/**
 * AI 写作功能区：带「多地址自动选路」的 HTTP 客户端。
 *
 * - 第一次请求前先探路：并行探所有地址（GET /api/reading-prefs，很轻），用最先
 *   答对的那条；结果缓存起来，之后的请求直接走它。
 * - GET 遇到「这条路不通」的错误：重新探路后再试，最多再试两次。
 * - 所有地址都不通：查一下手机能不能上网，错误里带上「手机没网 / 电脑没回应」。
 * - POST 等有副作用的请求：不自动重发（可能已经送达），只把缓存的路作废，
 *   错误交给上层，由上层去查后台到底有没有在跑。
 */

import { orderedServers, type WriterConfig, type WriterServer } from './config';
import { WriterError, cleanServerMessage, isConnectivityError } from './errors';
import { SseParser, type SseEvent } from './sse';
import { TransportFailure, type Transport, type TransportResponse } from './transport';

export interface ClientDeps {
  transport: Transport;
  getConfig: () => WriterConfig;
  /** 探路成功后回调，用来把「上次连通的地址」记下来。 */
  onServerResolved?: (server: WriterServer) => void;
  now?: () => number;
  /**
   * 所有地址都连不上时，查一下手机自己能不能上网（用来告诉读者是电脑没开还是网络问题）。
   * 不给就不查，错误里不带原因。
   */
  checkInternet?: () => Promise<boolean>;
  /** GET 失败后两次重试前各等多久（测试里调成 0）。 */
  retryDelaysMs?: number[];
}

export interface RequestOptions {
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  body?: unknown;
  timeoutMs?: number;
  signal?: AbortSignal;
  /** false = GET 失败也不自动重试（可有可无的请求用，别拖慢）。 */
  retry?: false;
}

export interface StreamOptions {
  body: unknown;
  signal?: AbortSignal;
  onEvent: (ev: SseEvent) => void;
  /** 多久没有新数据算断流。 */
  idleTimeoutMs?: number;
}

const PROBE_PATH = '/api/reading-prefs';
/**
 * 探路的超时。电脑上的写作服务如果跑的是开发模式（next dev），每个接口第一次被请求时要现
 * 编译 10～20 秒（实测 12～23 秒），原来的 6 秒会把「电脑在、只是在编译」误判成连不上。
 * 几条地址是并行探的，谁先通用谁，所以拉长它只影响「全都不通」时多等一会儿。
 */
const PROBE_TIMEOUT_MS = 15_000;
const DEFAULT_TIMEOUT_MS = 40_000;
/** 等响应头：同上，开发模式下第一次请求一个接口要等编译。 */
const CONNECT_TIMEOUT_MS = 25_000;
/** GET 遇到连不上 / 超时：再试两次，前面各等这么久（iOS 回到前台后第一个请求常常直接失败）。 */
const DEFAULT_RETRY_DELAYS_MS = [700, 2_000];
/** 手机能不能上网：iOS 自己判断「这个 Wi-Fi 能不能上网」用的就是这个地址，回一个固定的小页面。 */
export const INTERNET_CHECK_URL = 'https://captive.apple.com/hotspot-detect.html';
const INTERNET_CHECK_TIMEOUT_MS = 5_000;
/** 流式请求：有的隧道会把响应头压到第一段数据才一起给，多等一会儿。 */
const STREAM_CONNECT_TIMEOUT_MS = 25_000;
/** 探路结果的有效期：过了就在下次请求前重新确认。 */
const RESOLVE_TTL_MS = 5 * 60_000;

export class WriterClient {
  private active: { server: WriterServer; at: number } | null = null;
  private resolving: Promise<WriterServer> | null = null;

  constructor(private readonly deps: ClientDeps) {}

  private now(): number {
    return (this.deps.now ?? Date.now)();
  }

  /** 当前在用的地址（没探过路为 null）。 */
  get activeServer(): WriterServer | null {
    return this.active?.server ?? null;
  }

  /** 配置变了、或者想强制重新探路时调。 */
  invalidate(): void {
    this.active = null;
  }

  /** 探一条地址是不是活着的写作服务。成功返回耗时毫秒。 */
  async probe(url: string, signal?: AbortSignal): Promise<number> {
    const started = this.now();
    const res = await this.send(url, PROBE_PATH, {
      method: 'GET',
      connectTimeoutMs: PROBE_TIMEOUT_MS,
      totalTimeoutMs: PROBE_TIMEOUT_MS,
      signal,
    });
    const json = expectJson<unknown>(res);
    if (!json || typeof json !== 'object' || typeof (json as { fontSize?: unknown }).fontSize !== 'number') {
      throw new WriterError('not-writer', { status: res.status });
    }
    return this.now() - started;
  }

  /** 找一条能用的地址。并行探，谁先答对用谁；全失败抛最有信息量的那个错。 */
  async resolve(force = false): Promise<WriterServer> {
    if (!force && this.active && this.now() - this.active.at < RESOLVE_TTL_MS) return this.active.server;
    if (this.resolving) return this.resolving;
    const servers = orderedServers(this.deps.getConfig());
    if (servers.length === 0) throw new WriterError('not-configured');

    const run = (async () => {
      const errors: unknown[] = [];
      const winner = await new Promise<WriterServer | null>((done) => {
        let left = servers.length;
        for (const s of servers) {
          this.probe(s.url).then(
            () => done(s),
            (e) => {
              errors.push(e);
              left -= 1;
              if (left === 0) done(null);
            },
          );
        }
      });
      if (!winner) throw await this.diagnose(pickMostInformative(errors));
      this.active = { server: winner, at: this.now() };
      this.deps.onServerResolved?.(winner);
      return winner;
    })();
    this.resolving = run;
    try {
      return await run;
    } finally {
      this.resolving = null;
    }
  }

  /** 所有地址都不通：查一下是手机没网，还是电脑那边没回应。 */
  private async diagnose(err: WriterError): Promise<WriterError> {
    if (!this.deps.checkInternet || (err.kind !== 'unreachable' && err.kind !== 'timeout')) return err;
    let online: boolean;
    try {
      online = await this.deps.checkInternet();
    } catch {
      return err;
    }
    return err.withDiagnosis(online ? 'pc-unreachable' : 'no-network');
  }

  /** 默认的「手机能不能上网」检查：用同一个传输层取一个固定的小页面。 */
  static internetChecker(transport: Transport): () => Promise<boolean> {
    return async () => {
      try {
        const res = await transport({
          method: 'GET',
          url: INTERNET_CHECK_URL,
          connectTimeoutMs: INTERNET_CHECK_TIMEOUT_MS,
          totalTimeoutMs: INTERNET_CHECK_TIMEOUT_MS,
        });
        return res.status >= 200 && res.status < 400;
      } catch {
        return false;
      }
    };
  }

  /**
   * 普通 JSON 请求。
   * GET 遇到连不上 / 超时：作废当前的路，重新探路后再试，最多再试两次（中间稍等一下）。
   * 探路本身全失败就不再重试（那已经把每条地址都试过了）。POST 等不自动重发。
   */
  async request<T>(path: string, opts: RequestOptions = {}): Promise<T> {
    const method = opts.method ?? 'GET';
    const delays = method === 'GET' && opts.retry !== false ? (this.deps.retryDelaysMs ?? DEFAULT_RETRY_DELAYS_MS) : [];
    for (let attempt = 0; ; attempt++) {
      const server = await this.resolve();
      try {
        const res = await this.send(server.url, path, {
          method,
          body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
          connectTimeoutMs: Math.min(CONNECT_TIMEOUT_MS, opts.timeoutMs ?? DEFAULT_TIMEOUT_MS),
          totalTimeoutMs: opts.timeoutMs ?? DEFAULT_TIMEOUT_MS,
          signal: opts.signal,
        });
        return expectJson<T>(res);
      } catch (e) {
        if (!isConnectivityError(e)) throw e;
        if (opts.retry !== false) this.invalidate();
        if (attempt >= delays.length) {
          // 探路通了、这个请求却一直超时：电脑在线，只是这一步太慢
          throw e instanceof WriterError && e.kind === 'timeout' && method === 'GET' ? e.withDiagnosis('slow-server') : e;
        }
        await sleep(delays[attempt]);
        if (opts.signal?.aborted) throw new WriterError('aborted');
      }
    }
  }

  /**
   * 流式 POST（SSE）。resolve 表示流正常读到了结尾；中途断开会 reject（unreachable /
   * timeout）。服务端在流开始前就拒绝（4xx/5xx JSON）时，reject 对应的 WriterError。
   */
  async stream(path: string, opts: StreamOptions): Promise<void> {
    const server = await this.resolve();
    const parser = new SseParser();
    let status = 0;
    let isSse = false;
    try {
      const res = await this.deps.transport({
        method: 'POST',
        url: server.url + path,
        headers: { 'Content-Type': 'application/json', Accept: 'text/event-stream' },
        body: JSON.stringify(opts.body),
        connectTimeoutMs: STREAM_CONNECT_TIMEOUT_MS,
        idleTimeoutMs: opts.idleTimeoutMs,
        signal: opts.signal,
        onHeaders: (s, contentType) => {
          status = s;
          isSse = s >= 200 && s < 300 && /event-stream/i.test(contentType);
        },
        onChunk: (text) => {
          if (!isSse) return;
          for (const ev of parser.feed(text)) opts.onEvent(ev);
        },
      });
      if (!isSse) {
        // 没进入流：按普通响应解释（会抛出对应的错误）
        expectJson(res);
        throw new WriterError('bad-response', { status: res.status });
      }
    } catch (e) {
      const err = translateFailure(e, status);
      if (isConnectivityError(err)) this.invalidate();
      throw err;
    }
  }

  private async send(
    baseUrl: string,
    path: string,
    req: {
      method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
      body?: string;
      connectTimeoutMs: number;
      totalTimeoutMs?: number;
      signal?: AbortSignal;
    },
  ): Promise<TransportResponse> {
    try {
      return await this.deps.transport({
        method: req.method,
        url: baseUrl + path,
        headers: req.body === undefined ? { Accept: 'application/json' } : { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: req.body,
        connectTimeoutMs: req.connectTimeoutMs,
        totalTimeoutMs: req.totalTimeoutMs,
        signal: req.signal,
      });
    } catch (e) {
      throw translateFailure(e, 0);
    }
  }
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

function translateFailure(e: unknown, status: number): WriterError {
  if (e instanceof WriterError) return e;
  if (e instanceof TransportFailure) {
    switch (e.kind) {
      case 'aborted':
        return new WriterError('aborted');
      case 'timeout':
      case 'stalled':
        return new WriterError('timeout', { status });
      default:
        return new WriterError('unreachable', { status });
    }
  }
  return new WriterError('unreachable', { status });
}

function parseJson(res: TransportResponse): unknown {
  try {
    return JSON.parse(res.text);
  } catch {
    return undefined;
  }
}

/** 把一个普通响应解释成 JSON 结果或对应的错误。 */
function expectJson<T>(res: TransportResponse): T {
  const { status } = res;
  const json = parseJson(res);
  if (status >= 200 && status < 300) {
    if (json === undefined) {
      // 2xx 却不是 JSON：多半是隧道的拦截页 / 别的网站
      throw new WriterError(/html/i.test(res.contentType) || /^\s*</.test(res.text) ? 'not-writer' : 'bad-response', { status });
    }
    return json as T;
  }
  const detail =
    json && typeof json === 'object' && typeof (json as { error?: unknown }).error === 'string'
      ? cleanServerMessage((json as { error: string }).error)
      : undefined;
  if (status === 0) throw new WriterError('unreachable');
  if (status === 404) {
    // Next 对不存在的路由回 HTML 404：说明对面不是（这个版本的）写作服务
    throw new WriterError(json === undefined ? 'not-writer' : 'not-found', { status, detail });
  }
  if (status === 409) throw new WriterError('busy', { status, detail });
  if (status === 502 || status === 503 || status === 504 || (status >= 520 && status <= 530)) {
    throw new WriterError('service-down', { status });
  }
  if (json === undefined && status !== 500 && status !== 400) throw new WriterError('not-writer', { status });
  throw new WriterError('server', { status, detail });
}

const INFO_RANK: Record<string, number> = {
  'service-down': 4,
  'not-writer': 3,
  timeout: 2,
  unreachable: 1,
};

/** 几条地址都失败时，挑最能说明问题的那个错给用户看。 */
function pickMostInformative(errors: unknown[]): WriterError {
  let best: WriterError | null = null;
  for (const e of errors) {
    const err = e instanceof WriterError ? e : new WriterError('unreachable');
    if (!best || (INFO_RANK[err.kind] ?? 0) > (INFO_RANK[best.kind] ?? 0)) best = err;
  }
  return best ?? new WriterError('unreachable');
}
