/** chatStream：SSE 解析、三种兼容路径、错误分类、取消与空闲超时。 */
import { DEFAULT_AI_CONFIG, type AiConfig } from '../config';
import { AiError, chatComplete, chatStream, parseSseLine, type ChatMessage } from '../client';
import { aiErrorNeedsSettings, aiErrorText } from '../errorText';

const cfg: AiConfig = { ...DEFAULT_AI_CONFIG, apiKey: 'sk-secret-key' };
const msgs: ChatMessage[] = [{ role: 'user', content: 'hi' }];

const sse = (delta: string, finish: string | null = null) =>
  `data: ${JSON.stringify({ choices: [{ delta: { content: delta }, finish_reason: finish }] })}\n\n`;

/** 把若干字节块做成一个带 getReader() 的假 Response（可在块之间挂起/报错）。 */
function streamResponse(chunks: (Uint8Array | Error | 'hang')[], signal?: AbortSignal): Response {
  let i = 0;
  const reader = {
    read: async (): Promise<{ done: boolean; value?: Uint8Array }> => {
      if (i >= chunks.length) return { done: true };
      const c = chunks[i++];
      if (c === 'hang') {
        return new Promise((_, reject) => {
          signal?.addEventListener('abort', () => reject(new Error('The operation was aborted.')));
        });
      }
      if (c instanceof Error) throw c;
      return { done: false, value: c };
    },
    cancel: async () => undefined,
  };
  return { ok: true, status: 200, body: { getReader: () => reader } } as unknown as Response;
}

const bytes = (s: string) => new Uint8Array(Buffer.from(s, 'utf8'));

describe('parseSseLine', () => {
  it('parses delta / finish_reason / [DONE] and ignores everything else', () => {
    expect(parseSseLine(sse('你好').trim())).toEqual({ delta: '你好', finishReason: null, done: false });
    expect(parseSseLine('data: [DONE]')).toEqual({ delta: '', finishReason: null, done: true });
    expect(parseSseLine(sse('', 'stop').trim())).toEqual({ delta: '', finishReason: 'stop', done: false });
    expect(parseSseLine('')).toBeNull();
    expect(parseSseLine(': keep-alive')).toBeNull();
    expect(parseSseLine('event: message')).toBeNull();
    expect(parseSseLine('data: {not json')).toBeNull();
    // reasoning 模型的思考增量不算正文，只标记「在思考」
    expect(parseSseLine('data: {"choices":[{"delta":{"reasoning_content":"想"}}]}')).toEqual({
      delta: '', finishReason: null, done: false, reasoning: true,
    });
  });
});

