/**
 * 长卷 · 阅读节奏的落盘：App 文档目录下一个很小的 JSON（reading-pace.json）。
 *
 * 读写都不抛错：节奏只是锦上添花，文件坏了、写不进去，都退回「还没有数据」，
 * 不能因为它影响阅读。
 */

import { InMemorySettingsGateway, type SettingsGateway } from '../settings/store';
import { EMPTY_PACE, sanitizePace, type PaceState } from './pace';

export const PACE_FILE = 'reading-pace.json';

export async function loadPace(gateway: SettingsGateway): Promise<PaceState> {
  try {
    const raw = await gateway.read();
    return raw ? sanitizePace(JSON.parse(raw)) : EMPTY_PACE;
  } catch {
    return EMPTY_PACE;
  }
}

export async function savePace(gateway: SettingsGateway, state: PaceState): Promise<void> {
  try {
    await gateway.write(JSON.stringify(state));
  } catch {
    // 写不进去就算了，下次读完一章再试。
  }
}

let cached: SettingsGateway | null = null;

/**
 * 默认存储。惰性创建；拿不到文件系统（单元测试、极端环境）时退回进程内存储。
 */
export function defaultPaceGateway(): SettingsGateway {
  if (cached) return cached;
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { ExpoSettingsGateway } = require('../settings/expoSettingsGateway') as typeof import('../settings/expoSettingsGateway');
    cached = new ExpoSettingsGateway(PACE_FILE);
  } catch {
    cached = new InMemorySettingsGateway();
  }
  return cached;
}
