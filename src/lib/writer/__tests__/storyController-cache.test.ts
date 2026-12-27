import { InMemorySettingsGateway } from '../../settings/store';
import { WriterApi } from '../api';
import { WriterCache, memoryCacheFactory, type CacheGatewayFactory } from '../cache';
import { WriterClient } from '../client';
import { sanitizeWriterConfig } from '../config';
import { WriterMemory } from '../memory';
import { intentFromOpening } from '../options';
import type { StoryState } from '../story';
import { StoryController } from '../storyController';
import { trackerHint } from '../../../writer/story/parts';
import { createFakeTransport } from '../testing/fakeTransport';
import { MockBackend } from '../testing/mockBackend';

const ctx = { novelId: 'n1', sessionId: 's1' };

function setup(opts: { chapters?: number; backend?: MockBackend; factory?: CacheGatewayFactory; memoryGateway?: InMemorySettingsGateway } = {}) {
  const backend = opts.backend ?? new MockBackend({ stepMs: 0, chunkChars: 20 });
  if (!opts.backend) backend.seedSession('n1', 's1', '存档 #1', opts.chapters ?? 0);
  const config = sanitizeWriterConfig({ servers: [{ id: 'a', label: '', url: 'http://10.0.0.1:3000' }] });
  const client = new WriterClient({ transport: createFakeTransport(backend.handler), getConfig: () => config, retryDelaysMs: [0, 0] });
  const api = new WriterApi(client);
  const memory = new WriterMemory(opts.memoryGateway ?? new InMemorySettingsGateway());
  const cache = new WriterCache(opts.factory ?? memoryCacheFactory());
  const controller = new StoryController({ api, memory, cache, ctx, pollMs: 15 });
  const seen: StoryState[] = [];
  controller.subscribe((s) => seen.push(s));
  return { backend, controller, cache, memory, seen, api };
}

async function until(controller: StoryController, pred: (s: StoryState) => boolean, ms = 4000): Promise<StoryState> {
  const start = Date.now();
  for (;;) {
    const s = controller.getState();
    if (pred(s)) return s;
    if (Date.now() - start > ms) throw new Error(`等不到预期状态，当前：${JSON.stringify(s.phase).slice(0, 200)}`);
    await new Promise((r) => setTimeout(r, 5));
  }
}

const posts = (backend: MockBackend) => backend.log.filter((r) => r.method === 'POST').length;

describe('再进存档：先秒开上次的内容，后台再核对', () => {
  it('第一次打开后记进缓存；再打开时在电脑回话之前就显示章节和行动卡', async () => {
    const factory = memoryCacheFactory();
    const first = setup({ chapters: 2, factory });
    await first.controller.open();
    expect(first.controller.getState().phase.kind).toBe('choose');
    first.controller.dispose();
    await first.cache.settle();

    // 第二次：电脑那边很慢（这里用「连不上」模拟），也能马上看到上次的内容
    const second = setup({ backend: first.backend, factory });
    first.backend.offline = true;
    const opening = second.controller.open();
    const cached = await until(second.controller, (s) => s.chapters.length === 2);
    expect(cached.verifying).toBe(true);
    expect(cached.phase.kind).toBe('choose');
    expect(cached.phase.kind === 'choose' && cached.phase.options.length).toBeGreaterThan(0);
    await opening;

    // 核对失败：内容留着，出错只记在 loadError（界面上占一行），不整页报错
    const s = second.controller.getState();
    expect(s.chapters).toHaveLength(2);
    expect(s.verifying).toBe(true);
    expect(s.loadError).toMatchObject({ kind: 'unreachable' });

    // 核对完之前不让发起生成（缓存里的「等选卡」可能已经过时）
    second.controller.start(intentFromOpening('接着写', undefined, 'continue'));
    expect(second.controller.getState().phase.kind).toBe('choose');
    expect(posts(first.backend)).toBe(0);

    // 电脑回来了：自己隔一会儿再试就对上（这里手动触发一次，免得等 5 秒）
    first.backend.offline = false;
    await second.controller.sync({ quiet: true });
    const ok = second.controller.getState();
    expect(ok.verifying).toBe(false);
    expect(ok.loadError).toBeNull();
    second.controller.start(intentFromOpening('接着写', undefined, 'continue'));
    await until(second.controller, (x) => x.phase.kind === 'writing');
    second.controller.dispose();
  });

  it('电脑上已经写了新的一章：核对后换成最新的', async () => {
    const factory = memoryCacheFactory();
    const first = setup({ chapters: 1, factory });
    await first.controller.open();
    first.controller.dispose();
    await first.cache.settle();

    // 在电脑上又写了一章：手机缓存里只有 1 章
    const more = new MockBackend({ stepMs: 0, chunkChars: 20 });
    more.seedSession('n1', 's1', '存档 #1', 2);
    const second = setup({ backend: more, factory });
    await second.controller.open();
    const s = second.controller.getState();
    expect(s.chapters).toHaveLength(2);
    expect(s.verifying).toBe(false);
    // 过程中先出现过缓存的 1 章
    expect(second.seen.some((x) => x.verifying && x.chapters.length === 1)).toBe(true);
    second.controller.dispose();
  });

  it('本地记着有一轮在跑：缓存里的「等选卡」不拿出来（肯定过时了），只显示章节', async () => {
    const factory = memoryCacheFactory();
    const cache = new WriterCache(factory);
    await cache.setStory('n1', 's1', { chapters: [{ number: 1, title: '第一章', body: '正文' } as never], phase: { kind: 'choose', options: [] } });
    await cache.settle();
    const memoryGateway = new InMemorySettingsGateway();
    const mem = new WriterMemory(memoryGateway);
    await mem.ready();
    mem.patchSave(ctx, { memo: { kind: 'writing', runId: null, startedAt: Date.now() } });
    await mem.flush();

    const t = setup({ chapters: 1, factory, memoryGateway });
    t.backend.offline = true;
    await t.controller.open();
    const s = t.controller.getState();
    expect(s.chapters).toHaveLength(1);
    expect(s.phase.kind).toBe('loading');
    t.controller.dispose();
  });

  it('没有缓存、又连不上：照旧整页报错（loadError + 没内容）', async () => {
    const t = setup({ chapters: 1 });
    t.backend.offline = true;
    await t.controller.open();
    const s = t.controller.getState();
    expect(s.chapters).toHaveLength(0);
    expect(s.phase.kind).toBe('loading');
    expect(s.verifying).toBe(false);
    expect(s.loadError).toMatchObject({ kind: 'unreachable' });
    t.controller.dispose();
  });
});