describe('chatStream', () => {
  it('throws no-key without calling fetch', async () => {
    const fetchImpl = jest.fn();
    await expect(
      chatStream({ config: DEFAULT_AI_CONFIG, messages: msgs, onDelta: jest.fn(), fetchImpl: fetchImpl as unknown as typeof fetch }),
    ).rejects.toMatchObject({ kind: 'no-key' });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('streams deltas in order and returns the full content', async () => {
    const fetchImpl = jest.fn(async () =>
      streamResponse([bytes(sse('韩立')), bytes(sse('是主角') + sse('', 'stop') + 'data: [DONE]\n\n')]),
    ) as unknown as typeof fetch;
    const deltas: string[] = [];
    const r = await chatStream({ config: cfg, messages: msgs, onDelta: (d) => deltas.push(d), fetchImpl });
    expect(deltas).toEqual(['韩立', '是主角']);
    expect(r).toEqual({ content: '韩立是主角', finishReason: 'stop' });
    const [, init] = (fetchImpl as unknown as jest.Mock).mock.calls[0];
    expect(JSON.parse(init.body as string).stream).toBe(true);
  });

  it('never splits a multi-byte character across chunk boundaries', async () => {
    const all = bytes(sse('修仙之路漫漫') + 'data: [DONE]\n\n');
    // 一个字节一块喂进去：最坏情况
    const chunks = Array.from(all, (b) => new Uint8Array([b]));
    const fetchImpl = jest.fn(async () => streamResponse(chunks)) as unknown as typeof fetch;
    const deltas: string[] = [];
    const r = await chatStream({ config: cfg, messages: msgs, onDelta: (d) => deltas.push(d), fetchImpl });
    expect(r.content).toBe('修仙之路漫漫');
    expect(deltas.join('')).toBe('修仙之路漫漫');
    expect(deltas.join('')).not.toContain('�');
  });

  it('handles a final line without trailing newline and CRLF line endings', async () => {
    const body = sse('甲').replace(/\n/g, '\r\n') + sse('乙').trimEnd();
    const fetchImpl = jest.fn(async () => streamResponse([bytes(body)])) as unknown as typeof fetch;
    const r = await chatStream({ config: cfg, messages: msgs, onDelta: jest.fn(), fetchImpl });
    expect(r.content).toBe('甲乙');
  });

  it('falls back to res.text() when the runtime has no readable body (RN built-in fetch)', async () => {
    const fetchImpl = jest.fn(async () => ({
      ok: true, status: 200, body: undefined,
      text: async () => sse('一次') + sse('拿全') + 'data: [DONE]\n\n',
    })) as unknown as typeof fetch;
    const deltas: string[] = [];
    const r = await chatStream({ config: cfg, messages: msgs, onDelta: (d) => deltas.push(d), fetchImpl });
    expect(r.content).toBe('一次拿全');
    expect(deltas.join('')).toBe('一次拿全');
    expect(fetchImpl).toHaveBeenCalledTimes(1); // 不重发请求
  });

  it('accepts a plain (non-stream) JSON body from servers that ignore stream:true', async () => {
    const plain = JSON.stringify({ choices: [{ message: { content: '整段返回' }, finish_reason: 'stop' }] });
    const viaStream = jest.fn(async () => streamResponse([bytes(plain)])) as unknown as typeof fetch;
    const onDelta = jest.fn();
    expect(await chatStream({ config: cfg, messages: msgs, onDelta, fetchImpl: viaStream })).toEqual({
      content: '整段返回', finishReason: 'stop',
    });
    expect(onDelta).toHaveBeenCalledWith('整段返回');
    const viaText = jest.fn(async () => ({ ok: true, status: 200, text: async () => plain })) as unknown as typeof fetch;
    expect((await chatStream({ config: cfg, messages: msgs, onDelta: jest.fn(), fetchImpl: viaText })).content).toBe('整段返回');
  });

  it('maps an HTML page to not-ai-endpoint and other unparseable bodies (after one plain retry) to bad-response', async () => {
    const html = jest.fn(async () => streamResponse([bytes('<html>nope</html>')])) as unknown as typeof fetch;
    await expect(chatStream({ config: cfg, messages: msgs, onDelta: jest.fn(), fetchImpl: html })).rejects.toMatchObject({
      kind: 'not-ai-endpoint',
    });
    const junk = jest.fn(async () => streamResponse([bytes('nope nope')])) as unknown as typeof fetch;
    const retry = jest.fn(async () => ({ ok: true, status: 200, text: async () => 'still nope' })) as unknown as typeof fetch;
    await expect(
      chatStream({ config: cfg, messages: msgs, onDelta: jest.fn(), fetchImpl: junk, fallbackFetchImpl: retry }),
    ).rejects.toMatchObject({ kind: 'bad-response' });
    expect(retry).toHaveBeenCalledTimes(1);
  });

  it('classifies HTTP errors (401/403 auth, 402, 429, other) and redacts the key', async () => {
    const status = (code: number, message = 'x') =>
      jest.fn(async () => ({ ok: false, status: code, json: async () => ({ error: { message } }) })) as unknown as typeof fetch;
    const run = (f: typeof fetch) => chatStream({ config: cfg, messages: msgs, onDelta: jest.fn(), fetchImpl: f });
    await expect(run(status(401))).rejects.toMatchObject({ kind: 'auth', status: 401 });
    await expect(run(status(403))).rejects.toMatchObject({ kind: 'auth', status: 403 });
    await expect(run(status(402))).rejects.toMatchObject({ kind: 'insufficient-balance' });
    await expect(run(status(429))).rejects.toMatchObject({ kind: 'rate-limited' });
    await expect(run(status(500))).rejects.toMatchObject({ kind: 'http', status: 500 });
    const leaked = await run(status(400, 'bad key sk-secret-key')).catch((e: AiError) => e);
    expect((leaked as AiError).message).not.toContain('sk-secret-key');
  });

  it('chatComplete also reports 401 as auth', async () => {
    const f = jest.fn(async () => ({ ok: false, status: 401, json: async () => ({}) })) as unknown as typeof fetch;
    await expect(chatComplete({ config: cfg, messages: msgs, fetchImpl: f })).rejects.toMatchObject({ kind: 'auth' });
  });

  it('reports cancelled when the caller aborts mid-stream (even if the runtime throws a non-AbortError)', async () => {
    const ctrl = new AbortController();
    const fetchImpl = jest.fn(async (_u: unknown, init: RequestInit) =>
      streamResponse([bytes(sse('半句')), 'hang'], init.signal as AbortSignal),
    ) as unknown as typeof fetch;
    const deltas: string[] = [];
    const p = chatStream({
      config: cfg, messages: msgs, signal: ctrl.signal, fetchImpl,
      onDelta: (d) => { deltas.push(d); ctrl.abort(); },
    });
    await expect(p).rejects.toMatchObject({ kind: 'cancelled' });
    expect(deltas).toEqual(['半句']);
  });

  it('rejects immediately when the signal is already aborted', async () => {
    const ctrl = new AbortController();
    ctrl.abort();
    const fetchImpl = jest.fn();
    await expect(
      chatStream({ config: cfg, messages: msgs, signal: ctrl.signal, onDelta: jest.fn(), fetchImpl: fetchImpl as unknown as typeof fetch }),
    ).rejects.toMatchObject({ kind: 'cancelled' });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('times out when the stream goes idle', async () => {
    const fetchImpl = jest.fn(async (_u: unknown, init: RequestInit) =>
      streamResponse([bytes(sse('开头')), 'hang'], init.signal as AbortSignal),
    ) as unknown as typeof fetch;
    await expect(
      chatStream({ config: cfg, messages: msgs, onDelta: jest.fn(), fetchImpl, idleTimeoutMs: 20 }),
    ).rejects.toMatchObject({ kind: 'timeout' });
  });

  it('maps a mid-stream connection drop to network', async () => {
    const fetchImpl = jest.fn(async () => streamResponse([bytes(sse('开头')), new Error('socket closed')])) as unknown as typeof fetch;
    await expect(chatStream({ config: cfg, messages: msgs, onDelta: jest.fn(), fetchImpl })).rejects.toMatchObject({
      kind: 'network',
    });
  });
});

describe('aiErrorText (single source of user-facing AI error copy)', () => {
  it('gives a distinct, code-free sentence per failure', () => {
    const kinds: [AiError, RegExp][] = [
      [new AiError('no-key', ''), /API Key/],
      [new AiError('auth', '', 401), /失效|不对/],
      [new AiError('timeout', ''), /没有回应/],
      [new AiError('insufficient-balance', '', 402), /余额/],
      [new AiError('rate-limited', '', 429), /限流|频繁/],
      [new AiError('network', ''), /网络/],
      [new AiError('bad-response', ''), /服务地址/],
      [new AiError('not-ai-endpoint', ''), /网页/],
      [new AiError('empty-response', ''), /没有给出回答/],
      [new AiError('http', '', 404), /模型|接口/],
      [new AiError('http', '', 503), /稍后/],
    ];
    const seen = new Set<string>();
    for (const [err, re] of kinds) {
      const text = aiErrorText(err);
      expect(text).toMatch(re);
      expect(text).not.toMatch(/\d{3}/); // 不显示状态码
      seen.add(text);
    }
    expect(seen.size).toBe(kinds.length);
    expect(aiErrorText(new Error('boom'))).not.toContain('boom');
  });

  it('flags the errors that can only be fixed in settings', () => {
    expect(aiErrorNeedsSettings(new AiError('auth', '', 401))).toBe(true);
    expect(aiErrorNeedsSettings(new AiError('no-key', ''))).toBe(true);
    expect(aiErrorNeedsSettings(new AiError('http', '', 404))).toBe(true);
    expect(aiErrorNeedsSettings(new AiError('timeout', ''))).toBe(false);
    expect(aiErrorNeedsSettings(new AiError('http', '', 500))).toBe(false);
    expect(aiErrorNeedsSettings('x')).toBe(false);
  });
});
