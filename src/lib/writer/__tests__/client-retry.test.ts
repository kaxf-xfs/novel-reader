import { INTERNET_CHECK_URL, WriterClient } from '../client';
import { HOME_LAN_SERVER, HOME_LAN_URL, loadWriterConfig, sanitizeWriterConfig, withHomeDefault } from '../config';
import { WriterError, describeError } from '../errors';
import { createFakeTransport, PROBE_OK, type FakeHandler, type FakeRequest } from '../testing/fakeTransport';
import { InMemorySettingsGateway } from '../../settings/store';

const LAN = 'http://192.168.1.2:3000';
const TUNNEL = 'https://t.example.com';

function makeClient(handler: FakeHandler, opts: { urls?: string[]; online?: boolean | 'throw' } = {}) {
  const log: FakeRequest[] = [];
  const config = sanitizeWriterConfig({ servers: (opts.urls ?? [LAN]).map((url, i) => ({ id: `s${i}`, label: '', url })) });
  const checks: number[] = [];
  const client = new WriterClient({
    transport: createFakeTransport(handler, log),
    getConfig: () => config,
    retryDelaysMs: [0, 0],
    checkInternet:
      opts.online === undefined
        ? undefined
        : async () => {
            checks.push(1);
            if (opts.online === 'throw') throw new Error('boom');
            return opts.online as boolean;
          },
  });
  return { client, log, checks };
}

async function errorOf(p: Promise<unknown>): Promise<WriterError> {
  try {
    await p;
  } catch (e) {
    return e as WriterError;
  }
  throw new Error('没有出错');
}

describe('GET 的重试（iOS 回前台后第一个请求常常直接失败、开发模式第一次请求要等编译）', () => {
  it('前两次连不上、第三次通了：照样拿到结果', async () => {
    let calls = 0;
    const { client } = makeClient((r) => {
      if (r.path === '/api/reading-prefs') return PROBE_OK;
      calls += 1;
      return calls <= 2 ? { fail: 'network' } : { json: { novels: [1] } };
    });
    expect(await client.request('/api/novels')).toEqual({ novels: [1] });
    expect(calls).toBe(3);
  });

  it('一直超时：最多发 3 次，错误标成「电脑在线、只是太慢」', async () => {
    let calls = 0;
    const { client } = makeClient((r) => {
      if (r.path === '/api/reading-prefs') return PROBE_OK;
      calls += 1;
      return { fail: 'timeout' };
    });
    const err = await errorOf(client.request('/api/chapters'));
    expect(calls).toBe(3);
    expect(err.kind).toBe('timeout');
    expect(err.diagnosis).toBe('slow-server');
    expect(describeError(err).title).toBe('电脑这次回得太慢');
  });

  it('POST 不自动重发（可能已经送到了）', async () => {
    let posts = 0;
    const { client } = makeClient((r) => {
      if (r.path === '/api/reading-prefs') return PROBE_OK;
      posts += 1;
      return { fail: 'network' };
    });
    expect((await errorOf(client.request('/api/x', { method: 'POST', body: {} }))).kind).toBe('unreachable');
    expect(posts).toBe(1);
  });

  it('探路本身全失败：不再重试（每条地址都已经试过了）', async () => {
    const { client, log } = makeClient(() => ({ fail: 'network' }), { urls: [LAN, TUNNEL] });
    expect((await errorOf(client.request('/api/novels'))).kind).toBe('unreachable');
    expect(log.filter((r) => r.path === '/api/reading-prefs')).toHaveLength(2);
    expect(log.filter((r) => r.path === '/api/novels')).toHaveLength(0);
  });

  it('不是连接问题的错（404 / 500）不重试', async () => {
    let calls = 0;
    const { client } = makeClient((r) => {
      if (r.path === '/api/reading-prefs') return PROBE_OK;
      calls += 1;
      return { status: 500, json: { error: 'boom' } };
    });
    expect((await errorOf(client.request('/api/x'))).kind).toBe('server');
    expect(calls).toBe(1);
  });

  it('重试中途被取消：不再接着试', async () => {
    const ac = new AbortController();
    let calls = 0;
    const { client } = makeClient((r) => {
      if (r.path === '/api/reading-prefs') return PROBE_OK;
      calls += 1;
      ac.abort();
      return { fail: 'network' };
    });
    expect((await errorOf(client.request('/api/x', { signal: ac.signal }))).kind).toBe('aborted');
    expect(calls).toBe(1);
  });
});

