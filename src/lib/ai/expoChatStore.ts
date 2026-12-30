/**
 * 问书对话的默认存储：每本书一个小 JSON 文件，放在 App 文档目录（和 ai-config.json 同级）。
 *
 * 惰性创建 + 兜底：拿不到文件系统（单元测试、极端环境）时退回进程内存储——对话记录只是
 * 锦上添花，不能因为它让问书用不了。
 */
import { CHAT_WRITE_METHODS, notifyOnWrite } from '../sync/dataChanged';
import { InMemoryChatStore, createGatewayChatStore, type ChatStore } from './chatThread';

let cached: ChatStore | null = null;

export function defaultChatStore(): ChatStore {
  if (cached) return cached;
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { ExpoSettingsGateway } = require('../settings/expoSettingsGateway') as typeof import('../settings/expoSettingsGateway');
    cached = createGatewayChatStore((fileName) => new ExpoSettingsGateway(fileName));
  } catch {
    cached = new InMemoryChatStore();
  }
  // 对话存了就喊一声，数据同步那边据此把最新的推到电脑
  cached = notifyOnWrite(cached, CHAT_WRITE_METHODS, 'chat');
  return cached;
}
