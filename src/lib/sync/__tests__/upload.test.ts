import type { WriterConfig } from '../../writer/config';
import { WriterError } from '../../writer/errors';
import { PROBE_OK, createFakeTransport, type FakeHandler, type FakeRequest } from '../../writer/testing/fakeTransport';
import type { Transport, TransportRequest } from '../../writer/transport';
import { READER_SYNC_PATH, READER_SYNC_TOKEN, SyncRejected, createSyncUploader, describeSyncError, utf8Bytes, type SyncPayload } from '../upload';

const LAN = { id: 'a', label: '家里（局域网）', url: 'http://192.168.50.139:3000' };
const TUNNEL = { id: 't', label: '外面（隧道·自动）', url: 'https://x.opentunnel.xyz' };
const PAYLOAD: SyncPayload = { device: 'iphone', appVersion: '1.0.0', at: 42, snapshot: { books: [{ title: '长夜行' }] } };

const PROBE_PATH = '/api/reading-prefs';

/** 假传输层：记下每个请求（含请求头），按 handler 回。 */
function harness(handler: FakeHandler, config: WriterConfig = { servers: [LAN], lastGoodId: null }) {
  const log: FakeRequest[] = [];
  const raw: TransportRequest[] = [];
  const fake = createFakeTransport(handler, log);
  const transport: Transport = (req) => {
    raw.push(req);
    return fake(req);
  };
  const state = { config };
  const upload = createSyncUploader({ transport, loadConfig: async () => state.config });
  const posts = () => log.filter((r) => r.path === READER_SYNC_PATH);
  const probes = () => log.filter((r) => r.path === PROBE_PATH);
  return { upload, log, raw, posts, probes, state };
}

const OK: FakeHandler = (req) => (req.path === PROBE_PATH ? PROBE_OK : { json: { ok: true, receivedAt: 999 } });

