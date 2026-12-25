/**
 * 假的传输层：测试和界面预览用它冒充 ai-writer 后端，不发真请求。
 *
 * 一个 handler 决定每个请求怎么回：普通 JSON、一段 SSE（可以中途断线 / 挂住不动）、
 * 或者直接连不上。
 */

import { TransportFailure, type Transport, type TransportRequest } from '../transport';

export interface FakeRequest {
  method: string;
  /** 不带域名和查询串的路径。 */
  path: string;
  query: Record<string, string>;
  body: unknown;
  baseUrl: string;
}

export interface SseStep {
  event?: string;
  data: unknown;
  /** 发这条之前等多久（毫秒）。 */
  delayMs?: number;
}

export type FakeReply =
  | { status?: number; json: unknown }
  | { status?: number; text: string; contentType?: string }
  | {
      sse: SseStep[] | AsyncIterable<SseStep>;
      /** 发完第 N 条后断线（模拟隧道掉线 / 切后台）。 */
      dropAfter?: number;
      /** 发完之后不关流（模拟后端还在忙）。 */
      hang?: boolean;
    }
  | { fail: 'network' | 'timeout' };

export type FakeHandler = (req: FakeRequest) => FakeReply | Promise<FakeReply>;

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export function parseFakeRequest(req: TransportRequest): FakeRequest {
  const m = /^(https?:\/\/[^/]+)([^?]*)(?:\?(.*))?$/.exec(req.url);
  const baseUrl = m?.[1] ?? '';
  const path = m?.[2] || '/';
  const query: Record<string, string> = {};
  for (const pair of (m?.[3] ?? '').split('&')) {
    if (!pair) continue;
    const [k, v = ''] = pair.split('=');
    query[decodeURIComponent(k)] = decodeURIComponent(v);
  }
  let body: unknown;
  try {
    body = req.body ? JSON.parse(req.body) : undefined;
  } catch {
    body = req.body;
  }
  return { method: req.method, path, query, body, baseUrl };
}

export function encodeSse(step: SseStep): string {
  return `${step.event ? `event: ${step.event}\n` : ''}data: ${JSON.stringify(step.data)}\n\n`;
}

export function createFakeTransport(handler: FakeHandler, log?: FakeRequest[]): Transport {
  return async (req) => {
    if (req.signal?.aborted) throw new TransportFailure('aborted');
    const parsed = parseFakeRequest(req);
    log?.push(parsed);
    const reply = await handler(parsed);
    if (req.signal?.aborted) throw new TransportFailure('aborted');

    if ('fail' in reply) throw new TransportFailure(reply.fail);

    if ('sse' in reply) {
      req.onHeaders?.(200, 'text/event-stream');
      let sent = 0;
      let text = '';
      const iterable: AsyncIterable<SseStep> | SseStep[] = reply.sse;
      for await (const step of iterable as AsyncIterable<SseStep>) {
        if (step.delayMs) await sleep(step.delayMs);
        if (req.signal?.aborted) throw new TransportFailure('aborted');
        const chunk = encodeSse(step);
        text += chunk;
        req.onChunk?.(chunk);
        sent += 1;
        if (reply.dropAfter !== undefined && sent >= reply.dropAfter) throw new TransportFailure('network');
      }
      if (reply.hang) {
        if (req.signal?.aborted) throw new TransportFailure('aborted');
        await new Promise<void>((_, reject) => {
          req.signal?.addEventListener('abort', () => reject(new TransportFailure('aborted')));
        });
      }
      return { status: 200, contentType: 'text/event-stream', text };
    }

    const status = reply.status ?? 200;
    if ('json' in reply) {
      const text = JSON.stringify(reply.json);
      req.onHeaders?.(status, 'application/json');
      return { status, contentType: 'application/json', text };
    }
    req.onHeaders?.(status, reply.contentType ?? 'text/html');
    return { status, contentType: reply.contentType ?? 'text/html', text: reply.text };
  };
}

/** 探路接口的标准回答。 */
export const PROBE_OK = { json: { fontSize: 17, lineHeight: 1.8 } };
