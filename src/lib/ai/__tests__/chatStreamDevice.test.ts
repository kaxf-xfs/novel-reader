/**
 * 真机（iOS + Hermes + expo/fetch）可能拿到的各种响应形态。
 *
 * 2026-12-26 真机问书报「AI 服务返回的内容无法识别」：根因是 Hermes 不支持 Symbol.species，
 * `buffer` 包的 Buffer 调 `subarray()` 得到的是普通 Uint8Array，`.toString('utf8')` 变成
 * 「100,97,116,97,…」这样的数字串，一行 `data:` 都认不出。Node/Jest 里 subarray 会保留 Buffer，
 * 所以旧测试全绿。这里用 `hermesSubarray()` 把 Jest 环境改成和 Hermes 一样再测。
 */
import { gzipSync } from 'zlib';

// 真机打包时 `buffer` 解析到 npm 的 feross/buffer（Metro 不认 Node 内置模块）；Jest 默认给的是
// Node 内置 Buffer（Node 24 的 Buffer.prototype 自带 subarray，测不出问题）。这里换成真机同款。
jest.mock('buffer', () => jest.requireActual('../../../../node_modules/buffer/index.js'));
// eslint-disable-next-line import/first
import { Buffer as DeviceBuffer } from 'buffer';

import { DEFAULT_AI_CONFIG, type AiConfig } from '../config';
import { AiError, chatComplete, chatStream, type ChatMessage } from '../client';
import { aiErrorNeedsSettings, aiErrorText } from '../errorText';

const KEY = 'sk-secret-key-123456';
const cfg: AiConfig = { ...DEFAULT_AI_CONFIG, apiKey: KEY };
const otherHost: AiConfig = { ...cfg, baseUrl: 'https://api.example.com/v1', model: 'some-reasoner' };
const msgs: ChatMessage[] = [{ role: 'user', content: 'hi' }];

const sse = (delta: string, finish: string | null = null) =>
  `data: ${JSON.stringify({ choices: [{ delta: { content: delta }, finish_reason: finish }] })}\n\n`;
const sseReasoning = (text: string) =>
  `data: ${JSON.stringify({ choices: [{ delta: { content: null, reasoning_content: text }, finish_reason: null }] })}\n\n`;
const DONE = 'data: [DONE]\n\n';
const bytes = (s: string) => new Uint8Array(Buffer.from(s, 'utf8'));

function streamResponse(
  chunks: Uint8Array[],
  headers: Record<string, string> = { 'content-type': 'text/event-stream; charset=utf-8' },
): Response {
  let i = 0;
  const reader = {
    read: async (): Promise<{ done: boolean; value?: Uint8Array }> =>
      i >= chunks.length ? { done: true } : { done: false, value: chunks[i++] },
    cancel: async () => undefined,
  };
  return {
    ok: true,
    status: 200,
    headers: { get: (k: string) => headers[k.toLowerCase()] ?? null },
    body: { getReader: () => reader },
  } as unknown as Response;
}

function jsonResponse(body: unknown, status = 200): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: (k: string) => (k.toLowerCase() === 'content-type' ? 'application/json' : null) },
    json: async () => body,
    text: async () => JSON.stringify(body),
  } as unknown as Response;
}

const plainAnswer = (content: unknown, extra: Record<string, unknown> = {}, finish = 'stop') => ({
  choices: [{ message: { role: 'assistant', content, ...extra }, finish_reason: finish }],
});

/** 让 Uint8Array（含 Buffer）的 subarray 像 Hermes 一样只返回普通 Uint8Array。 */
function hermesSubarray(): () => void {
  const original = Uint8Array.prototype.subarray;
  Uint8Array.prototype.subarray = function (this: Uint8Array, begin?: number, end?: number) {
    const view = original.call(this, begin, end);
    return new Uint8Array(view.buffer, view.byteOffset, view.byteLength);
  } as typeof original;
  return () => {
    Uint8Array.prototype.subarray = original;
  };
}