describe('连不上时说清楚：手机没网，还是电脑没回应', () => {
  it('手机能上网：电脑没回应，引导去连接设置', async () => {
    const { client, checks } = makeClient(() => ({ fail: 'network' }), { online: true });
    const err = await errorOf(client.resolve());
    expect(err.diagnosis).toBe('pc-unreachable');
    expect(checks).toHaveLength(1);
    const copy = describeError(err);
    expect(copy.title).toBe('电脑没回应');
    expect(copy.hint).toContain('手机网络是好的');
    expect(copy.suggestSettings).toBe(true);
  });

  it('手机自己上不了网', async () => {
    const { client } = makeClient(() => ({ fail: 'timeout' }), { online: false });
    const err = await errorOf(client.resolve());
    expect(err.kind).toBe('timeout');
    expect(err.diagnosis).toBe('no-network');
    expect(describeError(err).title).toBe('手机没连上网');
  });

  it('检查本身出错：照原样报，不乱下结论', async () => {
    const { client } = makeClient(() => ({ fail: 'network' }), { online: 'throw' });
    const err = await errorOf(client.resolve());
    expect(err.diagnosis).toBeUndefined();
    expect(describeError(err).title).toBe('连不上写作电脑');
  });

  it('隧道通了服务没开（502）：已经说得清楚，不再查网', async () => {
    const { client, checks } = makeClient(() => ({ status: 502, text: 'bad gateway' }), { online: true });
    const err = await errorOf(client.resolve());
    expect(err.kind).toBe('service-down');
    expect(checks).toHaveLength(0);
  });

  it('默认的检查：用同一个传输层取苹果的连通检查页', async () => {
    const seen: string[] = [];
    const ok = WriterClient.internetChecker(async (req) => {
      seen.push(req.url);
      return { status: 200, contentType: 'text/html', text: 'Success' };
    });
    expect(await ok()).toBe(true);
    expect(seen).toEqual([INTERNET_CHECK_URL]);
    const down = WriterClient.internetChecker(async () => {
      throw new Error('offline');
    });
    expect(await down()).toBe(false);
  });
});

describe('地址预填（用户自用）', () => {
  it('手机上一条地址都没有：填上家里的局域网地址', async () => {
    expect(await loadWriterConfig(new InMemorySettingsGateway())).toEqual({ servers: [HOME_LAN_SERVER], lastGoodId: null });
    const empty = new InMemorySettingsGateway();
    await empty.write(JSON.stringify({ servers: [], lastGoodId: null }));
    expect((await loadWriterConfig(empty)).servers.map((s) => s.url)).toEqual([HOME_LAN_URL]);
    const broken = new InMemorySettingsGateway();
    await broken.write('{坏');
    expect((await loadWriterConfig(broken)).servers.map((s) => s.url)).toEqual([HOME_LAN_URL]);
  });

  it('已经有地址：原样保留，不往里塞', async () => {
    const g = new InMemorySettingsGateway();
    const c = sanitizeWriterConfig({ servers: [{ id: 't', label: '外面', url: TUNNEL }], lastGoodId: 't' });
    await g.write(JSON.stringify(c));
    expect(await loadWriterConfig(g)).toEqual(c);
    expect(withHomeDefault(c)).toBe(c);
  });

  it('预填的地址本身是合法的内网地址', () => {
    expect(sanitizeWriterConfig({ servers: [HOME_LAN_SERVER] }).servers[0]).toEqual(HOME_LAN_SERVER);
    expect(HOME_LAN_URL.startsWith('http://192.168.')).toBe(true);
  });
});
