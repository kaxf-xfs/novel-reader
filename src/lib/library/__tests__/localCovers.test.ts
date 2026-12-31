import {
  MAX_COVER_BYTES,
  coverFileName,
  createLocalCoverStore,
  getLocalCovers,
  installLocalCovers,
  localCoverUri,
  parseCoverFileName,
  subscribeLocalCovers,
} from '../localCovers';
import { createFakeCoverFiles } from '../testing/fakeCoverFiles';

const HEADERS = { 'x-reader-sync-token': 't' };
const URL1 = 'http://pc/api/reader-covers/image?bookId=abc&v=1';
const URL2 = 'http://pc/api/reader-covers/image?bookId=abc&v=2';

describe('封面文件名', () => {
  it('<bookId>-v<version>.jpg，能拆回来', () => {
    expect(coverFileName('mjx1-abc', 3)).toBe('mjx1-abc-v3.jpg');
    expect(parseCoverFileName('mjx1-abc-v3.jpg')).toEqual({ bookId: 'mjx1-abc', version: 3 });
  });

  it('不是封面的文件名不认', () => {
    expect(parseCoverFileName('abc-v1.part.jpg')).toBeNull();
    expect(parseCoverFileName('abc.jpg')).toBeNull();
    expect(parseCoverFileName('../abc-v1.jpg')).toBeNull();
    expect(parseCoverFileName('abc-v1.png')).toBeNull();
  });
});

