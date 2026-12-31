/**
 * 设备上的封面落盘：expo-file-system 换成内存里的假文件系统，Image.getSize 换成假的。
 * 不碰真文件，不发真请求。
 */
import { Image } from 'react-native';

import { createExpoCoverFiles } from '../expoCoverFiles';
import { createLocalCoverStore } from '../localCovers';

interface MockDisk {
  files: Map<string, number>;
  dirs: Set<string>;
  downloads: Array<{ url: string; dest: string; options: unknown }>;
  nextDownload: { bytes: number; fail?: boolean };
}

jest.mock('expo-file-system', () => {
  const disk: MockDisk = { files: new Map(), dirs: new Set(), downloads: [], nextDownload: { bytes: 200_000 } };
  const join = (parts: unknown[]) =>
    parts
      .map((p) => (typeof p === 'string' ? p : (p as { uri: string }).uri))
      .map((p, i) => (i === 0 ? p.replace(/\/+$/, '') : p.replace(/^\/+|\/+$/g, '')))
      .join('/');
  class Directory {
    uri: string;
    constructor(...parts: unknown[]) {
      this.uri = join(parts);
    }
    get exists() {
      return disk.dirs.has(this.uri);
    }
    create() {
      disk.dirs.add(this.uri);
    }
    list() {
      return Array.from(disk.files.keys())
        .filter((u) => u.startsWith(`${this.uri}/`))
        .map((u) => new File(u));
    }
  }
  class File {
    uri: string;
    constructor(...parts: unknown[]) {
      this.uri = join(parts);
    }
    get name() {
      return this.uri.slice(this.uri.lastIndexOf('/') + 1);
    }
    get exists() {
      return disk.files.has(this.uri);
    }
    get size() {
      return disk.files.get(this.uri) ?? null;
    }
    delete() {
      if (!disk.files.has(this.uri)) throw new Error('no such file');
      disk.files.delete(this.uri);
    }
    rename(newName: string) {
      const to = `${this.uri.slice(0, this.uri.lastIndexOf('/') + 1)}${newName}`;
      if (disk.files.has(to)) throw new Error('DestinationAlreadyExists');
      disk.files.set(to, disk.files.get(this.uri) ?? 0);
      disk.files.delete(this.uri);
      this.uri = to;
    }
    static downloadFileAsync = async (url: string, dest: File, options?: { idempotent?: boolean }) => {
      disk.downloads.push({ url, dest: dest.uri, options });
      if (disk.nextDownload.fail) throw new Error('UnableToDownload: 404');
      if (disk.files.has(dest.uri) && !options?.idempotent) throw new Error('DestinationAlreadyExists');
      disk.files.set(dest.uri, disk.nextDownload.bytes);
      return dest;
    };
  }
  return { File, Directory, Paths: { document: { uri: 'file:///docs' } }, __disk: disk };
});

const disk = (jest.requireMock('expo-file-system') as { __disk: MockDisk }).__disk;
const DIR = 'file:///docs/covers';
const HEADERS = { 'x-reader-sync-token': 'novel-reader-sync-2026' };
const URL1 = 'http://pc/api/reader-covers/image?bookId=abc&v=1';

function mockGetSize(ok: boolean | 'hang') {
  return jest.spyOn(Image, 'getSize').mockImplementation(((_uri: string, success: (w: number, h: number) => void, failure?: (e: unknown) => void) => {
    if (ok === 'hang') return;
    if (ok) success(683, 1024);
    else failure?.(new Error('decode'));
  }) as never);
}