const asFetch = (fn: jest.Mock) => fn as unknown as typeof fetch;

describe('chatStream on device-like runtimes', () => {
  let restore: (() => void) | null = null;
  afterEach(() => {
    restore?.();
    restore = null;
  });

  it('parses SSE when TypedArray.subarray drops the Buffer subclass (Hermes)', async () => {
    restore = hermesSubarray();
    // 证明模拟生效：Buffer 的 subarray 现在 toString 出来是数字串
    expect(DeviceBuffer.from('data').subarray(0, 2).toString()).toBe('100,97');
    const fetchImpl = jest.fn(async () => streamResponse([bytes(sse('柳琴儿') + sse('是侍女')), bytes(sse('', 'stop') + DONE)]));
    const fallback = jest.fn();
    const deltas: string[] = [];
    const r = await chatStream({
      config: cfg, messages: msgs, onDelta: (d) => deltas.push(d), fetchImpl: asFetch(fetchImpl), fallbackFetchImpl: asFetch(fallback),
    });
    expect(r.content).toBe('柳琴儿是侍女');
    expect(deltas.join('')).toBe('柳琴儿是侍女');
    expect(fallback).not.toHaveBeenCalled();
  });

  it('keeps multi-byte characters intact byte-by-byte under Hermes semantics', async () => {
    restore = hermesSubarray();
    const all = bytes(sse('大帐春色') + DONE);
    const fetchImpl = jest.fn(async () => streamResponse(Array.from(all, (b) => new Uint8Array([b]))));
    const r = await chatStream({ config: cfg, messages: msgs, onDelta: jest.fn(), fetchImpl: asFetch(fetchImpl), fallbackFetchImpl: asFetch(jest.fn()) });
    expect(r.content).toBe('大帐春色');
  });

  it('handles CRLF, several lines in one chunk and lines split across chunks', async () => {
    restore = hermesSubarray();
    const body = (sse('甲') + sse('乙') + sse('丙') + DONE).replace(/\n/g, '\r\n');
    const raw = bytes(body);
    const cut1 = 7;
    const cut2 = raw.length - 20;
    const fetchImpl = jest.fn(async () =>
      streamResponse([raw.slice(0, cut1), raw.slice(cut1, cut2), raw.slice(cut2)]),
    );
    const r = await chatStream({ config: cfg, messages: msgs, onDelta: jest.fn(), fetchImpl: asFetch(fetchImpl), fallbackFetchImpl: asFetch(jest.fn()) });
    expect(r.content).toBe('甲乙丙');
  });

  it('empty stream body → silently retries once without streaming', async () => {
    const fetchImpl = jest.fn(async () => streamResponse([]));
    const fallback = jest.fn(async () => jsonResponse(plainAnswer('改用普通请求拿到的回答')));
    const deltas: string[] = [];
    const r = await chatStream({
      config: cfg, messages: msgs, onDelta: (d) => deltas.push(d), fetchImpl: asFetch(fetchImpl), fallbackFetchImpl: asFetch(fallback),
    });
    expect(r.content).toBe('改用普通请求拿到的回答');
    expect(r.viaFallback).toBe(true);
    expect(deltas.join('')).toBe('改用普通请求拿到的回答');
    expect(fallback).toHaveBeenCalledTimes(1);
    const body = JSON.parse((fallback.mock.calls[0] as unknown as [string, RequestInit])[1].body as string);
    expect(body.stream).toBe(false);
  });

  it('empty text() body (runtime without readable stream) → retries once without streaming', async () => {
    const fetchImpl = jest.fn(async () => ({ ok: true, status: 200, headers: { get: () => null }, text: async () => '' }));
    const fallback = jest.fn(async () => jsonResponse(plainAnswer('好的')));
    const r = await chatStream({ config: cfg, messages: msgs, onDelta: jest.fn(), fetchImpl: asFetch(fetchImpl), fallbackFetchImpl: asFetch(fallback) });
    expect(r.content).toBe('好的');
  });

  it('gzip bytes the runtime failed to decompress → retries once without streaming', async () => {
    const fetchImpl = jest.fn(async () => streamResponse([new Uint8Array(gzipSync(Buffer.from(sse('x') + DONE)))]));
    const fallback = jest.fn(async () => jsonResponse(plainAnswer('解压不了也能答')));
    const r = await chatStream({ config: cfg, messages: msgs, onDelta: jest.fn(), fetchImpl: asFetch(fetchImpl), fallbackFetchImpl: asFetch(fallback) });
    expect(r.content).toBe('解压不了也能答');
  });

  it('both stream and retry unusable → bad-response carrying a redacted diagnostic', async () => {
    const fetchImpl = jest.fn(async () => streamResponse([bytes(`{"weird":true,"token":"${KEY}"}`)], { 'content-type': 'application/json' }));
    const fallback = jest.fn(async () => jsonResponse({ weird: true }));
    const err = (await chatStream({
      config: cfg, messages: msgs, onDelta: jest.fn(), fetchImpl: asFetch(fetchImpl), fallbackFetchImpl: asFetch(fallback),
    }).catch((e) => e)) as AiError;
    expect(err).toBeInstanceOf(AiError);
    expect(err.kind).toBe('bad-response');
    expect(err.detail).toBeTruthy();
    expect(err.detail).toContain('weird');
    expect(err.detail).not.toContain(KEY);
  });

  it('HTML page (wrong address) → not-ai-endpoint, no pointless retry, detail shows type + head', async () => {
    const html = '<!DOCTYPE html><html><head><title>Welcome</title></head><body>hello</body></html>';
    const fetchImpl = jest.fn(async () => streamResponse([bytes(html)], { 'content-type': 'text/html; charset=utf-8' }));
    const fallback = jest.fn();
    const err = (await chatStream({
      config: cfg, messages: msgs, onDelta: jest.fn(), fetchImpl: asFetch(fetchImpl), fallbackFetchImpl: asFetch(fallback),
    }).catch((e) => e)) as AiError;
    expect(err.kind).toBe('not-ai-endpoint');
    expect(fallback).not.toHaveBeenCalled();
    expect(err.detail).toContain('text/html');
    expect(err.detail).toContain('<!DOCTYPE html>');
    expect(aiErrorText(err)).toMatch(/网页/);
    expect(aiErrorNeedsSettings(err)).toBe(true);
  });

  it('reasoning model: reports thinking, then streams the answer', async () => {
    const fetchImpl = jest.fn(async () =>
      streamResponse([bytes(sseReasoning('先想想') + sseReasoning('再想想')), bytes(sse('答案') + DONE)]),
    );
    const onReasoning = jest.fn();
    const r = await chatStream({
      config: otherHost, messages: msgs, onDelta: jest.fn(), onReasoning, fetchImpl: asFetch(fetchImpl), fallbackFetchImpl: asFetch(jest.fn()),
    });
    expect(r.content).toBe('答案');
    expect(onReasoning).toHaveBeenCalledTimes(1);
  });

  it('reasoning only, no answer text → one non-stream retry; still empty → empty-response (never an empty answer)', async () => {
    const fetchImpl = jest.fn(async () => streamResponse([bytes(sseReasoning('想了很久') + sse('', 'length') + DONE)]));
    const fallback = jest.fn(async () => jsonResponse(plainAnswer('', { reasoning_content: '还在想' }, 'length')));
    const err = (await chatStream({
      config: otherHost, messages: msgs, onDelta: jest.fn(), fetchImpl: asFetch(fetchImpl), fallbackFetchImpl: asFetch(fallback),
    }).catch((e) => e)) as AiError;
    expect(fallback).toHaveBeenCalledTimes(1);
    expect(err.kind).toBe('empty-response');
    expect(aiErrorText(err)).toMatch(/没有给出回答/);
  });

  it('turns DeepSeek thinking off on the official host only', async () => {
    const ds = jest.fn(async () => streamResponse([bytes(sse('a') + DONE)]));
    await chatStream({ config: cfg, messages: msgs, onDelta: jest.fn(), fetchImpl: asFetch(ds) });
    const dsBody = JSON.parse((ds.mock.calls[0] as unknown as [string, RequestInit])[1].body as string);
    expect(dsBody.thinking).toEqual({ type: 'disabled' });

    const other = jest.fn(async () => streamResponse([bytes(sse('a') + DONE)]));
    await chatStream({ config: otherHost, messages: msgs, onDelta: jest.fn(), fetchImpl: asFetch(other) });
    const otherBody = JSON.parse((other.mock.calls[0] as unknown as [string, RequestInit])[1].body as string);
    expect(otherBody.thinking).toBeUndefined();
  });

  it('does not retry once part of the answer has already been shown', async () => {
    const fetchImpl = jest.fn(async () => streamResponse([bytes(sse('半截'))]));
    const fallback = jest.fn();
    const r = await chatStream({ config: cfg, messages: msgs, onDelta: jest.fn(), fetchImpl: asFetch(fetchImpl), fallbackFetchImpl: asFetch(fallback) });
    expect(r.content).toBe('半截');
    expect(fallback).not.toHaveBeenCalled();
  });
});

