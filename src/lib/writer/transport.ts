/**
 * AI 写作功能区：最底层的 HTTP 抽象。
 *
 * 所有网络请求（普通 JSON 和流式 SSE）都走同一个 `Transport` 函数，测试里换成
 * 假的即可。设备上的实现是 `xhrTransport`：React Native 的 fetch 读不了流式响应，
 * 但 XMLHttpRequest 的 onprogress 能拿到增量文本，纯 JS、不需要新的原生模块
 * （本项目日常更新走 JS-only OTA，加原生模块要重出安装包）。
 */

export interface TransportRequest {
  method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  url: string;
  headers?: Record<string, string>;
  body?: string;
  /** 等到响应头的最长时间。 */
  connectTimeoutMs: number;
  /** 整个请求的最长时间；流式请求不设（靠 idleTimeoutMs）。 */
  totalTimeoutMs?: number;
  /** 流式：这么久没有任何新数据就判为断流。 */
  idleTimeoutMs?: number;
  signal?: AbortSignal;
  /** 流式：每来一段新文本调一次（已按 UTF-8 解码）。 */
  onChunk?: (text: string) => void;
  /** 流式：拿到响应头（状态码）时调一次。 */
  onHeaders?: (status: number, contentType: string) => void;
}

export interface TransportResponse {
  status: number;
  contentType: string;
  /** 完整响应文本（流式请求也给，方便读错误体）。 */
  text: string;
}

export type TransportFailureKind = 'network' | 'timeout' | 'stalled' | 'aborted';

export class TransportFailure extends Error {
  readonly kind: TransportFailureKind;
  constructor(kind: TransportFailureKind) {
    super(kind);
    this.name = 'TransportFailure';
    this.kind = kind;
  }
}

export type Transport = (req: TransportRequest) => Promise<TransportResponse>;

/** XHR 的最小形状（方便测试里塞假的）。 */
interface XhrLike {
  open(method: string, url: string, async: boolean): void;
  setRequestHeader(name: string, value: string): void;
  send(body?: string | null): void;
  abort(): void;
  getResponseHeader(name: string): string | null;
  readyState: number;
  status: number;
  responseText: string;
  responseType: string;
  onreadystatechange: (() => void) | null;
  onprogress: (() => void) | null;
  onload: (() => void) | null;
  onerror: (() => void) | null;
  onabort: (() => void) | null;
  ontimeout: (() => void) | null;
}

export function createXhrTransport(
  makeXhr: () => XhrLike = () => new XMLHttpRequest() as unknown as XhrLike,
): Transport {
  return (req) =>
    new Promise<TransportResponse>((resolve, reject) => {
      if (req.signal?.aborted) {
        reject(new TransportFailure('aborted'));
        return;
      }
      const xhr = makeXhr();
      let settled = false;
      let delivered = 0;
      let headersSeen = false;
      let connectTimer: ReturnType<typeof setTimeout> | null = null;
      let totalTimer: ReturnType<typeof setTimeout> | null = null;
      let idleTimer: ReturnType<typeof setTimeout> | null = null;

      const clearTimers = () => {
        if (connectTimer) clearTimeout(connectTimer);
        if (totalTimer) clearTimeout(totalTimer);
        if (idleTimer) clearTimeout(idleTimer);
        connectTimer = totalTimer = idleTimer = null;
      };
      const onAbortSignal = () => fail('aborted');
      const finish = () => {
        settled = true;
        clearTimers();
        req.signal?.removeEventListener('abort', onAbortSignal);
      };
      const fail = (kind: TransportFailureKind) => {
        if (settled) return;
        finish();
        try {
          xhr.abort();
        } catch {
          /* 已经结束 */
        }
        reject(new TransportFailure(kind));
      };
      const armIdle = () => {
        if (!req.idleTimeoutMs) return;
        if (idleTimer) clearTimeout(idleTimer);
        idleTimer = setTimeout(() => fail('stalled'), req.idleTimeoutMs);
      };
      const noteHeaders = () => {
        if (headersSeen || xhr.readyState < 2) return;
        headersSeen = true;
        if (connectTimer) clearTimeout(connectTimer);
        connectTimer = null;
        armIdle();
        req.onHeaders?.(xhr.status, xhr.getResponseHeader('content-type') ?? '');
      };
      const flush = () => {
        if (!req.onChunk) return;
        let text = '';
        try {
          text = xhr.responseText ?? '';
        } catch {
          return;
        }
        if (text.length > delivered) {
          const piece = text.slice(delivered);
          delivered = text.length;
          armIdle();
          req.onChunk(piece);
        }
      };

      xhr.onreadystatechange = () => {
        if (settled) return;
        noteHeaders();
        if (xhr.readyState >= 3) flush();
      };
      xhr.onprogress = () => {
        if (settled) return;
        noteHeaders();
        flush();
      };
      xhr.onload = () => {
        if (settled) return;
        noteHeaders();
        flush();
        finish();
        let text = '';
        try {
          text = xhr.responseText ?? '';
        } catch {
          /* 留空 */
        }
        resolve({ status: xhr.status, contentType: xhr.getResponseHeader('content-type') ?? '', text });
      };
      xhr.onerror = () => fail('network');
      xhr.ontimeout = () => fail('timeout');
      // 系统掐掉的请求（切后台等）也会走 onabort：只有我们自己取消的才算 aborted，其余按断线处理
      xhr.onabort = () => fail(req.signal?.aborted ? 'aborted' : 'network');

      try {
        xhr.open(req.method, req.url, true);
        xhr.responseType = 'text';
        for (const [k, v] of Object.entries(req.headers ?? {})) xhr.setRequestHeader(k, v);
        req.signal?.addEventListener('abort', onAbortSignal);
        connectTimer = setTimeout(() => fail('timeout'), req.connectTimeoutMs);
        if (req.totalTimeoutMs) totalTimer = setTimeout(() => fail('timeout'), req.totalTimeoutMs);
        xhr.send(req.body ?? null);
      } catch {
        fail('network');
      }
    });
}
