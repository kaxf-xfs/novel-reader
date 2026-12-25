/** Node 上的传输层：fetch + 流式读取（设备上用的是 XHR，接口相同）。两个验证脚本共用。 */

import { TransportFailure, type Transport, type TransportFailureKind } from '../../src/lib/writer/transport';

export function createFetchTransport(): Transport {
  return async (req) => {
    const ac = new AbortController();
    let failure: TransportFailureKind | null = null;
    const abortWith = (k: TransportFailureKind) => {
      failure ??= k;
      ac.abort();
    };
    const onAbort = () => abortWith('aborted');
    req.signal?.addEventListener('abort', onAbort);
    if (req.signal?.aborted) abortWith('aborted');
    const connectTimer = setTimeout(() => abortWith('timeout'), req.connectTimeoutMs);
    const totalTimer = req.totalTimeoutMs ? setTimeout(() => abortWith('timeout'), req.totalTimeoutMs) : null;
    let idleTimer: ReturnType<typeof setTimeout> | null = null;
    const armIdle = () => {
      if (!req.idleTimeoutMs) return;
      if (idleTimer) clearTimeout(idleTimer);
      idleTimer = setTimeout(() => abortWith('stalled'), req.idleTimeoutMs);
    };
    try {
      const res = await fetch(req.url, { method: req.method, headers: req.headers, body: req.body, signal: ac.signal });
      clearTimeout(connectTimer);
      armIdle();
      const contentType = res.headers.get('content-type') ?? '';
      req.onHeaders?.(res.status, contentType);
      let text = '';
      const reader = res.body!.getReader();
      const dec = new TextDecoder();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        const piece = dec.decode(value, { stream: true });
        text += piece;
        armIdle();
        req.onChunk?.(piece);
      }
      return { status: res.status, contentType, text };
    } catch {
      throw new TransportFailure(failure ?? 'network');
    } finally {
      clearTimeout(connectTimer);
      if (totalTimer) clearTimeout(totalTimer);
      if (idleTimer) clearTimeout(idleTimer);
      req.signal?.removeEventListener('abort', onAbort);
    }
  };
}
