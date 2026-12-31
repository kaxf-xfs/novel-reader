import { createLocalCoverStore } from '../../library/localCovers';
import { createFakeCoverFiles } from '../../library/testing/fakeCoverFiles';
import type { WriterConfig } from '../../writer/config';
import { PROBE_OK, createFakeTransport, type FakeHandler, type FakeRequest } from '../../writer/testing/fakeTransport';
import type { Transport, TransportRequest } from '../../writer/transport';
import {
  COVER_POLL_INTERVAL_MS,
  COVER_POLL_WINDOW_MS,
  READER_COVERS_PATH,
  READER_COVERS_REGENERATE_PATH,
  REGENERATE_TIMEOUT_MS,
  createCoverSync,
  createCoversApi,
  parseCoverList,
  type CoverList,
  type CoversApi,
  type RegenerateOutcome,
} from '../coversClient';
import { READER_SYNC_TOKEN } from '../upload';

const LAN = { id: 'a', label: '家里（局域网）', url: 'http://192.168.50.139:3000' };
const TUNNEL = { id: 't', label: '外面（隧道·自动）', url: 'https://x.opentunnel.xyz' };
const PROBE_PATH = '/api/reading-prefs';
const imagePath = (bookId: string, v: number) => `/api/reader-covers/image?bookId=${bookId}&v=${v}`;
const cover = (bookId: string, version: number) => ({ bookId, version, path: imagePath(bookId, version) });

function apiHarness(handler: FakeHandler, config: WriterConfig = { servers: [LAN], lastGoodId: null }) {
  const log: FakeRequest[] = [];
  const raw: TransportRequest[] = [];
  const fake = createFakeTransport(handler, log);
  const transport: Transport = (req) => {
    raw.push(req);
    return fake(req);
  };
  const api = createCoversApi({ transport, loadConfig: async () => config });
  return { api, log, raw };
}

describe('parseCoverList', () => {
  it('按契约读：covers（bookId / version / path）和 pending', () => {
    const text = JSON.stringify({ ok: true, covers: [cover('abc', 1)], pending: 2 });
    expect(parseCoverList(text)).toEqual({ covers: [cover('abc', 1)], pending: 2 });
  });

  it('不合规矩的条目丢掉：书 id 带路径、版本不是整数、取图路径指到别处', () => {
    const text = JSON.stringify({
      ok: true,
      covers: [
        cover('good', 3),
        { bookId: '../x', version: 1, path: imagePath('x', 1) },
        { bookId: 'b', version: 1.5, path: imagePath('b', 1) },
        { bookId: 'c', version: 1, path: 'https://evil.example/c.jpg' },
        { bookId: 'd', version: 1, path: '/api/other' },
        null,
        'x',
      ],
    });
    expect(parseCoverList(text)).toEqual({ covers: [cover('good', 3)], pending: 0 });
  });

  it('不是 ok:true / 不是 JSON：整份不认', () => {
    expect(parseCoverList(JSON.stringify({ ok: false, covers: [] }))).toBeNull();
    expect(parseCoverList('<html>502</html>')).toBeNull();
    expect(parseCoverList('null')).toBeNull();
  });
});