describe('chatComplete response shapes', () => {
  it('empty content after thinking → empty-response, not a silent empty string', async () => {
    const f = jest.fn(async () => jsonResponse(plainAnswer('', { reasoning_content: '想完了' }, 'length')));
    await expect(chatComplete({ config: otherHost, messages: msgs, fetchImpl: asFetch(f) })).rejects.toMatchObject({ kind: 'empty-response' });
  });

  it('null content → empty-response', async () => {
    const f = jest.fn(async () => jsonResponse(plainAnswer(null)));
    await expect(chatComplete({ config: otherHost, messages: msgs, fetchImpl: asFetch(f) })).rejects.toMatchObject({ kind: 'empty-response' });
  });

  it('empty content cut by length without thinking stays a length signal (codex splits on it)', async () => {
    const f = jest.fn(async () => jsonResponse(plainAnswer('', {}, 'length')));
    const r = await chatComplete({ config: otherHost, messages: msgs, fetchImpl: asFetch(f) });
    expect(r).toEqual({ content: '', finishReason: 'length' });
  });

  it('HTML page → not-ai-endpoint with diagnostic', async () => {
    const f = jest.fn(async () => ({
      ok: true,
      status: 200,
      headers: { get: (k: string) => (k.toLowerCase() === 'content-type' ? 'text/html' : null) },
      text: async () => '<html><body>login</body></html>',
    }));
    const err = (await chatComplete({ config: cfg, messages: msgs, fetchImpl: asFetch(f) }).catch((e) => e)) as AiError;
    expect(err.kind).toBe('not-ai-endpoint');
    expect(err.detail).toContain('login');
  });

  it('HTTP error carries status + body head in detail (redacted), not in the user text', async () => {
    const f = jest.fn(async () => jsonResponse({ error: { message: `Model Not Exist for ${KEY}` } }, 400));
    const err = (await chatComplete({ config: cfg, messages: msgs, fetchImpl: asFetch(f) }).catch((e) => e)) as AiError;
    expect(err.kind).toBe('http');
    expect(err.detail).toContain('400');
    expect(err.detail).toContain('Model Not Exist');
    expect(err.detail).not.toContain(KEY);
    expect(aiErrorText(err)).not.toContain('Model Not Exist');
  });

  it('4xx HTML page (e.g. www.deepseek.com answers 403 HTML) → not-ai-endpoint, not "bad key"', async () => {
    const page = (status: number) =>
      jest.fn(async () => ({
        ok: false,
        status,
        headers: { get: (k: string) => (k.toLowerCase() === 'content-type' ? 'text/html' : null) },
        text: async () => '<!DOCTYPE HTML><HTML><TITLE>ERROR</TITLE></HTML>',
      }));
    await expect(chatComplete({ config: cfg, messages: msgs, fetchImpl: asFetch(page(403)) })).rejects.toMatchObject({ kind: 'not-ai-endpoint', status: 403 });
    await expect(chatStream({ config: cfg, messages: msgs, onDelta: jest.fn(), fetchImpl: asFetch(page(404)) })).rejects.toMatchObject({ kind: 'not-ai-endpoint' });
    // 网关 5xx 网页仍是「服务暂时出问题」
    await expect(chatComplete({ config: cfg, messages: msgs, fetchImpl: asFetch(page(502)) })).rejects.toMatchObject({ kind: 'http', status: 502 });
  });

  it('sends thinking:disabled to DeepSeek only', async () => {
    const f = jest.fn(async () => jsonResponse(plainAnswer('ok')));
    await chatComplete({ config: cfg, messages: msgs, fetchImpl: asFetch(f) });
    await chatComplete({ config: otherHost, messages: msgs, fetchImpl: asFetch(f) });
    const bodies = f.mock.calls.map((c) => JSON.parse((c as unknown as [string, RequestInit])[1].body as string));
    expect(bodies[0].thinking).toEqual({ type: 'disabled' });
    expect(bodies[1].thinking).toBeUndefined();
  });
});

