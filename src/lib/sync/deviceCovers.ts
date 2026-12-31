/**
 * 自动封面：设备上的组装（本地封面存取 + 问清单的客户端，接到真实的文件系统、网络和 App 生命周期上）。
 *
 * 这里才碰 React Native / expo；`localCovers.ts`、`coversClient.ts` 都是纯逻辑。
 */

import { AppState } from 'react-native';

import type { BookRepository } from '../import/repository';
import { getCoverArt } from '../library/coverArt';
import { createExpoCoverFiles } from '../library/expoCoverFiles';
import { createLocalCoverStore, installLocalCovers, type CoverFiles, type LocalCoverStore } from '../library/localCovers';
import type { SettingsGateway } from '../settings/store';
import { loadWriterConfig } from '../writer/config';
import type { Transport } from '../writer/transport';
import { createCoverSync, createCoversApi, type CoverSync, type RegenerateOutcome } from './coversClient';
import type { ReaderSync } from './syncManager';

export interface DeviceCoversDeps {
  /** 没包过通知的原始书库（只读它）。 */
  repo: Pick<BookRepository, 'listBooks'>;
  /** 「创作」那边的地址表文件（writer-config.json）。 */
  writerConfigGateway: SettingsGateway;
  transport: Transport;
  /** 测试里换假的；设备上不传。 */
  files?: CoverFiles;
}

/** 书架页要用的两个动作。 */
export interface LibraryCoverActions {
  regenerate(bookId: string): Promise<RegenerateOutcome>;
  /** 删书时调：把这本书的本地封面删掉。 */
  remove(bookId: string): Promise<void>;
}

export interface DeviceCovers extends LibraryCoverActions {
  store: LocalCoverStore;
  sync: CoverSync;
  /** 给快照用：每本书本地的封面版本号。 */
  versions(): Promise<ReadonlyMap<string, number>>;
  /**
   * 接到 App 生命周期上：数据同步每成功一次、App 每回到前台一次，就问一次清单；
   * 接上的当时也问一次。返回拆掉的函数。
   */
  attach(readerSync: Pick<ReaderSync, 'subscribe' | 'getStatus'>): () => void;
}

export function createDeviceCovers(deps: DeviceCoversDeps): DeviceCovers {
  const store = createLocalCoverStore(deps.files ?? createExpoCoverFiles());
  installLocalCovers(store);
  void store.ready();

  const sync = createCoverSync({
    api: createCoversApi({
      transport: deps.transport,
      loadConfig: () => loadWriterConfig(deps.writerConfigGateway),
    }),
    store,
    isForeground: () => AppState.currentState === 'active',
    // 只下「手机上还在、又没有内置插画」的书
    wantedBookIds: async () => {
      const books = await deps.repo.listBooks();
      return new Set(books.filter((b) => getCoverArt(b.title) === null).map((b) => b.id));
    },
  });

  return {
    store,
    sync,
    versions: () => store.versions(),
    regenerate: (bookId) => sync.regenerate(bookId),
    remove: (bookId) => store.remove(bookId),
    attach(readerSync) {
      // 只认「一次推送刚结束、而且成了」：从磁盘补回来的旧状态（hydrate）不算
      let wasSyncing = readerSync.getStatus().syncing;
      const offSync = readerSync.subscribe((status) => {
        const finished = wasSyncing && !status.syncing;
        wasSyncing = status.syncing;
        if (finished && status.lastError === null) void sync.check();
      });
      const sub = AppState.addEventListener('change', (next) => {
        if (next === 'active') void sync.check();
      });
      if (AppState.currentState === 'active') void sync.check();
      return () => {
        offSync();
        sub.remove();
      };
    },
  };
}
