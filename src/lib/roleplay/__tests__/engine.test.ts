import { FINE_MODEL, complete, generate, isStreamBroken, resetStreamState, resolveModel, withExtraBody } from '../engine';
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

  it('立传不看文笔档，一律 Pro + 低强度思考；行动卡一律不思考', () => {
    expect(resolveModel(TEST_CONFIG, 'fast', 'dossier')).toEqual(resolveModel(TEST_CONFIG, 'fine', 'dossier'));
    expect(resolveModel(TEST_CONFIG, 'fast', 'dossier').config.model).toBe(FINE_MODEL);
    const cards = resolveModel(TEST_CONFIG, 'fine', 'cards');
    expect(cards.config.model).toBe(TEST_CONFIG.model);
    expect(cards.extraBody).toEqual({ thinking: { type: 'disabled' } });
  });

  it('别家的服务：原样用读者配置的模型，不加任何额外参数', () => {
    const other = { ...TEST_CONFIG, baseUrl: 'https://api.example.com/v1', model: 'some-model' };
    for (const task of ['chat', 'story', 'dossier', 'cards'] as const) {
      const m = resolveModel(other, 'fine', task);
      expect(m.config.model).toBe('some-model');
      expect(m.extraBody).toEqual({});
      expect(m.thinking).toBe(false);
    }
  });
});

describe('withExtraBody', () => {
  it('把额外参数并进 JSON 请求体；不是 JSON 就原样放行；没有额外参数不包', async () => {
    const seen: string[] = [];
    const base = (async (_u: unknown, init?: { body?: unknown }) => {
      seen.push(String(init?.body));
      return {} as Response;
    }) as unknown as typeof fetch;
    const wrapped = withExtraBody(base, { thinking: { type: 'enabled' } });
    await wrapped('u', { method: 'POST', body: JSON.stringify({ model: 'm' }) });
    await wrapped('u', { method: 'POST', body: 'plain' });
    expect(JSON.parse(seen[0])).toEqual({ model: 'm', thinking: { type: 'enabled' } });
    expect(seen[1]).toBe('plain');
    expect(withExtraBody(base, {})).toBe(base);
  });
});

describe('generate（流式不通就退回整段）', () => {
  const model = resolveModel(TEST_CONFIG, 'fast', 'chat');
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

  it('流式回来的东西认不出、一个字都没收到：用普通请求再要一次，并记住之后直接走整段', async () => {
    let whole = 0;
    const { fetch, requests } = fakeFetch((req) => (req.body.stream ? { sse: '<html>坏了</html>' } : '整段的回答'));
    const deltas: string[] = [];
    const res = await generate({ model, messages, fetchStream: fetch, fetchPlain: fetch, onDelta: (d) => deltas.push(d), onWhole: () => (whole += 1) });
    expect(res).toMatchObject({ content: '整段的回答', streamed: false });
    expect(deltas).toEqual(['整段的回答']);
    expect(whole).toBe(1);
    expect(requests.map((r) => r.body.stream)).toEqual([true, false]);
    expect(requests[1].body).toMatchObject({ thinking: { type: 'enabled' } });
    expect(isStreamBroken()).toBe(true);

    const again = await generate({ model, messages, fetchStream: fetch, fetchPlain: fetch, onDelta: () => undefined });
    expect(again.streamed).toBe(false);
    expect(requests.map((r) => r.body.stream)).toEqual([true, false, false]);
  });

  it('流式那一下网络就断了：同样退回整段', async () => {
    const { fetch, requests } = fakeFetch((req) => (req.body.stream ? new Error('socket hang up') : '好'));
    const res = await generate({ model, messages, fetchStream: fetch, fetchPlain: fetch, onDelta: () => undefined });
    expect(res.content).toBe('好');
    expect(requests).toHaveLength(2);
  });

  it('流是通的、只是模型没写出正文：不重发（重发要再花一遍钱），也不记成「流式不通」', async () => {
    const empty = 'data: {"choices":[{"delta":{"content":null,"reasoning_content":"想"}}]}\n\ndata: [DONE]\n';
    const { fetch, requests } = fakeFetch((req) => (req.body.stream ? { sse: empty } : '好'));
    const res = await generate({ model, messages, fetchStream: fetch, fetchPlain: fetch, onDelta: () => undefined });
    expect(res).toMatchObject({ content: '', streamed: true });
    expect(requests).toHaveLength(1);
    expect(isStreamBroken()).toBe(false);
  });

  it('断网（流式和整段都失败）不记成「流式不通」：网好了照常走流式', async () => {
    let online = false;
    const { fetch, requests } = fakeFetch(() => (online ? '好了' : new Error('offline')));
    await expect(generate({ model, messages, fetchStream: fetch, fetchPlain: fetch, onDelta: () => undefined })).rejects.toMatchObject({ kind: 'network' });
    expect(isStreamBroken()).toBe(false);
    online = true;
    const res = await generate({ model, messages, fetchStream: fetch, fetchPlain: fetch, onDelta: () => undefined });
    expect(res.streamed).toBe(true);
    expect(requests.map((r) => r.body.stream)).toEqual([true, false, true]);
  });

  it('「流式不通」的记号只认当时那个服务地址，过一阵自动失效', async () => {
    const { fetch } = fakeFetch((req) => (req.body.stream ? { sse: '<html>' } : '整段'));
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
});

describe('complete', () => {
  it('不流式，带上额外参数和 JSON 模式', async () => {
    const { fetch, requests } = fakeFetch(() => '{"cards":[]}');
    const res = await complete({ model: resolveModel(TEST_CONFIG, 'fast', 'cards'), messages: [{ role: 'user', content: 'x' }], fetchPlain: fetch, responseFormat: 'json_object' });
    expect(res.content).toBe('{"cards":[]}');
    expect(requests[0].body).toMatchObject({ stream: false, thinking: { type: 'disabled' }, response_format: { type: 'json_object' }, temperature: 1 });
  });
});