describe('核对的几个边角（评审补的）', () => {
  it('手动「再试一次」被自动重试顶掉、两次都失败：syncing 不会卡在 true（否则看不到原因和按钮）', async () => {
    const factory = memoryCacheFactory();
    const first = setup({ chapters: 1, factory });
    await first.controller.open();
    first.controller.dispose();
    await first.cache.settle();
    const t = setup({ backend: first.backend, factory });
    first.backend.offline = true;
    await t.controller.open();
    const manual = t.controller.sync(); // 非 quiet，syncing = true
    const auto = t.controller.sync({ quiet: true }); // 自动重试在它飞行中触发
    await Promise.all([manual, auto]);
    const s = t.controller.getState();
    expect(s.syncing).toBe(false);
    expect(s.loadError).toMatchObject({ kind: 'unreachable' });
    t.controller.dispose();
  });

  it('不会自己好的错（服务报 500）：不排自动重试，只留手动', async () => {
    const backend = new MockBackend({ stepMs: 0, chunkChars: 20 });
    backend.seedSession('n1', 's1', '存档 #1', 1);
    const t = setup({ backend });
    const inner = backend.handler;
    let chapterCalls = 0;
    const config = sanitizeWriterConfig({ servers: [{ id: 'a', label: '', url: 'http://10.0.0.1:3000' }] });
    const client = new WriterClient({
      transport: createFakeTransport((r) => {
        if (r.path === '/api/chapters') {
          chapterCalls += 1;
          return { status: 500, json: { error: 'boom' } };
        }
        return inner(r);
      }),
      getConfig: () => config,
      retryDelaysMs: [0, 0],
    });
    const c = new StoryController({ api: new WriterApi(client), memory: t.memory, cache: t.cache, ctx, pollMs: 15 });
    await c.open();
    expect(c.getState().loadError).toMatchObject({ kind: 'server' });
    await new Promise((r) => setTimeout(r, 5_300));
    expect(chapterCalls).toBe(1);
    c.dispose();
    t.controller.dispose();
  }, 10000);
});

describe('切去别的 App 再回来', () => {
  it('后台那段时间攒下的「连不上」不带回来：重新数，问得到就照常显示进度', async () => {
    const t = setup({ chapters: 1 });
    await t.controller.open();
    t.backend.dropNextStreamAfter = 2;
    const release = t.backend.holdBefore('critic');
    t.controller.start(intentFromOpening('接着写', undefined, 'continue'));
    await until(t.controller, (s) => s.phase.kind === 'writing' && s.phase.link === 'polling');
    // 在后台时系统掐了网：连着几次问不到
    t.backend.offline = true;
    const off = await until(t.controller, (s) => s.unreachable, 6000);
    expect(off.linkError).toMatchObject({ kind: 'unreachable' });
    // 回到前台，网络恢复
    t.backend.offline = false;
    t.controller.onForeground(60_000);
    expect(t.controller.getState().unreachable).toBe(false);
    expect(t.controller.getState().linkError).toBeNull();
    release();
    const done = await until(t.controller, (s) => s.phase.kind === 'review', 6000);
    expect(done.unreachable).toBe(false);
    t.controller.dispose();
  }, 15000);

  it('进度卡的提示：轮询是正常情况，不说「断了」；只有真连不上才警示，并说清原因', () => {
    const polling = trackerHint('polling', false, undefined, true);
    expect(polling).not.toMatch(/断/);
    expect(polling).toContain('照常在写');
    expect(trackerHint('live', false, undefined, true)).toContain('可以锁屏');
    expect(trackerHint('polling', true, '手机没连上网', true)).toMatch(/^手机没连上网。电脑那边多半还在写/);
    expect(trackerHint('polling', true, '电脑没回应。', false)).toMatch(/^电脑没回应。电脑那边/);
    expect(trackerHint('polling', true, undefined, true)).toMatch(/^现在连不上电脑。/);
  });

  it('进度卡的提示（12-26）：电脑端能续接正文时，说写出来的会接着补上；旧版才说要等整章', () => {
    const fresh = trackerHint('polling', false, undefined, true, true);
    expect(fresh).toContain('照常在写');
    expect(fresh).toContain('隔几秒');
    expect(fresh).not.toContain('整章');
    expect(trackerHint('polling', false, undefined, true, false)).toContain('整章');
    expect(trackerHint('polling', false, undefined, true, null)).toContain('整章');
  });
});