describe('createCoversApi', () => {
  it('问清单：GET /api/reader-covers，带口令；回来带上这次用的地址', async () => {
    const h = apiHarness((req) => (req.path === PROBE_PATH ? PROBE_OK : { json: { ok: true, covers: [cover('abc', 2)], pending: 1 } }));

    const list = await h.api.fetchList();

    expect(list).toEqual({ baseUrl: LAN.url, covers: [cover('abc', 2)], pending: 1 });
    const sent = h.raw.find((r) => r.url === LAN.url + READER_COVERS_PATH)!;
    expect(sent.method).toBe('GET');
    expect(sent.headers).toMatchObject({ 'x-reader-sync-token': READER_SYNC_TOKEN });
    expect(h.api.imageHeaders()).toEqual({ 'x-reader-sync-token': 'novel-reader-sync-2026' });
  });

  it('和上传走同一套探路：家里不通就用隧道', async () => {
    const h = apiHarness(
      (req) => {
        if (req.baseUrl === LAN.url) return { fail: 'network' };
        return req.path === PROBE_PATH ? PROBE_OK : { json: { ok: true, covers: [], pending: 0 } };
      },
      { servers: [LAN, TUNNEL], lastGoodId: null },
    );
    expect((await h.api.fetchList()).baseUrl).toBe(TUNNEL.url);
  });

  it('电脑上还没有这个接口（404）/ 回的不是清单：抛出去，交给上层静默处理', async () => {
    const h = apiHarness((req) => (req.path === PROBE_PATH ? PROBE_OK : { status: 404, text: 'Not Found' }));
    await expect(h.api.fetchList()).rejects.toThrow();
  });

  it('重新生成：POST /api/reader-covers/regenerate {bookId}，带口令', async () => {
    const h = apiHarness((req) => (req.path === PROBE_PATH ? PROBE_OK : { json: { ok: true } }));

    expect(await h.api.regenerate('abc')).toBe('ok');

    const post = h.log.find((r) => r.path === READER_COVERS_REGENERATE_PATH)!;
    expect(post.method).toBe('POST');
    expect(post.body).toEqual({ bookId: 'abc' });
    const sent = h.raw.find((r) => r.url.endsWith(READER_COVERS_REGENERATE_PATH))!;
    expect(sent.headers).toMatchObject({ 'x-reader-sync-token': READER_SYNC_TOKEN, 'content-type': 'application/json' });
  });

  it('重新生成：电脑还没收到这本书（404）→ not-synced，不说成没连上', async () => {
    const h = apiHarness((req) =>
      req.path === PROBE_PATH ? PROBE_OK : { status: 404, json: { ok: false, error: '电脑上还没有这本书的记录，先同步一次' } },
    );
    expect(await h.api.regenerate('abc')).toBe('not-synced');
  });

  it('重新生成：429 分两种——一小时内第二次是 rate-limited，队列满了 / 认不出原因是 busy', async () => {
    const reply = (error?: string) =>
      apiHarness((req) => (req.path === PROBE_PATH ? PROBE_OK : { status: 429, json: { ok: false, ...(error ? { error } : {}) } }));

    expect(await reply('这本书一小时内已经重新生成过一次').api.regenerate('abc')).toBe('rate-limited');
    expect(await reply('排队的书太多了，晚点再试').api.regenerate('abc')).toBe('busy');
    expect(await reply().api.regenerate('abc')).toBe('busy');

    const notJson = apiHarness((req) => (req.path === PROBE_PATH ? PROBE_OK : { status: 429, text: 'Too Many Requests' }));
    expect(await notJson.api.regenerate('abc')).toBe('busy');
  });

  it('重新生成：电脑一直不回话，最多等 8 秒就当没连上（不用等满探地址的 15 秒）', async () => {
    jest.useFakeTimers();
    try {
      const api = createCoversApi({
        transport: () => new Promise(() => {}), // 永远不回
        loadConfig: async () => ({ servers: [LAN], lastGoodId: null }),
      });
      let outcome: RegenerateOutcome | null = null;
      void api.regenerate('abc').then((o) => {
        outcome = o;
      });

      await jest.advanceTimersByTimeAsync(REGENERATE_TIMEOUT_MS - 1);
      expect(outcome).toBeNull();
      await jest.advanceTimersByTimeAsync(1);
      expect(outcome).toBe('failed');
    } finally {
      jest.useRealTimers();
    }
  });

  it('重新生成：别的失败、连不上都算没成，不抛', async () => {
    const broken = apiHarness((req) => (req.path === PROBE_PATH ? PROBE_OK : { status: 500, text: 'oops' }));
    expect(await broken.api.regenerate('abc')).toBe('failed');

    const offline = apiHarness(() => ({ fail: 'network' }));
    expect(await offline.api.regenerate('abc')).toBe('failed');

    const badId = apiHarness(() => PROBE_OK);
    expect(await badId.api.regenerate('../x')).toBe('failed');
    expect(badId.log).toEqual([]);
  });
});

// ── 什么时候问 ───────────────────────────────────────────────────────────────

/** 假的接口：清单由测试随时改；记下问了几次。 */
function syncHarness(opts: { wanted?: string[]; regenerate?: RegenerateOutcome } = {}) {
  const state = {
    list: { baseUrl: LAN.url, covers: [], pending: 0 } as CoverList,
    failList: false,
    foreground: true,
    listCalls: 0,
    regenerated: [] as string[],
  };
  const files = createFakeCoverFiles();
  const store = createLocalCoverStore(files);
  const api: CoversApi = {
    async fetchList() {
      state.listCalls += 1;
      if (state.failList) throw new Error('offline');
      return state.list;
    },
    async regenerate(bookId) {
      state.regenerated.push(bookId);
      return opts.regenerate ?? 'ok';
    },
    imageHeaders: () => ({ 'x-reader-sync-token': READER_SYNC_TOKEN }),
  };
  const sync = createCoverSync({
    api,
    store,
    isForeground: () => state.foreground,
    wantedBookIds: opts.wanted ? async () => new Set(opts.wanted) : undefined,
  });
  return { state, files, store, sync };
}

