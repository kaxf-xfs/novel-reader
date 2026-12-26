import { MAX_SLOTS, WriterCache, memoryCacheFactory, type CacheGatewayFactory } from '../cache';
import { RECENT_SAVES, sortSaves, visibleSaves } from '../saves';
import type { Chapter, NovelSession } from '../types';

const chapter = (n: number, body = '正文'): Chapter => ({ number: n, title: `第${n}章`, body }) as Chapter;

/** 记下每个文件被写了几次的内存落盘。 */
function countingFactory() {
  const files = new Map<string, string>();
  const writes = new Map<string, number>();
  const factory: CacheGatewayFactory = (name) => ({
    read: async () => files.get(name) ?? null,
    write: async (json) => {
      files.set(name, json);
      writes.set(name, (writes.get(name) ?? 0) + 1);
    },
  });
  return { factory, files, writes };
}

describe('WriterCache：本地缓存', () => {
  it('存进去、换一个实例（相当于重开 App）还能读出来', async () => {
    const { factory } = countingFactory();
    const a = new WriterCache(factory);
    await a.setStory('n1', 's1', { chapters: [chapter(1), chapter(2)], phase: { kind: 'opening' } });
    await a.setSessions('n1', [{ id: 's1', novelId: 'n1', name: '存档 #1', createdAt: '2026-12-01T00:00:00Z' }]);
    await a.setNovels([{ id: 'n1', name: '江山' }]);
    await a.settle();

    const b = new WriterCache(factory);
    const story = await b.getStory('n1', 's1');
    expect(story?.chapters.map((c) => c.number)).toEqual([1, 2]);
    expect(story?.phase).toEqual({ kind: 'opening' });
    expect((await b.getSessions('n1'))?.items.map((s) => s.id)).toEqual(['s1']);
    expect((await b.getNovels())?.items[0].name).toBe('江山');
    expect(await b.getStory('n1', 'nope')).toBeNull();
  });

  it('内容没变就不重写盘（轮询时每几秒会来存一次同样的章节）', async () => {
    const { factory, writes } = countingFactory();
    const c = new WriterCache(factory);
    const snap = { chapters: [chapter(1, '很长的正文')], phase: null };
    await c.setStory('n1', 's1', snap);
    await c.setStory('n1', 's1', snap);
    await c.setStory('n1', 's1', { chapters: [chapter(1, '很长的正文')], phase: null });
    await c.settle();
    expect(writes.get('writer-cache-0.json')).toBe(1);
    await c.setStory('n1', 's1', { chapters: [chapter(1, '很长的正文'), chapter(2)], phase: null });
    await c.settle();
    expect(writes.get('writer-cache-0.json')).toBe(2);
  });

  it('时间在走（savedAt 每次不同）时，内容没变照样不重写', async () => {
    let t = 1_000;
    const { factory, writes } = countingFactory();
    const c = new WriterCache(factory, () => (t += 4_000));
    for (let i = 0; i < 5; i++) await c.setStory('n1', 's1', { chapters: [chapter(1, '正文')], phase: null });
    await c.settle();
    expect(writes.get('writer-cache-0.json')).toBe(1);
  });

  it('读盘还没回来时同一个键被写了新值：之后读到的是新值，不被盘上的旧值盖掉', async () => {
    const { factory } = countingFactory();
    const seed = new WriterCache(factory);
    await seed.setNovels([{ id: 'old', name: '旧' }]);
    await seed.settle();
    const c = new WriterCache(factory);
    const reading = c.getNovels();
    await c.setNovels([{ id: 'new', name: '新' }]);
    await reading;
    expect((await c.getNovels())?.items[0].id).toBe('new');
  });

  it('槽用满了覆盖最久没用的，文件个数有上限', async () => {
    let t = 0;
    const { factory, files } = countingFactory();
    const c = new WriterCache(factory, () => ++t);
    for (let i = 0; i < MAX_SLOTS + 3; i++) await c.setStory('n1', `s${i}`, { chapters: [chapter(i)], phase: null });
    await c.settle();
    const slotFiles = [...files.keys()].filter((k) => /^writer-cache-\d+\.json$/.test(k));
    expect(slotFiles).toHaveLength(MAX_SLOTS);

    const fresh = new WriterCache(factory);
    expect(await fresh.getStory('n1', 's0')).toBeNull(); // 最早的被挤掉了
    expect(await fresh.getStory('n1', 's2')).toBeNull();
    expect((await fresh.getStory('n1', `s${MAX_SLOTS + 2}`))?.chapters[0].number).toBe(MAX_SLOTS + 2);
    expect((await fresh.getStory('n1', 's3'))?.chapters[0].number).toBe(3);
  });

  it('并发写不同的键不会挤进同一个槽', async () => {
    const { factory } = countingFactory();
    const c = new WriterCache(factory);
    await Promise.all([
      c.setStory('n1', 'a', { chapters: [chapter(1)], phase: null }),
      c.setStory('n1', 'b', { chapters: [chapter(2)], phase: null }),
      c.setSessions('n1', []),
    ]);
    const fresh = new WriterCache(factory);
    expect((await fresh.getStory('n1', 'a'))?.chapters[0].number).toBe(1);
    expect((await fresh.getStory('n1', 'b'))?.chapters[0].number).toBe(2);
  });

  it('索引坏了、槽坏了、槽和索引对不上：一律当没有缓存，不抛错', async () => {
    const { factory, files } = countingFactory();
    const c = new WriterCache(factory);
    await c.setStory('n1', 's1', { chapters: [chapter(1)], phase: null });
    await c.setStory('n1', 's2', { chapters: [chapter(2)], phase: null });
    await c.settle();

    files.set('writer-cache-0.json', '{坏了');
    files.set('writer-cache-1.json', JSON.stringify({ key: 'story/别的/存档', value: { chapters: [] } }));
    const d = new WriterCache(factory);
    expect(await d.getStory('n1', 's1')).toBeNull();
    expect(await d.getStory('n1', 's2')).toBeNull();

    files.set('writer-cache-index.json', 'not json');
    expect(await new WriterCache(factory).getStory('n1', 's1')).toBeNull();

    const throwing = new WriterCache(() => ({
      read: async () => {
        throw new Error('disk');
      },
      write: async () => {
        throw new Error('disk');
      },
    }));
    await expect(throwing.setNovels([])).resolves.toBeUndefined();
    expect(await new WriterCache(memoryCacheFactory()).getNovels()).toBeNull();
  });
});

