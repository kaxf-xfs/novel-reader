import { WriterClient } from '../client';
import { sanitizeWriterConfig, type WriterServer } from '../config';
import { WriterError, cleanServerMessage, describeError, reasonText, toWriterError } from '../errors';
import { createFakeTransport, PROBE_OK, type FakeHandler, type FakeRequest } from '../testing/fakeTransport';

const LAN = 'http://192.168.1.2:3000';
const TUNNEL = 'https://t.example.com';

function makeClient(handler: FakeHandler, urls: string[] = [LAN]) {
  const log: FakeRequest[] = [];
  const resolved: WriterServer[] = [];
  const config = sanitizeWriterConfig({ servers: urls.map((url, i) => ({ id: `s${i}`, label: '', url })) });
  const client = new WriterClient({
    transport: createFakeTransport(handler, log),
    getConfig: () => config,
    onServerResolved: (s) => resolved.push(s),
  });
  return { client, log, resolved };
}

async function kindOf(p: Promise<unknown>): Promise<string> {
  try {
    await p;
    return 'ok';
  } catch (e) {
    return e instanceof WriterError ? e.kind : `other:${String(e)}`;
  }
}

describe('探路', () => {
  it('没填地址：not-configured', async () => {
    const { client } = makeClient(() => PROBE_OK, []);
    expect(await kindOf(client.request('/api/novels'))).toBe('not-configured');
  });

  it('只探一次，之后的请求直接走探好的地址', async () => {
    const { client, log, resolved } = makeClient((r) => (r.path === '/api/reading-prefs' ? PROBE_OK : { json: { novels: [] } }));
    await client.request('/api/novels');
    await client.request('/api/novels');
    expect(log.filter((r) => r.path === '/api/reading-prefs')).toHaveLength(1);
    expect(resolved.map((s) => s.url)).toEqual([LAN]);
  });

  it('局域网不通时自动用隧道', async () => {
    const { client, resolved } = makeClient(
      (r) => {
        if (r.baseUrl === LAN) return { fail: 'network' };
        return r.path === '/api/reading-prefs' ? PROBE_OK : { json: { ok: true, via: r.baseUrl } };
      },
      [LAN, TUNNEL],
    );
    expect(await client.request('/api/x')).toEqual({ ok: true, via: TUNNEL });
    expect(resolved[0].url).toBe(TUNNEL);
  });

  it('对面不是写作服务（探路接口回了别的东西）：not-writer', async () => {
    const { client } = makeClient(() => ({ json: { hello: 'world' } }));
    expect(await kindOf(client.resolve())).toBe('not-writer');
    const html = makeClient(() => ({ text: '<html>tunnel login</html>' }));
    expect(await kindOf(html.client.resolve())).toBe('not-writer');
  });

  it('几条地址都失败时，报最能说明问题的那个错', async () => {
    const { client } = makeClient(
      (r) => (r.baseUrl === LAN ? { fail: 'network' } : { status: 502, text: 'Bad Gateway' }),
      [LAN, TUNNEL],
    );
    expect(await kindOf(client.resolve())).toBe('service-down');
  });

  it('并发的请求共用同一次探路', async () => {
    const { client, log } = makeClient((r) => (r.path === '/api/reading-prefs' ? PROBE_OK : { json: {} }));
    await Promise.all([client.request('/a'), client.request('/b'), client.request('/c')]);
    expect(log.filter((r) => r.path === '/api/reading-prefs')).toHaveLength(1);
  });
});

describe('普通请求的出错分类', () => {
  const withProbe = (reply: ReturnType<FakeHandler>): FakeHandler => (r) => (r.path === '/api/reading-prefs' ? PROBE_OK : reply);

  it.each([
    [{ status: 500, json: { error: 'Error: 模型超时了' } }, 'server'],
    [{ status: 404, json: { error: 'Pending run not found' } }, 'not-found'],
    [{ status: 404, text: '<html>404</html>' }, 'not-writer'],
    [{ status: 409, json: { error: 'already continuing', code: 'already_continuing' } }, 'busy'],
    [{ status: 502, text: 'Bad Gateway' }, 'service-down'],
    [{ status: 530, text: 'tunnel error' }, 'service-down'],
    [{ status: 200, text: '<!doctype html><title>login</title>' }, 'not-writer'],
    [{ status: 200, text: 'plain words', contentType: 'text/plain' }, 'bad-response'],
    [{ fail: 'timeout' as const }, 'timeout'],
  ])('%j → %s', async (reply, kind) => {
    const { client } = makeClient(withProbe(reply as never));
    expect(await kindOf(client.request('/api/x', { method: 'POST', body: {} }))).toBe(kind);
  });

  it('服务端的报错原因带出来，并去掉 Error: 前缀', async () => {
    const { client } = makeClient(withProbe({ status: 500, json: { error: 'Error: Error: 余额不足' } }));
    await expect(client.request('/api/x', { method: 'POST', body: {} })).rejects.toMatchObject({ kind: 'server', detail: '余额不足' });
  });

  it('GET 遇到断线：重新探路后再试一次', async () => {
    let lanAlive = true;
    const { client, log } = makeClient(
      (r) => {
        if (r.baseUrl === LAN && !lanAlive) return { fail: 'network' };
        return r.path === '/api/reading-prefs' ? PROBE_OK : { json: { via: r.baseUrl } };
      },
      [LAN, TUNNEL],
    );
    expect(await client.request('/api/x')).toEqual({ via: LAN });
    lanAlive = false; // 出门了
    expect(await client.request('/api/x')).toEqual({ via: TUNNEL });
    expect(log.filter((r) => r.path === '/api/x')).toHaveLength(3);
  });

  it('POST 遇到断线：不重发，直接报错（可能已经送达）', async () => {
    let n = 0;
    const { client, log } = makeClient((r) => {
      if (r.path === '/api/reading-prefs') return PROBE_OK;
      n += 1;
      return { fail: 'network' };
    });
    expect(await kindOf(client.request('/api/x', { method: 'POST', body: {} }))).toBe('unreachable');
    expect(n).toBe(1);
    expect(log.filter((r) => r.path === '/api/x')).toHaveLength(1);
  });
});

