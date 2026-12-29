// 真机打包时 `buffer` 是 npm 的 feross/buffer；换成同款，下面「Hermes 解码」那条才测得出问题。
jest.mock('buffer', () => jest.requireActual('../../../../node_modules/buffer/index.js'));

import { FINE_MODEL, complete, generate, isStreamBroken, resetStreamState, resolveModel } from '../engine';
import { TEST_CONFIG, fakeFetch } from '../testing/fixtures';

beforeEach(() => resetStreamState());

describe('resolveModel', () => {
  it('DeepSeek 快档：读者配置的模型 + 思考，不传 temperature', () => {
    const m = resolveModel(TEST_CONFIG, 'fast', 'chat');
    expect(m.config.model).toBe(TEST_CONFIG.model);
    expect(m.extraBody).toEqual({ thinking: { type: 'enabled' } });
    expect(m.temperature).toBeUndefined();
    expect(m.thinking).toBe(true);
  });

  it('DeepSeek 精档：换成 Pro；番外用高强度思考，对话用低强度', () => {
    const chat = resolveModel(TEST_CONFIG, 'fine', 'chat');
    const story = resolveModel(TEST_CONFIG, 'fine', 'story');
    expect(chat.config.model).toBe(FINE_MODEL);
    expect(chat.extraBody).toEqual({ thinking: { type: 'enabled' }, reasoning_effort: 'low' });
    expect(story.extraBody).toEqual({ thinking: { type: 'enabled' }, reasoning_effort: 'high' });
    expect(story.maxTokens).toBeGreaterThanOrEqual(30000);
  });

  it('立传不看文笔档，一律 Pro + 低强度思考；行动卡一律 Pro、不思考', () => {
    expect(resolveModel(TEST_CONFIG, 'fast', 'dossier')).toEqual(resolveModel(TEST_CONFIG, 'fine', 'dossier'));
    expect(resolveModel(TEST_CONFIG, 'fast', 'dossier').config.model).toBe(FINE_MODEL);
    const cards = resolveModel(TEST_CONFIG, 'fine', 'cards');
    expect(cards.config.model).toBe(FINE_MODEL);
    expect(cards.extraBody).toEqual({ thinking: { type: 'disabled' } });
  });

  it('番外替对方算账：不看文笔档，一律 Pro、不思考、温度比出卡低，篇幅只够几句话', () => {
    for (const q of ['fast', 'fine'] as const) {
      const m = resolveModel(TEST_CONFIG, q, 'weigh');
      expect(m.config.model).toBe(FINE_MODEL);
      expect(m.extraBody).toEqual({ thinking: { type: 'disabled' } });
      expect(m.thinking).toBe(false);
      expect(m.temperature).toBeLessThan(1);
      expect(m.maxTokens).toBeLessThanOrEqual(1000);
    }
  });

  it('整理设定：不看文笔档，一律 Pro、不思考、低温度，长度放得下一整段设定', () => {
    for (const q of ['fast', 'fine'] as const) {
      const m = resolveModel(TEST_CONFIG, q, 'tidy');
      expect(m.config.model).toBe(FINE_MODEL);
      expect(m.extraBody).toEqual({ thinking: { type: 'disabled' } });
      expect(m.thinking).toBe(false);
      expect(m.temperature).toBeLessThanOrEqual(0.3);
      expect(m.maxTokens).toBeGreaterThanOrEqual(2000);
    }
  });

  it('别家的服务：原样用读者配置的模型，不加任何额外参数', () => {
    const other = { ...TEST_CONFIG, baseUrl: 'https://api.example.com/v1', model: 'some-model' };
    expect(resolveModel(other, 'fine', 'tidy').temperature).toBeLessThanOrEqual(0.3);
    for (const task of ['chat', 'story', 'dossier', 'cards', 'tidy', 'weigh'] as const) {
      const m = resolveModel(other, 'fine', task);
      expect(m.config.model).toBe('some-model');
      expect(m.extraBody).toEqual({});
      expect(m.thinking).toBe(false);
    }
  });
});

