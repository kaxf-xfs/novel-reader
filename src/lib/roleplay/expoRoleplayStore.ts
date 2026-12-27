/**
 * 入戏存档的默认实现：App 文档目录里的小 JSON 文件（和问书对话、AI 配置同一套）。
 *
 * 惰性创建 + 兜底：拿不到文件系统（单元测试、极端环境）时退回进程内存储——存档只是
 * 锦上添花，不能因为它让入戏用不了。
 */
import { createGatewayRoleplayStore, createMemoryRoleplayStore, type RoleplayStore } from './store';

let cached: RoleplayStore | null = null;

export function defaultRoleplayStore(): RoleplayStore {
  if (cached) return cached;
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { ExpoSettingsGateway } = require('../settings/expoSettingsGateway') as typeof import('../settings/expoSettingsGateway');
    cached = createGatewayRoleplayStore((fileName) => new ExpoSettingsGateway(fileName));
  } catch {
    cached = createMemoryRoleplayStore();
  }
  return cached;
}
