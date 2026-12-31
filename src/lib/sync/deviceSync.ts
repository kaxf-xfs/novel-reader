/**
 * 数据同步：设备上的组装（把快照构造、上传、触发管理器接到真实的存储和网络上）。
 *
 * 这里才碰 React Native / expo；`snapshot.ts`、`upload.ts`、`syncManager.ts` 都是纯逻辑。
 */

import { AppState, Platform } from 'react-native';

import { loadAiConfig } from '../ai/config';
import { defaultChatStore } from '../ai/expoChatStore';
import type { ChatStore } from '../ai/chatThread';
import type { BookRepository } from '../import/repository';
import { defaultRoleplayStore } from '../roleplay/expoRoleplayStore';
import type { RoleplayStore } from '../roleplay/store';
import { loadSettings, type SettingsGateway } from '../settings/store';
import { loadWriterConfig } from '../writer/config';
import type { Transport } from '../writer/transport';
import { buildSnapshot, type SnapshotAppInfo } from './snapshot';
import { createReaderSync, type ReaderSync, type SyncStatus } from './syncManager';
import { createSyncUploader, describeSyncError } from './upload';

const BASE_VERSION = '1.0.0';

function pad2(n: number): string {
  return n < 10 ? `0${n}` : `${n}`;
}

/** 手机上跑的是哪一版（OTA 更新的编号和发布时间）。拿不到 expo-updates 就只给基础版本号。 */
export function readAppInfo(): SnapshotAppInfo {
  const info: SnapshotAppInfo = {
    version: BASE_VERSION,
    platform: Platform.OS,
    osVersion: String(Platform.Version ?? ''),
    updateId: null,
    updateCreatedAt: null,
    runtimeVersion: null,
  };
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const Updates = require('expo-updates') as { updateId?: string | null; createdAt?: Date | null; runtimeVersion?: string | null };
    info.updateId = typeof Updates.updateId === 'string' ? Updates.updateId : null;
    info.runtimeVersion = typeof Updates.runtimeVersion === 'string' ? Updates.runtimeVersion : null;
    const created = Updates.createdAt instanceof Date ? Updates.createdAt.getTime() : NaN;
    if (Number.isFinite(created)) {
      info.updateCreatedAt = created;
      const d = new Date(created);
      info.version = `${BASE_VERSION} · OTA ${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
    }
  } catch {
    // 留基础版本号
  }
  return info;
}

/** 设备名：电脑那边拿它当文件名（每台设备留最新一份），所以要稳定，不带系统版本号。 */
export function deviceName(): string {
  return Platform.OS === 'ios' ? 'iphone' : Platform.OS;
}

export interface DeviceSyncDeps {
  /** 没包过通知的原始书库（只读它）。 */
  repo: BookRepository;
  settingsGateway: SettingsGateway;
  aiGateway: SettingsGateway;
  /** 「创作」那边的地址表文件（writer-config.json）。 */
  writerConfigGateway: SettingsGateway;
  transport: Transport;
  /** 存「最近同步时间」的小文件。 */
  stateGateway?: SettingsGateway;
  chatStore?: ChatStore;
  roleplayStore?: RoleplayStore;
  /** 手机本地已下载的封面版本号（进快照的 coverVersion）。 */
  localCoverVersions?: () => Promise<ReadonlyMap<string, number>>;
}

type SavedState = Pick<SyncStatus, 'lastSuccessAt' | 'lastAttemptAt' | 'lastError' | 'lastBytes' | 'lastVia'>;

function parseSavedState(raw: string | null): Partial<SavedState> {
  if (!raw) return {};
  try {
    const p = JSON.parse(raw) as Record<string, unknown>;
    const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
    return {
      lastSuccessAt: num(p.lastSuccessAt),
      lastAttemptAt: num(p.lastAttemptAt),
      lastError: typeof p.lastError === 'string' ? p.lastError : null,
      lastBytes: num(p.lastBytes),
      lastVia: p.lastVia === 'lan' || p.lastVia === 'tunnel' ? p.lastVia : null,
    };
  } catch {
    return {};
  }
}

export function createDeviceReaderSync(deps: DeviceSyncDeps): ReaderSync {
  const app = readAppInfo();
  const device = deviceName();
  const chapterCountCache = new Map<string, number>();
  const upload = createSyncUploader({
    transport: deps.transport,
    loadConfig: () => loadWriterConfig(deps.writerConfigGateway),
  });

  const sync = createReaderSync({
    isForeground: () => AppState.currentState === 'active',
    describeError: describeSyncError,
    push: async () => {
      const snapshot = await buildSnapshot({
        repo: deps.repo,
        chatStore: deps.chatStore ?? defaultChatStore(),
        roleplayStore: deps.roleplayStore ?? defaultRoleplayStore(),
        readSettings: () => loadSettings(deps.settingsGateway),
        readAiConfig: () => loadAiConfig(deps.aiGateway),
        readWriterConfig: () => loadWriterConfig(deps.writerConfigGateway),
        app,
        chapterCountCache,
        localCoverVersions: deps.localCoverVersions,
      });
      return upload({ device, appVersion: app.version, at: Date.now(), snapshot });
    },
  });

  const stateGateway = deps.stateGateway;
  if (stateGateway) {
    void stateGateway
      .read()
      .then((raw) => sync.hydrate(parseSavedState(raw)))
      .catch(() => undefined);
    sync.subscribe((s) => {
      if (s.syncing) return;
      const saved: SavedState = {
        lastSuccessAt: s.lastSuccessAt,
        lastAttemptAt: s.lastAttemptAt,
        lastError: s.lastError,
        lastBytes: s.lastBytes,
        lastVia: s.lastVia,
      };
      try {
        void stateGateway.write(JSON.stringify(saved)).catch(() => undefined);
      } catch {
        // 记不下不要紧
      }
    });
  }
  return sync;
}
