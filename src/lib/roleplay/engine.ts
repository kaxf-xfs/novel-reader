/**
 * 入戏：调模型的那一层。
 *
 * 不改共用的 client.ts，只在外面包两件事：
 *  1. 往请求体里加额外参数（DeepSeek 的思考开关）——用一个包着 fetch 的适配器做；
 *  2. 流式不通时退回整段：真机上 expo/fetch 的流式有过「收不到数据」的情况，
 *     入戏不能因此整个用不了。流式失败且一个字都没收到，就用普通请求再发一次，
 *     写完整段显示；同一次运行里记住这件事，之后直接走整段，不再每次先白等一回。
 */

import { AiError, chatComplete, chatStream, type ChatMessage, type ChatResult } from '../ai/client';
import type { AiConfig } from '../ai/config';
import type { RoleplayQuality } from './types';

export type RoleplayTask = 'chat' | 'story' | 'dossier' | 'cards';

export interface GenModel {
  config: AiConfig;
  /** 并进请求体的额外参数。 */
  extraBody: Record<string, unknown>;
  maxTokens: number;
  /** 思考模式不接受 temperature，这时为 undefined。 */
  temperature?: number;
  thinking: boolean;
}

/** 「精」档用的模型：DeepSeek 写长文最好的那个。 */
export const FINE_MODEL = 'deepseek-v4-pro';

export function isDeepSeek(baseUrl: string): boolean {
  return /deepseek\.com/i.test(baseUrl);
}

/**
 * 按「文笔档 + 这次要干什么」定模型和参数（2026-12 用《风月大陆》实测后定的，见报告）。
 *
 * DeepSeek：
 *  - 立传：Pro + 低强度思考。约一分钟；不思考的 Flash 只会把原文的词罗列一遍，立不住人。
 *  - 快档：读者配置的模型（默认就是 Flash）+ 思考。Flash 的思考很短，一两秒出第一个字，
 *    但比不思考明显敢写、肯往前走。
 *  - 精档：Pro + 思考（对话低强度、番外高强度）。更像原书的笔调，慢、贵。
 *  - 行动卡 / 由头灵感：短活，不思考。
 * 思考开关是请求体里的 `thinking`；思考的字数算在 max_tokens 里，所以上限给足；思考时不接受 temperature。
 * 别家的服务不认识这些参数：原样用读者配置的模型，不加额外参数。
 */
export function resolveModel(config: AiConfig, quality: RoleplayQuality, task: RoleplayTask): GenModel {
  if (!isDeepSeek(config.baseUrl)) {
    const maxTokens = { chat: 1600, story: 8000, dossier: 4000, cards: 1200 }[task];
    const temperature = { chat: 1.0, story: 1.0, dossier: 0.3, cards: 1.0 }[task];
    return { config, extraBody: {}, maxTokens, temperature, thinking: false };
  }
  if (task === 'cards') {
    return { config, extraBody: { thinking: { type: 'disabled' } }, maxTokens: 1200, temperature: 1.0, thinking: false };
  }
  const pro = { ...config, model: FINE_MODEL };
  if (task === 'dossier') {
    return { config: pro, extraBody: { thinking: { type: 'enabled' }, reasoning_effort: 'low' }, maxTokens: 20000, thinking: true };
  }
  if (quality === 'fine') {
    return {
      config: pro,
      extraBody: { thinking: { type: 'enabled' }, reasoning_effort: task === 'story' ? 'high' : 'low' },
      maxTokens: 32768,
      thinking: true,
    };
  }
  return { config, extraBody: { thinking: { type: 'enabled' } }, maxTokens: task === 'story' ? 24000 : 12000, thinking: true };
}

/** 包一层 fetch：把 extra 并进 JSON 请求体。请求体不是 JSON 就原样放行。 */
export function withExtraBody(fetchImpl: typeof fetch, extra: Record<string, unknown>): typeof fetch {
  if (Object.keys(extra).length === 0) return fetchImpl;
  const wrapped = (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
    if (init && typeof init.body === 'string') {
      try {
        const body = JSON.parse(init.body) as Record<string, unknown>;
        return fetchImpl(input, { ...init, body: JSON.stringify({ ...body, ...extra }) });
      } catch {
        // 不是 JSON：原样发。
      }
    }
    return fetchImpl(input, init);
  };
  return wrapped as typeof fetch;
}

/**
 * 「这台设备收不到流式」的记号：记在哪个服务地址上、到什么时候为止。
 * 只有「流式失败、紧接着整段却成功了」才记（断网那种两边都失败的不算），过一阵自动失效再试一次流式。
 */