describe('caller-chosen params and fallback options (roleplay)', () => {
  const bodyOf = (f: jest.Mock, i: number) => JSON.parse((f.mock.calls[i] as unknown as [string, RequestInit])[1].body as string);

  it('extraBody wins over the default thinking:disabled, on both the stream and its fallback', async () => {
    const stream = jest.fn(async () => streamResponse([]));
    const fallback = jest.fn(async () => jsonResponse(plainAnswer('整段')));
    const onFallback = jest.fn();
    const r = await chatStream({
      config: cfg, messages: msgs, onDelta: jest.fn(), fetchImpl: asFetch(stream), fallbackFetchImpl: asFetch(fallback),
      extraBody: { thinking: { type: 'enabled' }, reasoning_effort: 'high' }, onFallback,
    });
    expect(r).toMatchObject({ content: '整段', viaFallback: true });
    expect(onFallback).toHaveBeenCalledTimes(1);
    expect(bodyOf(stream, 0)).toMatchObject({ stream: true, thinking: { type: 'enabled' }, reasoning_effort: 'high' });
    expect(bodyOf(fallback, 0)).toMatchObject({ stream: false, thinking: { type: 'enabled' }, reasoning_effort: 'high' });

    const plain = jest.fn(async () => jsonResponse(plainAnswer('ok')));
    await chatComplete({ config: cfg, messages: msgs, fetchImpl: asFetch(plain), extraBody: { thinking: { type: 'enabled' } } });
    expect(bodyOf(plain, 0).thinking).toEqual({ type: 'enabled' });
  });

  it('resendWhenEmpty:false — reasoning-only stream returns empty instead of paying for a second request', async () => {
    const stream = jest.fn(async () => streamResponse([bytes(sseReasoning('想') + DONE)]));
    const fallback = jest.fn();
    const onFallback = jest.fn();
    const r = await chatStream({
      config: cfg, messages: msgs, onDelta: jest.fn(), fetchImpl: asFetch(stream), fallbackFetchImpl: asFetch(fallback),
      resendWhenEmpty: false, onFallback,
    });
    expect(r.content).toBe('');
    expect(fallback).not.toHaveBeenCalled();
    expect(onFallback).not.toHaveBeenCalled();
  });

  it('resendWhenEmpty:false still falls back when nothing readable arrived at all', async () => {
    const stream = jest.fn(async () => streamResponse([]));
    const fallback = jest.fn(async () => jsonResponse(plainAnswer('整段')));
    const r = await chatStream({
      config: cfg, messages: msgs, onDelta: jest.fn(), fetchImpl: asFetch(stream), fallbackFetchImpl: asFetch(fallback), resendWhenEmpty: false,
    });
    expect(r).toMatchObject({ content: '整段', viaFallback: true });
  });
});