describe('createExpoCoverFiles（mock expo-file-system）', () => {
  beforeEach(() => {
    disk.files.clear();
    disk.dirs.clear();
    disk.downloads.length = 0;
    disk.nextDownload = { bytes: 200_000 };
  });
  afterEach(() => jest.restoreAllMocks());

  it('目录还没有：列出来是空的，不抛', async () => {
    expect(await createExpoCoverFiles().list()).toEqual([]);
  });

  it('下载：建 covers 目录，用 File.downloadFileAsync 带请求头下到指定文件（可覆盖），返回字节数', async () => {
    const files = createExpoCoverFiles();
    const bytes = await files.download(URL1, HEADERS, 'abc-v1.part.jpg');

    expect(bytes).toBe(200_000);
    expect(disk.dirs.has(DIR)).toBe(true);
    expect(disk.downloads).toEqual([{ url: URL1, dest: `${DIR}/abc-v1.part.jpg`, options: { headers: HEADERS, idempotent: true } }]);
    expect(await files.list()).toEqual(['abc-v1.part.jpg']);
    expect(files.uri('abc-v1.jpg')).toBe(`${DIR}/abc-v1.jpg`);
  });

  it('改名：目标已有就盖掉；删除：本来没有不算错', async () => {
    const files = createExpoCoverFiles();
    disk.files.set(`${DIR}/abc-v1.jpg`, 1);
    disk.files.set(`${DIR}/abc-v1.part.jpg`, 2);

    await files.rename('abc-v1.part.jpg', 'abc-v1.jpg');
    expect(Array.from(disk.files)).toEqual([[`${DIR}/abc-v1.jpg`, 2]]);

    await files.remove('abc-v1.jpg');
    await expect(files.remove('abc-v1.jpg')).resolves.toBeUndefined();
    expect(disk.files.size).toBe(0);
  });

  it('能不能解码：Image.getSize 读得出宽高算能，报错算不能，一直不回（超时）也算不能', async () => {
    const files = createExpoCoverFiles(20);
    const ok = mockGetSize(true);
    expect(await files.canDecode('abc-v1.part.jpg')).toBe(true);
    expect(ok).toHaveBeenCalledWith(`${DIR}/abc-v1.part.jpg`, expect.any(Function), expect.any(Function));
    mockGetSize(false);
    expect(await files.canDecode('abc-v1.part.jpg')).toBe(false);
    mockGetSize('hang');
    expect(await files.canDecode('abc-v1.part.jpg')).toBe(false);
  });

  it('整条路：下载 → 校验 → 改名；换版本删旧文件；删书清干净', async () => {
    mockGetSize(true);
    const store = createLocalCoverStore(createExpoCoverFiles());

    expect((await store.save('abc', 1, URL1, HEADERS)).ok).toBe(true);
    expect(Array.from(disk.files.keys())).toEqual([`${DIR}/abc-v1.jpg`]);

    expect((await store.save('abc', 2, URL1.replace('v=1', 'v=2'), HEADERS)).ok).toBe(true);
    expect(Array.from(disk.files.keys())).toEqual([`${DIR}/abc-v2.jpg`]);
    expect(store.get('abc')).toEqual({ version: 2, uri: `${DIR}/abc-v2.jpg` });

    await store.remove('abc');
    expect(disk.files.size).toBe(0);
  });

  it('校验不过（过大 / 解不开 / 下不下来）：旧图还在，没留下临时文件', async () => {
    mockGetSize(true);
    const store = createLocalCoverStore(createExpoCoverFiles());
    await store.save('abc', 1, URL1, HEADERS);

    disk.nextDownload = { bytes: 3 * 1024 * 1024 };
    expect(await store.save('abc', 2, URL1, HEADERS)).toEqual({ ok: false, reason: 'too-large' });

    disk.nextDownload = { bytes: 200_000 };
    mockGetSize(false);
    expect(await store.save('abc', 3, URL1, HEADERS)).toEqual({ ok: false, reason: 'undecodable' });

    disk.nextDownload = { bytes: 0, fail: true };
    expect(await store.save('abc', 4, URL1, HEADERS)).toEqual({ ok: false, reason: 'download' });

    expect(Array.from(disk.files.keys())).toEqual([`${DIR}/abc-v1.jpg`]);
    expect(store.get('abc')?.version).toBe(1);
  });
});