let brokenFor: { baseUrl: string; until: number } | null = null;
const BROKEN_TTL_MS = 10 * 60_000;
export function resetStreamState(): void {
  brokenFor = null;
}
export function isStreamBroken(baseUrl?: string, now: number = Date.now()): boolean {
  if (!brokenFor || now > brokenFor.until) return false;
  return baseUrl === undefined || brokenFor.baseUrl === baseUrl;
}

export interface GenerateParams {
  model: GenModel;
  messages: ChatMessage[];
  /** 能边到边读的 fetch（expo/fetch）；没有就用全局的。 */
  fetchStream?: typeof fetch;
  /** 普通 fetch（整段返回时用）；默认全局 fetch。 */
  fetchPlain?: typeof fetch;
  signal?: AbortSignal;
  onDelta: (delta: string) => void;
  /** 退回整段时通知界面（提示语要换）。 */
  onWhole?: () => void;
  responseFormat?: 'json_object';
}

export interface GenerateResult extends ChatResult {
  /** false = 这次是整段返回的。 */
  streamed: boolean;
}

/** 思考模型整段返回要等很久。 */
const WHOLE_TIMEOUT_MS = 480_000;

function plainFetch(p: GenerateParams): typeof fetch {
  return withExtraBody(p.fetchPlain ?? fetch, p.model.extraBody);
}

async function generateWhole(p: GenerateParams): Promise<GenerateResult> {
  p.onWhole?.();
  const res = await chatComplete({
    config: p.model.config,
    messages: p.messages,
    signal: p.signal,
    maxTokens: p.model.maxTokens,
    temperature: p.model.temperature,
    timeoutMs: WHOLE_TIMEOUT_MS,
    responseFormat: p.responseFormat,
    fetchImpl: plainFetch(p),
  });
  if (res.content) p.onDelta(res.content);
  return { ...res, streamed: false };
}

/** 网络错误来得这么快，才像是「根本收不了流」；拖了很久才断，是连接中途掉了，不替读者重发一遍。 */
const FAST_FAIL_MS = 20_000;

/**
 * 流式生成；流式不通就退回整段。
 *
 * 「不通」= 一个正文字都没收到，就报了「无法识别」、空闲超时，或者刚发出去就网络错误。这时用普通请求
 * 再发一次；整段成功了，才记下「这台设备收不到流式」，之后一阵子直接走整段。
 * 不重试的：读者点了停止、Key 不对、余额不足、已经出了字再断、想了很久才断线（那是连接掉了，
 * 重发要把思考的钱再花一遍，交给读者自己点「再试一次」）、流是通的但模型没写出正文。
 */
export async function generate(p: GenerateParams): Promise<GenerateResult> {
  const baseUrl = p.model.config.baseUrl;
  if (isStreamBroken(baseUrl)) return generateWhole(p);
  let got = false;
  const startedAt = Date.now();
  try {
    const res = await chatStream({
      config: p.model.config,
      messages: p.messages,
      signal: p.signal,
      maxTokens: p.model.maxTokens,
      temperature: p.model.temperature,
      // 思考模型出第一个正文字之前可能想很久，但思考的字也在流里走，空闲计时照样被重置。
      idleTimeoutMs: 90_000,
      fetchImpl: withExtraBody(p.fetchStream ?? fetch, p.model.extraBody),
      onDelta: (d) => {
        got = true;
        p.onDelta(d);
      },
    });
    return { ...res, streamed: true };
  } catch (e) {
    if (!(e instanceof AiError) || got || p.signal?.aborted) throw e;
    const fastNetwork = e.kind === 'network' && Date.now() - startedAt < FAST_FAIL_MS;
    if (!(e.kind === 'bad-response' || e.kind === 'timeout' || fastNetwork)) throw e;
    const res = await generateWhole(p);
    // 流式不行、整段行：是流式这条路的问题。两边都不行（断网）不会走到这里。
    if (res.content.trim()) brokenFor = { baseUrl, until: Date.now() + BROKEN_TTL_MS };
    return res;
  }
}

/** 不需要逐字显示的短活（立传、出卡）：直接整段要。 */
export async function complete(p: Omit<GenerateParams, 'onDelta' | 'onWhole' | 'fetchStream'>): Promise<ChatResult> {
  return chatComplete({
    config: p.model.config,
    messages: p.messages,
    signal: p.signal,
    maxTokens: p.model.maxTokens,
    temperature: p.model.temperature,
    timeoutMs: p.model.thinking ? WHOLE_TIMEOUT_MS : 120_000,
    responseFormat: p.responseFormat,
    fetchImpl: withExtraBody(p.fetchPlain ?? fetch, p.model.extraBody),
  });
}
