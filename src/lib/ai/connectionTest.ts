/**
 * 「设置 → 测试连接」：用当前填的地址 / Key / 模型发一句极短的话，走和问书完全相同的路径
 *（expo/fetch 流式 → 读不出就自动改发普通请求），把结果翻成一句人话 + 一行脱敏详情。
 * 只发「好」这样的测试句，不带任何书的内容，所以不需要先同意发送正文。
 */
import { AiError, chatStream } from './client';
import type { AiConfig } from './config';
import { aiErrorText } from './errorText';

export interface ConnectionTestResult {
  ok: boolean;
  /** 一句话结论。 */
  title: string;
  /** 次要信息：模型、耗时、或出错时的脱敏诊断。 */
  detail?: string;
  /** 模型的回复（截短）。 */
  reply?: string;
}

export interface ConnectionTestDeps {
  /** 能边到边读的 fetch（App 里是 expo/fetch）；拿不到就是 null。 */
  streamFetch: typeof fetch | null;
  /** 改发普通请求用的 fetch（默认全局 fetch）。 */
  fallbackFetch?: typeof fetch;
  signal?: AbortSignal;
  now?: () => number;
}

/** 人已经在「设置」里了：去掉「到「设置」里」这类指路；「无法识别」改成看下面的详情。 */
function inSettingsText(e: unknown): string {
  if (e instanceof AiError && e.kind === 'bad-response') {
    return 'AI 服务返回的内容无法识别，看下面的详情，确认服务地址是 OpenAI 兼容接口。';
  }
  return aiErrorText(e).replace(/到「设置」里/g, '');
}

export async function testAiConnection(config: AiConfig, deps: ConnectionTestDeps): Promise<ConnectionTestResult> {
  const now = deps.now ?? Date.now;
  const started = now();
  try {
    const res = await chatStream({
      config,
      messages: [{ role: 'user', content: '这是一次连接测试，请只回复一个字：好' }],
      onDelta: () => undefined,
      fetchImpl: deps.streamFetch ?? undefined,
      fallbackFetchImpl: deps.fallbackFetch,
      signal: deps.signal,
      idleTimeoutMs: 30_000,
    });
    const ms = now() - started;
    const title = res.viaFallback
      ? '连接正常，但逐字显示没成功，已自动改用整段返回（回答会整段出现）。'
      : deps.streamFetch
        ? '连接正常，回答可以逐字显示。'
        : '连接正常（这台设备不支持逐字显示，回答会整段出现）。';
    return {
      ok: true,
      title,
      reply: res.content.trim().slice(0, 40),
      detail: `模型 ${config.model} · ${ms} 毫秒${res.viaFallback ? ' · 已改用普通请求' : ''}`,
    };
  } catch (e) {
    return {
      ok: false,
      title: inSettingsText(e),
      detail: e instanceof AiError ? e.detail ?? e.message : undefined,
    };
  }
}