describe('createSyncUploader', () => {
  it('按契约发：POST /api/reader-sync，带口令和 JSON 头，请求体是 device / appVersion / at / snapshot', async () => {
    const h = harness(OK);
    const result = await h.upload(PAYLOAD);

    expect(h.posts()).toHaveLength(1);
    const post = h.posts()[0];
    expect(post.method).toBe('POST');
    expect(post.baseUrl).toBe(LAN.url);
    expect(post.body).toEqual(PAYLOAD);
    const sent = h.raw.find((r) => r.url.endsWith(READER_SYNC_PATH))!;
    expect(sent.headers).toMatchObject({ 'content-type': 'application/json', 'x-reader-sync-token': READER_SYNC_TOKEN });
    expect(READER_SYNC_TOKEN).toBe('novel-reader-sync-2026');
    // 等响应头和总时长都是 120 秒：服务器收完整个请求体才回，快照大了 30 秒传不完
    expect(sent.connectTimeoutMs).toBeGreaterThanOrEqual(120_000);
    expect(sent.totalTimeoutMs).toBeGreaterThanOrEqual(120_000);

    expect(result).toEqual({ via: 'lan', bytes: utf8Bytes(JSON.stringify(PAYLOAD)), receivedAt: 999 });
  });

  it('用「创作」那边的地址表探路：家里不通就走隧道', async () => {
    const h = harness(
      (req) => {
        if (req.baseUrl === LAN.url) return { fail: 'network' };
        return OK(req);
      },
      { servers: [LAN, TUNNEL], lastGoodId: null },
    );
    const result = await h.upload(PAYLOAD);
    expect(h.posts().map((p) => p.baseUrl)).toEqual([TUNNEL.url]);
    expect(result.via).toBe('tunnel');
  });

  it('探路结果会记着：连着推两次只探一次路', async () => {
    const h = harness(OK);
    await h.upload(PAYLOAD);
    await h.upload(PAYLOAD);
    expect(h.probes()).toHaveLength(1);
    expect(h.posts()).toHaveLength(2);
  });

  it('地址表变了（隧道地址换了）：重新探路，用新地址', async () => {
    const h = harness(OK, { servers: [TUNNEL], lastGoodId: null });
    await h.upload(PAYLOAD);
    const moved = { ...TUNNEL, url: 'https://new.opentunnel.xyz' };
    h.state.config = { servers: [moved], lastGoodId: null };
    await h.upload(PAYLOAD);
    expect(h.posts().map((p) => p.baseUrl)).toEqual([TUNNEL.url, moved.url]);
    expect(h.probes()).toHaveLength(2);
  });

  it('全都连不上：抛连接类的错，不发 POST', async () => {
    const h = harness(() => ({ fail: 'network' }));
    const err = await h.upload(PAYLOAD).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(WriterError);
    expect((err as WriterError).kind).toBe('unreachable');
    expect(h.posts()).toHaveLength(0);
  });

  it('探路通了、POST 断了：不重发，下一次重新探路', async () => {
    let failPost = true;
    const h = harness((req) => {
      if (req.path === PROBE_PATH) return PROBE_OK;
      if (failPost) return { fail: 'timeout' };
      return { json: { ok: true, receivedAt: 1 } };
    });
    const err = await h.upload(PAYLOAD).catch((e: unknown) => e);
    expect((err as WriterError).kind).toBe('timeout');
    expect(h.posts()).toHaveLength(1);

    failPost = false;
    await h.upload(PAYLOAD);
    expect(h.probes()).toHaveLength(2);
    expect(h.posts()).toHaveLength(2);
  });

  it.each([
    [401, { ok: false, error: '口令不对' }, '电脑没认这边的口令'],
    [413, { ok: false, error: '快照超过 25MB' }, '数据太大，电脑没收下'],
    [400, { ok: false, error: '缺 snapshot' }, '电脑没收下这份数据：缺 snapshot'],
    [500, { ok: false, error: 'EACCES: permission denied' }, '电脑没收下这份数据'],
  ])('电脑回 %i：算没收下，原因说成人话', async (status, json, said) => {
    const h = harness((req) => (req.path === PROBE_PATH ? PROBE_OK : { status, json }));
    const err = await h.upload(PAYLOAD).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(SyncRejected);
    expect((err as SyncRejected).status).toBe(status);
    expect(describeSyncError(err)).toBe(said);
  });

  it('电脑上的服务还没有这个接口（404 网页）：说要先更新电脑那边', async () => {
    const h = harness((req) => (req.path === PROBE_PATH ? PROBE_OK : { status: 404, text: '<html>404</html>' }));
    const err = await h.upload(PAYLOAD).catch((e: unknown) => e);
    expect(describeSyncError(err)).toContain('要先更新电脑那边');
  });

  it('回了 200 但不是 { ok: true }：不算成功', async () => {
    const h = harness((req) => (req.path === PROBE_PATH ? PROBE_OK : { json: { hello: 1 } }));
    await expect(h.upload(PAYLOAD)).rejects.toBeInstanceOf(SyncRejected);
  });

  it('隧道通着但服务没开（502）：算这条路不通，下次重新探路', async () => {
    const h = harness((req) => (req.path === PROBE_PATH ? PROBE_OK : { status: 502, text: 'Bad Gateway' }));
    const err = await h.upload(PAYLOAD).catch((e: unknown) => e);
    expect((err as WriterError).kind).toBe('service-down');
    await h.upload(PAYLOAD).catch(() => undefined);
    expect(h.probes()).toHaveLength(2);
  });

  it('快照超过 25MB：手机上就拦下（413），不发请求', async () => {
    const h = harness(OK);
    const big: SyncPayload = { device: 'iphone', at: 1, snapshot: { blob: 'x'.repeat(25 * 1024 * 1024) } };
    const err = await h.upload(big).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(SyncRejected);
    expect((err as SyncRejected).status).toBe(413);
    expect(describeSyncError(err)).toBe('数据太大，电脑没收下');
    expect(h.posts()).toHaveLength(0);
    expect(h.probes()).toHaveLength(0);
  });
});

describe('describeSyncError', () => {
  it('连不上：用和「创作」一样的说法', () => {
    expect(describeSyncError(new WriterError('unreachable').withDiagnosis('pc-unreachable'))).toBe('电脑没回应');
    expect(describeSyncError(new WriterError('unreachable').withDiagnosis('no-network'))).toBe('手机没连上网');
    expect(describeSyncError(new WriterError('not-configured'))).toBe('还没有写作电脑的地址');
  });

  it('别的异常：不把原始报错给读者看', () => {
    expect(describeSyncError(new TypeError("Cannot read properties of undefined (reading 'x')"))).toBe('手机这边整理数据时出了错');
  });
});

describe('utf8Bytes', () => {
  it('中文按 3 字节、表情按 4 字节算', () => {
    expect(utf8Bytes('abc')).toBe(3);
    expect(utf8Bytes('长夜')).toBe(6);
    expect(utf8Bytes('é')).toBe(2);
    expect(utf8Bytes('😀')).toBe(4);
  });
});
