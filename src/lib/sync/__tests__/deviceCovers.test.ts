/**
 * 自动封面在设备上的接线：什么时候去问电脑（同步成功之后 / 回到前台 / 接上的当时），
 * 以及只下「手机上还在、又没有内置插画」的书。网络和文件都是假的。
 */
import { AppState, type AppStateStatus } from 'react-native';

import { InMemoryBookRepository, type BookRecord } from '../../import/repository';
import { getLocalCovers, installLocalCovers } from '../../library/localCovers';
import { createFakeCoverFiles } from '../../library/testing/fakeCoverFiles';
import { InMemorySettingsGateway } from '../../settings/store';
import { PROBE_OK, createFakeTransport, type FakeRequest } from '../../writer/testing/fakeTransport';
import { READER_COVERS_PATH, READER_COVERS_REGENERATE_PATH } from '../coversClient';
import { createDeviceCovers } from '../deviceCovers';
import { INITIAL_SYNC_STATUS, type SyncStatus } from '../syncManager';

const LAN_URL = 'http://192.168.50.139:3000';

function book(id: string, title: string): BookRecord {
  return { id, title, originalName: `${title}.txt`, encoding: 'utf-8', sizeBytes: 1, importedAt: 1, coverColor: '#000000', strategy: 'regex', normalizedPath: `/docs/books/${id}.txt` };
}

/** 假的数据同步：测试自己喊「开始推 / 推完了」。 */
function fakeReaderSync() {
  let status: SyncStatus = { ...INITIAL_SYNC_STATUS };
  const listeners = new Set<(s: SyncStatus) => void>();
  return {
    getStatus: () => status,
    subscribe(l: (s: SyncStatus) => void) {
      listeners.add(l);
      return () => {
        listeners.delete(l);
      };
    },
    emit(patch: Partial<SyncStatus>) {
      status = { ...status, ...patch };
      for (const l of Array.from(listeners)) l(status);
    },
    listenerCount: () => listeners.size,
  };
}

async function setup(covers: Array<{ bookId: string; version: number }> = [], onDisk: string[] = []) {
  const repo = new InMemoryBookRepository();
  await repo.addBook(book('b1', '长夜行'));
  await repo.addBook(book('b2', '凡人修仙传'));
  const log: FakeRequest[] = [];
  const transport = createFakeTransport((req) => {
    if (req.path === READER_COVERS_PATH) {
      return { json: { ok: true, covers: covers.map((c) => ({ ...c, path: `/api/reader-covers/image?bookId=${c.bookId}&v=${c.version}` })), pending: 0 } };
    }
    if (req.path === READER_COVERS_REGENERATE_PATH) return { json: { ok: true } };
    return PROBE_OK;
  }, log);
  const files = createFakeCoverFiles();
  for (const name of onDisk) files.put(name);
  const writerConfigGateway = new InMemorySettingsGateway();
  await writerConfigGateway.write(JSON.stringify({ servers: [{ id: 'a', label: '家里', url: LAN_URL }], lastGoodId: null }));
  const device = createDeviceCovers({ repo, writerConfigGateway, transport, files });
  const listCalls = () => log.filter((r) => r.path === READER_COVERS_PATH).length;
  return { repo, files, device, log, listCalls };
}

/** 等后台那几步异步活跑完。 */
const settle = async () => {
  for (let i = 0; i < 20; i++) await new Promise<void>((r) => setImmediate(r));
};

describe('createDeviceCovers', () => {
  let appStateHandler: ((s: AppStateStatus) => void) | null = null;
  let removed = 0;

  beforeEach(() => {
    appStateHandler = null;
    removed = 0;
    AppState.currentState = 'active';
    jest.spyOn(AppState, 'addEventListener').mockImplementation(((_type: string, handler: (s: AppStateStatus) => void) => {
      appStateHandler = handler;
      return { remove: () => { removed += 1; } };
    }) as never);
  });
  afterEach(() => {
    jest.restoreAllMocks();
    installLocalCovers(null);
  });

  it('装成全 App 共用的那一个（BookCover 从它读）；版本号给快照用', async () => {
    const { device } = await setup([], ['b1-v2.jpg']);
    expect(getLocalCovers()).toBe(device.store);
    expect(await device.versions()).toEqual(new Map([['b1', 2]]));
  });

  it('接上的当时问一次；之后每次同步成功问一次、每次回到前台问一次', async () => {
    const { device, listCalls } = await setup();
    const readerSync = fakeReaderSync();

    const detach = device.attach(readerSync);
    await settle();
    expect(listCalls()).toBe(1);

    readerSync.emit({ syncing: true });
    await settle();
    expect(listCalls()).toBe(1); // 还在推，不问
    readerSync.emit({ syncing: false, lastSuccessAt: 123, lastError: null });
    await settle();
    expect(listCalls()).toBe(2);

    appStateHandler!('background');
    await settle();
    expect(listCalls()).toBe(2);
    appStateHandler!('active');
    await settle();
    expect(listCalls()).toBe(3);

    detach();
    expect(readerSync.listenerCount()).toBe(0);
    expect(removed).toBe(1);
  });

  it('同步没推上：不问；从磁盘补回来的旧状态（没有真的推过）也不问', async () => {
    const { device, listCalls } = await setup();
    const readerSync = fakeReaderSync();
    device.attach(readerSync);
    await settle();

    readerSync.emit({ lastSuccessAt: 99 }); // hydrate
    readerSync.emit({ syncing: true });
    readerSync.emit({ syncing: false, lastError: '没连上' });
    await settle();

    expect(listCalls()).toBe(1);
  });

  it('只下「手机上还在、又没有内置插画」的书，下好就读得到', async () => {
    const { device, files } = await setup([
      { bookId: 'b1', version: 1 }, // 没内置 → 下
      { bookId: 'b2', version: 1 }, // 凡人修仙传有内置 → 不下
      { bookId: 'gone', version: 1 }, // 手机上没有这本 → 不下
    ]);
    device.attach(fakeReaderSync());
    await settle();

    expect(files.names()).toEqual(['b1-v1.jpg']);
    expect(files.downloads[0].url).toBe(`${LAN_URL}/api/reader-covers/image?bookId=b1&v=1`);
    expect(device.store.get('b1')?.version).toBe(1);
  });

  it('书架用的两个动作：重新生成 → 发给电脑；删书 → 删本地图', async () => {
    const { device, files, log } = await setup([], ['b1-v1.jpg']);

    expect(await device.regenerate('b1')).toBe('ok');
    expect(log.find((r) => r.path === READER_COVERS_REGENERATE_PATH)?.body).toEqual({ bookId: 'b1' });

    await device.remove('b1');
    expect(files.names()).toEqual([]);
    await settle();
  });
});