/** 一个真正按字节块读的流式响应（expo/fetch 的样子）。 */
function byteStream(chunks: Uint8Array[]): Response {
  let i = 0;
  const reader = {
    read: async () => (i >= chunks.length ? { done: true, value: undefined } : { done: false, value: chunks[i++] }),
    cancel: async () => undefined,
  };
  return { ok: true, status: 200, headers: { get: () => 'text/event-stream' }, body: { getReader: () => reader } } as unknown as Response;
}

/** 模拟 Hermes：Uint8Array.subarray 不保留 Buffer 原型（2026-12-26 真机问书解出数字串的根因）。 */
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

describe('generate（流式不通就退回整段）', () => {
  const model = resolveModel(TEST_CONFIG, 'fast', 'chat');
  const fine = resolveModel(TEST_CONFIG, 'fine', 'story');
  const messages = [{ role: 'user' as const, content: '在吗' }];

  it('正常：一次请求，带上思考开关，逐段回调', async () => {
    const { fetch, requests } = fakeFetch(() => '在。');
    const deltas: string[] = [];
    const res = await generate({ model, messages, fetchStream: fetch, fetchPlain: fetch, onDelta: (d) => deltas.push(d) });
    expect(res).toMatchObject({ content: '在。', streamed: true });
    expect(deltas.join('')).toBe('在。');
    expect(requests).toHaveLength(1);
    expect(requests[0].body).toMatchObject({ stream: true, thinking: { type: 'enabled' } });
    expect(requests[0].body.temperature).toBeUndefined();
    expect(isStreamBroken()).toBe(false);
  });

  it('官方 DeepSeek 地址上 client 默认「关思考」，入戏的档位照样盖过它（快、精、立传都开，出卡才关）', async () => {
    expect(TEST_CONFIG.baseUrl).toBe('https://api.deepseek.com');
    const { fetch, requests } = fakeFetch(() => '好');
    await generate({ model, messages, fetchStream: fetch, fetchPlain: fetch, onDelta: () => undefined });
    await generate({ model: fine, messages, fetchStream: fetch, fetchPlain: fetch, onDelta: () => undefined });
    await complete({ model: resolveModel(TEST_CONFIG, 'fast', 'dossier'), messages, fetchPlain: fetch });
    await complete({ model: resolveModel(TEST_CONFIG, 'fast', 'cards'), messages, fetchPlain: fetch });
    expect(requests.map((r) => r.body.thinking)).toEqual([
      { type: 'enabled' },
      { type: 'enabled' },
      { type: 'enabled' },
      { type: 'disabled' },
    ]);
    expect(requests[1].body).toMatchObject({ model: FINE_MODEL, reasoning_effort: 'high', max_tokens: 32768 });
  });

  it('流式读不出东西、一个字都没收到：只改发一次整段（思考参数不丢），并记住之后直接走整段', async () => {
    let whole = 0;
    const { fetch, requests } = fakeFetch((req) => (req.body.stream ? { sse: 'x' } : '整段的回答'));
    const deltas: string[] = [];
    const res = await generate({ model: fine, messages, fetchStream: fetch, fetchPlain: fetch, onDelta: (d) => deltas.push(d), onWhole: () => (whole += 1) });
    expect(res).toMatchObject({ content: '整段的回答', streamed: false });
    expect(deltas).toEqual(['整段的回答']);
    expect(whole).toBe(1);
    expect(requests.map((r) => r.body.stream)).toEqual([true, false]);
    expect(requests[1].body).toMatchObject({ model: FINE_MODEL, thinking: { type: 'enabled' }, reasoning_effort: 'high' });
    expect(isStreamBroken()).toBe(true);

    const again = await generate({ model, messages, fetchStream: fetch, fetchPlain: fetch, onDelta: () => undefined });
    expect(again.streamed).toBe(false);
    expect(requests.map((r) => r.body.stream)).toEqual([true, false, false]);
  });

  it('流式那一下网络就断了：同样只退回一次整段', async () => {
    const { fetch, requests } = fakeFetch((req) => (req.body.stream ? new Error('socket hang up') : '好'));
    const res = await generate({ model, messages, fetchStream: fetch, fetchPlain: fetch, onDelta: () => undefined });
    expect(res).toMatchObject({ content: '好', streamed: false });
    expect(requests).toHaveLength(2);
  });

  it('地址返回的是网页：不重发，照实报', async () => {
    const { fetch, requests } = fakeFetch(() => ({ sse: '<html>坏了</html>' }));
    await expect(generate({ model, messages, fetchStream: fetch, fetchPlain: fetch, onDelta: () => undefined })).rejects.toMatchObject({ kind: 'not-ai-endpoint' });
    expect(requests).toHaveLength(1);
    expect(isStreamBroken()).toBe(false);
  });

  it('流是通的、只是模型没写出正文：不重发（重发要再花一遍钱），也不记成「流式不通」', async () => {
    const empty = 'data: {"choices":[{"delta":{"content":null,"reasoning_content":"想"}}]}\n\ndata: [DONE]\n';
    const { fetch, requests } = fakeFetch((req) => (req.body.stream ? { sse: empty } : '好'));
    const res = await generate({ model, messages, fetchStream: fetch, fetchPlain: fetch, onDelta: () => undefined });
    expect(res).toMatchObject({ content: '', streamed: true });
    expect(requests).toHaveLength(1);
    expect(isStreamBroken()).toBe(false);
  });

  it('思考到一半连接断了：不重发，报网络错误（已经花的思考钱不再花一遍）', async () => {
    const enc = new TextEncoder();
    let n = 0;
    const f = (async () => {
      n += 1;
      let i = 0;
      const reader = {
        read: async () => {
          if (i++ === 0) return { done: false, value: enc.encode('data: {"choices":[{"delta":{"content":null,"reasoning_content":"想"}}]}\n\n') };
          throw new Error('connection lost');
        },
        cancel: async () => undefined,
      };
      return { ok: true, status: 200, headers: { get: () => 'text/event-stream' }, body: { getReader: () => reader } } as unknown as Response;
    }) as unknown as typeof fetch;
    await expect(generate({ model, messages, fetchStream: f, fetchPlain: f, onDelta: () => undefined })).rejects.toMatchObject({ kind: 'network' });
    expect(n).toBe(1);
  });

  it('断网（流式和整段都失败）：一共只发两次，不叠成三次；不记成「流式不通」，网好了照常走流式', async () => {
    let online = false;
    const { fetch, requests } = fakeFetch(() => (online ? '好了' : new Error('offline')));
    await expect(generate({ model, messages, fetchStream: fetch, fetchPlain: fetch, onDelta: () => undefined })).rejects.toMatchObject({ kind: 'network' });
    expect(requests).toHaveLength(2);
    expect(isStreamBroken()).toBe(false);
    online = true;
    const res = await generate({ model, messages, fetchStream: fetch, fetchPlain: fetch, onDelta: () => undefined });
    expect(res.streamed).toBe(true);
    expect(requests.map((r) => r.body.stream)).toEqual([true, false, true]);
  });

  it('一个字节都没收到就空闲超时：client 不改发，这里补发一次整段', async () => {
    jest.useFakeTimers();
    try {
      const bodies: { stream?: boolean }[] = [];
      const f = ((_u: unknown, init: { body: string; signal?: AbortSignal }) => {
        const body = JSON.parse(init.body) as { stream?: boolean };
        bodies.push(body);
        if (!body.stream) {
          const raw = JSON.stringify({ choices: [{ message: { content: '整段' }, finish_reason: 'stop' }] });
          return Promise.resolve({ ok: true, status: 200, headers: { get: () => 'application/json' }, text: async () => raw } as unknown as Response);
        }
        // 流式请求一直不回，直到被空闲计时打断。
        return new Promise((_, reject) => init.signal?.addEventListener('abort', () => reject(new Error('aborted'))));
      }) as unknown as typeof fetch;
      let whole = 0;
      const run = generate({ model, messages, fetchStream: f, fetchPlain: f, onDelta: () => undefined, onWhole: () => (whole += 1) });
      await jest.advanceTimersByTimeAsync(90_001);
      await expect(run).resolves.toMatchObject({ content: '整段', streamed: false });
      expect(bodies.map((b) => b.stream)).toEqual([true, false]);
      expect(whole).toBe(1);
    } finally {
      jest.useRealTimers();
    }
  });

  it('拿不到能边到边读的 fetch：直接整段要一次，不先白等一回流式', async () => {
    const { fetch, requests } = fakeFetch(() => '整段');
    let whole = 0;
    const res = await generate({ model: fine, messages, fetchPlain: fetch, onDelta: () => undefined, onWhole: () => (whole += 1) });
    expect(res).toMatchObject({ content: '整段', streamed: false });
    expect(requests.map((r) => r.body.stream)).toEqual([false]);
    expect(requests[0].body).toMatchObject({ thinking: { type: 'enabled' } });
    expect(whole).toBe(1);
  });

  it('「流式不通」的记号只认当时那个服务地址，过一阵自动失效', async () => {
    const { fetch } = fakeFetch((req) => (req.body.stream ? { sse: 'x' } : '整段'));
    await generate({ model, messages, fetchStream: fetch, fetchPlain: fetch, onDelta: () => undefined });
    expect(isStreamBroken(TEST_CONFIG.baseUrl)).toBe(true);
    expect(isStreamBroken('https://other.example.com')).toBe(false);
    expect(isStreamBroken(TEST_CONFIG.baseUrl, Date.now() + 11 * 60_000)).toBe(false);
  });

  it('Key 不对、余额不足这类不重试，原样报', async () => {
    const { fetch, requests } = fakeFetch(() => ({ status: 401 }));
    await expect(generate({ model, messages, fetchStream: fetch, fetchPlain: fetch, onDelta: () => undefined })).rejects.toMatchObject({ kind: 'auth' });
    expect(requests).toHaveLength(1);
    expect(isStreamBroken()).toBe(false);
  });

  it('读者点了停止：不重试', async () => {
    const ctrl = new AbortController();
    const { fetch, requests } = fakeFetch(() => {
      ctrl.abort();
      return new Error('aborted');
    });
    await expect(generate({ model, messages, fetchStream: fetch, fetchPlain: fetch, signal: ctrl.signal, onDelta: () => undefined })).rejects.toMatchObject({ kind: 'cancelled' });
    expect(requests).toHaveLength(1);
  });

  it('整段也失败：把整段那次的错误报出来', async () => {
    const { fetch } = fakeFetch((req) => (req.body.stream ? { sse: 'x' } : { status: 402 }));
    await expect(generate({ model, messages, fetchStream: fetch, fetchPlain: fetch, onDelta: () => undefined })).rejects.toMatchObject({ kind: 'insufficient-balance' });
  });

  it('Hermes 下的流式解码修复对入戏同样生效：汉字被切在两个字节块之间也能逐字拼对', async () => {
    const restore = hermesSubarray();
    try {
      const text = '她抬眼看你，没说话。';
      const sseText =
        text
          .split('')
          .map((ch) => `data: ${JSON.stringify({ choices: [{ delta: { content: ch }, finish_reason: null }] })}\n\n`)
          .join('') + 'data: [DONE]\n\n';
      const all = new TextEncoder().encode(sseText);
      // 每 7 个字节切一块：汉字是 3 个字节，必然有被劈开的
      const chunks: Uint8Array[] = [];
      for (let i = 0; i < all.length; i += 7) chunks.push(all.slice(i, i + 7));
      let n = 0;
      const f = (async () => {
        n += 1;
        return byteStream(chunks);
      }) as unknown as typeof fetch;
      const deltas: string[] = [];
      const res = await generate({ model, messages, fetchStream: f, fetchPlain: f, onDelta: (d) => deltas.push(d) });
      expect(res).toMatchObject({ content: text, streamed: true });
      expect(deltas.join('')).toBe(text);
      expect(n).toBe(1);
    } finally {
      restore();
    }
  });
});

describe('complete', () => {
  it('不流式，带上额外参数和 JSON 模式', async () => {
    const { fetch, requests } = fakeFetch(() => '{"cards":[]}');
    const res = await complete({ model: resolveModel(TEST_CONFIG, 'fast', 'cards'), messages: [{ role: 'user', content: 'x' }], fetchPlain: fetch, responseFormat: 'json_object' });
    expect(res.content).toBe('{"cards":[]}');
    expect(requests[0].body).toMatchObject({ stream: false, thinking: { type: 'disabled' }, response_format: { type: 'json_object' }, temperature: 1 });
  });
});