/** 往前走 ms 毫秒，并让期间排的异步活都跑完。 */
const advance = (ms: number) => jest.advanceTimersByTimeAsync(ms);

describe('createCoverSync', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  it('有新版本就下载存本地（地址 = 正在用的 base URL + path，带口令），界面收到通知', async () => {
    const h = syncHarness();
    h.state.list = { baseUrl: LAN.url, covers: [cover('abc', 1)], pending: 0 };
    const heard = jest.fn();
    await h.store.ready();
    h.store.subscribe(heard);

    await h.sync.check();

    expect(h.files.downloads).toEqual([
      { url: LAN.url + imagePath('abc', 1), headers: { 'x-reader-sync-token': READER_SYNC_TOKEN }, name: 'abc-v1.part.jpg' },
    ]);
    expect(h.store.get('abc')?.version).toBe(1);
    expect(heard).toHaveBeenCalled();
    expect(h.sync.isPolling()).toBe(false); // 没有在画的，不轮询
  });

  it('本地已经是这个版本：不重复下载；电脑换了版本：下新的、删旧的', async () => {
    const h = syncHarness();
    h.files.put('abc-v1.jpg');
    h.state.list = { baseUrl: LAN.url, covers: [cover('abc', 1)], pending: 0 };
    await h.sync.check();
    expect(h.files.downloads).toHaveLength(0);

    h.state.list = { baseUrl: LAN.url, covers: [cover('abc', 2)], pending: 0 };
    await h.sync.check();
    expect(h.files.downloads).toHaveLength(1);
    expect(h.files.names()).toEqual(['abc-v2.jpg']);
  });

  it('只下手机上要的书（删掉的书、有内置插画的书不下）', async () => {
    const h = syncHarness({ wanted: ['abc'] });
    h.state.list = { baseUrl: LAN.url, covers: [cover('abc', 1), cover('gone', 1)], pending: 0 };
    await h.sync.check();
    expect(h.files.names()).toEqual(['abc-v1.jpg']);
  });

  it('下坏了的那张：继续用旧图，几分钟内不再重下同一张', async () => {
    const files = createFakeCoverFiles(() => ({ decodable: false }));
    files.put('abc-v1.jpg');
    const store = createLocalCoverStore(files);
    const list: CoverList = { baseUrl: LAN.url, covers: [cover('abc', 2)], pending: 0 };
    const sync = createCoverSync({
      api: { fetchList: async () => list, regenerate: async () => 'ok', imageHeaders: () => ({}) },
      store,
      isForeground: () => true,
    });

    await sync.check();
    await sync.check();

    expect(files.downloads).toHaveLength(1);
    expect(store.get('abc')?.version).toBe(1);
    expect(files.names()).toEqual(['abc-v1.jpg']);

    await advance(5 * 60_000);
    await sync.check();
    expect(files.downloads).toHaveLength(2);
  });

  it('还有在画的（pending > 0）：前台每 30 秒再问一次，画好了就停', async () => {
    const h = syncHarness();
    h.state.list = { baseUrl: LAN.url, covers: [], pending: 1 };

    await h.sync.check();
    expect(h.state.listCalls).toBe(1);
    expect(h.sync.isPolling()).toBe(true);

    await advance(COVER_POLL_INTERVAL_MS - 1);
    expect(h.state.listCalls).toBe(1);
    await advance(1);
    expect(h.state.listCalls).toBe(2);

    h.state.list = { baseUrl: LAN.url, covers: [cover('abc', 1)], pending: 0 };
    await advance(COVER_POLL_INTERVAL_MS);
    expect(h.state.listCalls).toBe(3);
    expect(h.store.get('abc')?.version).toBe(1);
    expect(h.sync.isPolling()).toBe(false);

    await advance(5 * COVER_POLL_INTERVAL_MS);
    expect(h.state.listCalls).toBe(3);
  });

  it('轮询最多 10 分钟：到点就停，哪怕电脑还说在画', async () => {
    const h = syncHarness();
    h.state.list = { baseUrl: LAN.url, covers: [], pending: 3 };

    await h.sync.check();
    await advance(COVER_POLL_WINDOW_MS + 5 * 60_000);

    // 第一次 + 10 分钟里每 30 秒一次 = 1 + 20
    expect(h.state.listCalls).toBe(1 + COVER_POLL_WINDOW_MS / COVER_POLL_INTERVAL_MS);
    expect(h.sync.isPolling()).toBe(false);
  });

  it('不在前台就停；回前台那一次触发再接着轮询', async () => {
    const h = syncHarness();
    h.state.list = { baseUrl: LAN.url, covers: [], pending: 1 };
    await h.sync.check();

    h.state.foreground = false;
    await advance(5 * COVER_POLL_INTERVAL_MS);
    expect(h.state.listCalls).toBe(1);
    expect(h.sync.isPolling()).toBe(false);

    h.state.foreground = true;
    await h.sync.check(); // App 回到前台
    expect(h.state.listCalls).toBe(2);
    await advance(COVER_POLL_INTERVAL_MS);
    expect(h.state.listCalls).toBe(3);
  });

  it('清单问不到（电脑没开）：静默，不抛；之前在轮询的接着问到 10 分钟为止', async () => {
    const h = syncHarness();
    h.state.failList = true;
    await expect(h.sync.check()).resolves.toBeUndefined();
    expect(h.sync.isPolling()).toBe(false);

    h.state.failList = false;
    h.state.list = { baseUrl: LAN.url, covers: [], pending: 1 };
    await h.sync.check();
    h.state.failList = true;
    await advance(COVER_POLL_INTERVAL_MS);
    expect(h.state.listCalls).toBe(3);
    expect(h.sync.isPolling()).toBe(true);
  });

  it('重新生成：发请求 → 马上问一次清单 → 开始轮询，画好自动换上', async () => {
    const h = syncHarness();
    h.files.put('abc-v1.jpg');
    h.state.list = { baseUrl: LAN.url, covers: [cover('abc', 1)], pending: 1 };

    expect(await h.sync.regenerate('abc')).toBe('ok');
    await advance(0);

    expect(h.state.regenerated).toEqual(['abc']);
    expect(h.state.listCalls).toBe(1);
    expect(h.sync.isPolling()).toBe(true);

    h.state.list = { baseUrl: LAN.url, covers: [cover('abc', 2)], pending: 0 };
    await advance(COVER_POLL_INTERVAL_MS);
    expect(h.store.get('abc')).toEqual({ version: 2, uri: 'file:///docs/covers/abc-v2.jpg' });
    expect(h.files.names()).toEqual(['abc-v2.jpg']);
    expect(h.sync.isPolling()).toBe(false);
  });

  it.each(['not-synced', 'busy'] as const)('重新生成结果 %s：原样交给界面，不轮询', async (outcome) => {
    const h = syncHarness({ regenerate: outcome });
    expect(await h.sync.regenerate('abc')).toBe(outcome);
    await advance(0);
    expect(h.state.listCalls).toBe(0);
    expect(h.sync.isPolling()).toBe(false);
  });

  it('重新生成被拒（一小时内第二次）/ 没连上：不轮询，把结果交给界面', async () => {
    const limited = syncHarness({ regenerate: 'rate-limited' });
    expect(await limited.sync.regenerate('abc')).toBe('rate-limited');
    await advance(0);
    expect(limited.state.listCalls).toBe(0);
    expect(limited.sync.isPolling()).toBe(false);

    const failed = syncHarness({ regenerate: 'failed' });
    expect(await failed.sync.regenerate('abc')).toBe('failed');
    expect(failed.sync.isPolling()).toBe(false);
  });

  it('路上那一次还没回来又被触发：回来后补问一次，不并发', async () => {
    const h = syncHarness();
    const first = h.sync.check();
    const second = h.sync.check();
    await Promise.all([first, second]);
    expect(h.state.listCalls).toBe(2);
  });

  it('dispose 之后不再问、不再轮询', async () => {
    const h = syncHarness();
    h.state.list = { baseUrl: LAN.url, covers: [], pending: 1 };
    await h.sync.check();
    h.sync.dispose();
    await advance(10 * COVER_POLL_INTERVAL_MS);
    await h.sync.check();
    expect(h.state.listCalls).toBe(1);
    expect(h.sync.isPolling()).toBe(false);
  });
});
