/**
 * 设备上的实现：XHR 做网络，documentDirectory 里几个 JSON 做落盘（地址配置、本地记忆、缓存）。
 * 单独放一个文件，这样功能区其余部分不直接依赖 expo-file-system，测试和预览里换成假的即可。
 */

import { ExpoSettingsGateway } from '../lib/settings/expoSettingsGateway';
import { createXhrTransport } from '../lib/writer/transport';
import type { WriterServices } from './WriterContext';

export function createDeviceServices(): WriterServices {
  return {
    transport: createXhrTransport(),
    configGateway: new ExpoSettingsGateway('writer-config.json'),
    memoryGateway: new ExpoSettingsGateway('writer-memory.json'),
    cacheGateway: (name) => new ExpoSettingsGateway(name),
  };
}
