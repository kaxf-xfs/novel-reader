/**
 * 数据同步的 Context：把「什么时候推」接到 App 的生命周期上，并把状态给设置页用。
 *
 *  - App 回到前台 → sync.onForeground()；刚启动也算一次，但晚几秒（别和开屏、读书架抢）
 *  - 任何一处存储写了东西（dataChanged）→ sync.notifyChanged()
 *
 * 没有 Provider 时 useReaderSync() 返回 null，设置页就不画同步那一节（测试、预览里常见）。
 */

import { createContext, useContext, useEffect, useSyncExternalStore, type ReactNode } from 'react';
import { AppState } from 'react-native';

import { onDataChanged } from '../lib/sync/dataChanged';
import type { ReaderSync, SyncOutcome, SyncStatus } from '../lib/sync/syncManager';

const Ctx = createContext<ReaderSync | null>(null);

/** 启动后等这么久再做第一次同步。 */
export const SYNC_START_DELAY_MS = 3000;

export function ReaderSyncProvider({
  sync,
  children,
  startDelayMs = SYNC_START_DELAY_MS,
}: {
  sync: ReaderSync;
  children: ReactNode;
  startDelayMs?: number;
}) {
  useEffect(() => {
    const start = setTimeout(() => {
      if (AppState.currentState === 'active') sync.onForeground();
    }, startDelayMs);
    const sub = AppState.addEventListener('change', (next) => {
      if (next === 'active') sync.onForeground();
    });
    const off = onDataChanged((reason) => sync.notifyChanged(reason));
    return () => {
      clearTimeout(start);
      sub.remove();
      off();
    };
  }, [sync, startDelayMs]);
  return <Ctx.Provider value={sync}>{children}</Ctx.Provider>;
}

export interface ReaderSyncHandle {
  status: SyncStatus;
  syncNow: () => Promise<SyncOutcome>;
}

const NO_STATUS: SyncStatus = {
  syncing: false,
  lastSuccessAt: null,
  lastAttemptAt: null,
  lastError: null,
  lastBytes: null,
  lastVia: null,
};
const noopSubscribe = () => () => {};

export function useReaderSync(): ReaderSyncHandle | null {
  const sync = useContext(Ctx);
  const status = useSyncExternalStore(
    sync ? sync.subscribe : noopSubscribe,
    sync ? sync.getStatus : () => NO_STATUS,
  );
  return sync ? { status, syncNow: sync.syncNow } : null;
}