describe('createLocalCoverStore', () => {
  it('扫目录：每本书取最新版本，旧版本和下到一半的临时文件清掉', async () => {
    const files = createFakeCoverFiles();
    files.put('abc-v1.jpg');
    files.put('abc-v3.jpg');
    files.put('abc-v2.jpg');
    files.put('xyz-v1.jpg');
    files.put('xyz-v2.part.jpg');
    files.put('notes.txt');
    const store = createLocalCoverStore(files);

    expect(store.get('abc')).toBeNull(); // 扫完之前没有
    await store.ready();

    expect(store.get('abc')).toEqual({ version: 3, uri: 'file:///docs/covers/abc-v3.jpg' });
    expect(store.get('xyz')?.version).toBe(1);
    expect(store.get('nope')).toBeNull();
    expect(await store.versions()).toEqual(new Map([['abc', 3], ['xyz', 1]]));
    expect(files.names()).toEqual(['abc-v3.jpg', 'notes.txt', 'xyz-v1.jpg']);
  });

  it('保存：带着请求头下到临时文件，校验过了才改名成正式文件，并通知界面', async () => {
    const files = createFakeCoverFiles();
    const store = createLocalCoverStore(files);
    const heard = jest.fn();
    store.subscribe(heard);
    await store.ready();
    heard.mockClear();

    const result = await store.save('abc', 1, URL1, HEADERS);

    expect(result).toEqual({ ok: true, cover: { version: 1, uri: 'file:///docs/covers/abc-v1.jpg' } });
    expect(files.downloads).toEqual([{ url: URL1, headers: HEADERS, name: 'abc-v1.part.jpg' }]);
    expect(files.names()).toEqual(['abc-v1.jpg']);
    expect(store.get('abc')?.version).toBe(1);
    expect(heard).toHaveBeenCalledTimes(1);
  });

  it('换版本：换文件名，旧版本的文件删掉', async () => {
    const files = createFakeCoverFiles();
    files.put('abc-v1.jpg');
    const store = createLocalCoverStore(files);

    const result = await store.save('abc', 2, URL2, HEADERS);

    expect(result.ok).toBe(true);
    expect(store.get('abc')).toEqual({ version: 2, uri: 'file:///docs/covers/abc-v2.jpg' });
    expect(files.names()).toEqual(['abc-v2.jpg']);
  });

  it('下载失败：旧图原样留着', async () => {
    const files = createFakeCoverFiles(() => ({ fail: true }));
    files.put('abc-v1.jpg');
    const store = createLocalCoverStore(files);

    expect(await store.save('abc', 2, URL2, HEADERS)).toEqual({ ok: false, reason: 'download' });
    expect(store.get('abc')?.version).toBe(1);
    expect(files.names()).toEqual(['abc-v1.jpg']);
  });

  it('图太大（到了 1 MB）：不要，临时文件删掉，继续用旧图', async () => {
    const files = createFakeCoverFiles(() => ({ bytes: MAX_COVER_BYTES }));
    files.put('abc-v1.jpg');
    const store = createLocalCoverStore(files);
    const heard = jest.fn();
    await store.ready();
    store.subscribe(heard);

    expect(await store.save('abc', 2, URL2, HEADERS)).toEqual({ ok: false, reason: 'too-large' });
    expect(store.get('abc')).toEqual({ version: 1, uri: 'file:///docs/covers/abc-v1.jpg' });
    expect(files.names()).toEqual(['abc-v1.jpg']);
    expect(heard).not.toHaveBeenCalled();
  });

  it('空文件也不要', async () => {
    const files = createFakeCoverFiles(() => ({ bytes: 0 }));
    const store = createLocalCoverStore(files);
    expect((await store.save('abc', 1, URL1, HEADERS)).ok).toBe(false);
    expect(files.names()).toEqual([]);
  });

  it('解不开的图：不要，临时文件删掉，继续用旧图', async () => {
    const files = createFakeCoverFiles(() => ({ decodable: false }));
    files.put('abc-v1.jpg');
    const store = createLocalCoverStore(files);

    expect(await store.save('abc', 2, URL2, HEADERS)).toEqual({ ok: false, reason: 'undecodable' });
    expect(store.get('abc')?.version).toBe(1);
    expect(files.names()).toEqual(['abc-v1.jpg']);
  });

  it('书 id 里带路径、带怪字符的：不下载', async () => {
    const files = createFakeCoverFiles();
    const store = createLocalCoverStore(files);
    for (const bad of ['../etc', 'a/b', 'a b', '', 'x'.repeat(65), '书']) {
      expect(await store.save(bad, 1, URL1, HEADERS)).toEqual({ ok: false, reason: 'bad-id' });
    }
    expect(await store.save('abc', 1.5, URL1, HEADERS)).toEqual({ ok: false, reason: 'bad-id' });
    expect(files.downloads).toEqual([]);
  });

  it('同一本书同时只下一张', async () => {
    const files = createFakeCoverFiles();
    const store = createLocalCoverStore(files);
    const [a, b] = await Promise.all([store.save('abc', 1, URL1, HEADERS), store.save('abc', 1, URL1, HEADERS)]);
    expect(a).toBe(b);
    expect(files.downloads).toHaveLength(1);
  });

  it('删书：这本书的封面文件全删，别的书不动，并通知界面', async () => {
    const files = createFakeCoverFiles();
    files.put('abc-v2.jpg');
    files.put('abcd-v1.jpg');
    const store = createLocalCoverStore(files);
    await store.ready();
    files.put('abc-v3.part.jpg'); // 下到一半留下的
    const heard = jest.fn();
    store.subscribe(heard);

    await store.remove('abc');

    expect(store.get('abc')).toBeNull();
    expect(store.get('abcd')?.version).toBe(1);
    expect(files.names()).toEqual(['abcd-v1.jpg']);
    expect(heard).toHaveBeenCalledTimes(1);
  });

  it('目录读不出来：当成一张都没有，不抛', async () => {
    const files = createFakeCoverFiles();
    files.list = async () => {
      throw new Error('boom');
    };
    const store = createLocalCoverStore(files);
    await expect(store.versions()).resolves.toEqual(new Map());
  });
});

describe('全 App 共用的那一个', () => {
  afterEach(() => installLocalCovers(null));

  it('没装：一律没有本地封面', () => {
    expect(getLocalCovers()).toBeNull();
    expect(localCoverUri('abc')).toBeNull();
  });

  it('装上之后读得到；封面一变就通知订阅的人', async () => {
    const files = createFakeCoverFiles();
    const store = createLocalCoverStore(files);
    const heard = jest.fn();
    const off = subscribeLocalCovers(heard);
    installLocalCovers(store);
    await store.ready();
    heard.mockClear();

    await store.save('abc', 1, URL1, HEADERS);

    expect(heard).toHaveBeenCalled();
    expect(localCoverUri('abc')).toBe('file:///docs/covers/abc-v1.jpg');
    expect(localCoverUri(undefined)).toBeNull();
    off();
  });
});