describe('存档列表：默认只露最近 5 个', () => {
  const mk = (id: string, createdAt: string): NovelSession => ({ id, novelId: 'n1', name: `存档 ${id}`, createdAt });
  const sessions = Array.from({ length: 9 }, (_, i) => mk(`s${i}`, `2026-12-0${i + 1}T00:00:00Z`));

  it('在手机上最近打开过的排前面，其余按创建时间新的在前', () => {
    const opened: Record<string, number> = { s1: Date.parse('2026-12-20T00:00:00Z') };
    const sorted = sortSaves(sessions, (id) => opened[id]);
    expect(sorted.map((s) => s.id).slice(0, 3)).toEqual(['s1', 's8', 's7']);
  });

  it(`超过 ${RECENT_SAVES} 个时收起其余，展开后全露`, () => {
    const sorted = sortSaves(sessions, () => undefined);
    const v = visibleSaves(sorted, { expanded: false, query: '' });
    expect(v.shown.map((s) => s.id)).toEqual(['s8', 's7', 's6', 's5', 's4']);
    expect(v.hidden).toBe(4);
    expect(visibleSaves(sorted, { expanded: true, query: '' })).toEqual({ shown: sorted, hidden: 0 });
    expect(visibleSaves(sorted.slice(0, RECENT_SAVES), { expanded: false, query: '' }).hidden).toBe(0);
  });

  it('搜索时在全部存档里找（包括收起来的），不折叠', () => {
    const sorted = sortSaves(sessions, () => undefined);
    const v = visibleSaves(sorted, { expanded: false, query: ' s0 ', known: () => '' });
    expect(v).toEqual({ shown: [sessions[0]], hidden: 0 });
    const byTitle = visibleSaves(sorted, { expanded: false, query: '雨夜', known: (id) => (id === 's1' ? '第三章 雨夜' : '') });
    expect(byTitle.shown.map((s) => s.id)).toEqual(['s1']);
  });

  it('创建时间解析不出来的排最后，不报错', () => {
    const sorted = sortSaves([mk('bad', 'garbage'), mk('ok', '2026-01-01T00:00:00Z')], () => undefined);
    expect(sorted.map((s) => s.id)).toEqual(['ok', 'bad']);
  });
});