describe('流式请求', () => {
  it('逐条交出事件，正常结束时 resolve', async () => {
    const { client } = makeClient((r) =>
      r.path === '/api/reading-prefs'
        ? PROBE_OK
        : { sse: [{ event: 'progress', data: { step: 'writer' } }, { event: 'done', data: { ok: 1 } }] },
    );
    const events: string[] = [];
    await client.stream('/api/workflow', { body: {}, onEvent: (e) => events.push(e.event) });
    expect(events).toEqual(['progress', 'done']);
  });

  it('中途断线：已收到的事件照常交出，然后报 unreachable', async () => {
    const { client } = makeClient((r) =>
      r.path === '/api/reading-prefs'
        ? PROBE_OK
        : { sse: [{ event: 'progress', data: { n: 1 } }, { event: 'progress', data: { n: 2 } }], dropAfter: 1 },
    );
    const events: unknown[] = [];
    expect(await kindOf(client.stream('/api/workflow', { body: {}, onEvent: (e) => events.push(e.data) }))).toBe('unreachable');
    expect(events).toEqual([{ n: 1 }]);
  });

  it('后端在开始前就拒绝：报对应的错，不当成流', async () => {
    const { client } = makeClient((r) =>
      r.path === '/api/reading-prefs' ? PROBE_OK : { status: 409, json: { error: 'This pending run is already continuing' } },
    );
    const events: unknown[] = [];
    expect(await kindOf(client.stream('/api/workflow/continue', { body: {}, onEvent: (e) => events.push(e) }))).toBe('busy');
    expect(events).toEqual([]);
  });

  it('取消：报 aborted', async () => {
    const ac = new AbortController();
    const { client } = makeClient((r) =>
      r.path === '/api/reading-prefs' ? PROBE_OK : { sse: [{ event: 'progress', data: {} }], hang: true },
    );
    const p = client.stream('/api/workflow', { body: {}, onEvent: () => ac.abort(), signal: ac.signal });
    expect(await kindOf(p)).toBe('aborted');
  });
});

describe('给用户看的话', () => {
  it('每种错误都有标题，且不出现原始错误码', () => {
    const kinds = ['not-configured', 'unreachable', 'timeout', 'service-down', 'not-writer', 'server', 'not-found', 'busy', 'bad-response'] as const;
    for (const k of kinds) {
      const copy = describeError(new WriterError(k, { status: 502 }));
      expect(copy.title.length).toBeGreaterThan(0);
      expect(copy.title + copy.hint).not.toMatch(/\b(502|ECONN|undefined|null)\b/);
    }
  });

  it('连不上、没配置、地址不对时引导去连接设置', () => {
    expect(describeError(new WriterError('unreachable')).suggestSettings).toBe(true);
    expect(describeError(new WriterError('not-configured')).suggestSettings).toBe(true);
    expect(describeError(new WriterError('server', { detail: 'x' })).suggestSettings).toBe(false);
  });

  it('中文原因直接用；英文原因放在人话后面；程序异常的原文不带出去', () => {
    expect(reasonText('Error: 余额不足', '后台没说原因。')).toBe('余额不足');
    expect(reasonText('ECONNRESET', '后台没说原因。')).toBe('后台没说原因（后台原话：ECONNRESET）');
    expect(reasonText('', '后台没说原因。')).toBe('后台没说原因。');
    expect(toWriterError(new TypeError("Cannot read properties of undefined (reading 'x')")).detail).toBeUndefined();
    expect(describeError(new Error('boom')).hint).toBe('稍后再试一次。');
  });

  it('服务端原因过长时截断', () => {
    expect(cleanServerMessage('Error: ' + '啊'.repeat(500)).length).toBeLessThanOrEqual(201);
  });
});
