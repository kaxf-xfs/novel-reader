/**
 * 入戏：调模型的那一层。
 *
 * 共用的 client.ts 负责收流式、解码（含 Hermes 下的 UTF-8 解码修复）和「流式一个字没收到就改发
 * 一次普通请求」；入戏在它外面只多管三件事：
 *  1. 按文笔档开思考：用 client 的 `extraBody`，排在 client 默认的「关思考」后面，盖得过它；
 *     流式失败改发普通请求时也带着，两次参数一致。
 *  2. 退路只有一层：client 改发时通知界面「写完会整段出现」，并记下这台设备一阵子收不到流式；
 *     入戏自己只补 client 不管的那一种——一个字节都没收到就空闲超时。
 *  3. 流是通的、模型没写出正文：不重发（思考的钱已经花了），交回空正文由上层报「没写出东西」。
 */

import { AiError, chatComplete, chatStream, type ChatMessage, type ChatResult } from '../ai/client';
import type { AiConfig } from '../ai/config';
import type { RoleplayQuality } from './types';

/**
 * tidy：「自己设一个」的设定框里点「整理一下」，把语音输入的设定修错字、理顺。
 * weigh：番外每段正文之前，先替对方把读者这一步的账算一遍（prompts.ts 的 weighMessages）。
 */
export type RoleplayTask = 'chat' | 'story' | 'dossier' | 'cards' | 'tidy' | 'weigh';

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

/** 整理设定：设定框最多 2000 字，整理后只会更短，3000 个 token 放得下；温度低，只修不改。 */
const TIDY_MAX_TOKENS = 3000;
const TIDY_TEMPERATURE = 0.2;
/** 替对方算账：四五句话，800 个 token 足够；温度比出卡低一点，判断稳些。 */
const WEIGH_MAX_TOKENS = 800;
const WEIGH_TEMPERATURE = 0.7;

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
 *  - 精档（默认）：Pro + 思考（对话低强度、番外高强度）。更像原书的笔调，慢、贵。
 *  - 行动卡 / 由头灵感：Pro，不思考（短活，用不着想）。
 *  - 整理设定：Pro，不思考，低温度（只修字、不发挥）。
 *  - 番外替对方算账：Pro，不思考，温度 0.7（两档都算：对方真不真，和文笔档无关）。
 * 思考开关是请求体里的 `thinking`；思考的字数算在 max_tokens 里，所以上限给足；思考时不接受 temperature。
 * 别家的服务不认识这些参数：原样用读者配置的模型，不加额外参数。
 */
export function resolveModel(config: AiConfig, quality: RoleplayQuality, task: RoleplayTask): GenModel {
  if (!isDeepSeek(config.baseUrl)) {
    const maxTokens = { chat: 1600, story: 8000, dossier: 4000, cards: 1200, tidy: TIDY_MAX_TOKENS, weigh: WEIGH_MAX_TOKENS }[task];
    const temperature = { chat: 1.0, story: 1.0, dossier: 0.3, cards: 1.0, tidy: TIDY_TEMPERATURE, weigh: WEIGH_TEMPERATURE }[task];
    return { config, extraBody: {}, maxTokens, temperature, thinking: false };
  }
  const pro = { ...config, model: FINE_MODEL };
  if (task === 'tidy') {
    return { config: pro, extraBody: { thinking: { type: 'disabled' } }, maxTokens: TIDY_MAX_TOKENS, temperature: TIDY_TEMPERATURE, thinking: false };
  }
  if (task === 'weigh') {
    return { config: pro, extraBody: { thinking: { type: 'disabled' } }, maxTokens: WEIGH_MAX_TOKENS, temperature: WEIGH_TEMPERATURE, thinking: false };
  }
  if (task === 'cards') {
    return { config: pro, extraBody: { thinking: { type: 'disabled' } }, maxTokens: 1200, temperature: 1.0, thinking: false };
  }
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

/** 整段要一次。没写出正文（空串 / empty-response）不算错，交回空正文。 */
async function generateWhole(p: GenerateParams): Promise<GenerateResult> {
  p.onWhole?.();
  try {
    const res = await chatComplete({
      config: p.model.config,
      messages: p.messages,
      signal: p.signal,
      maxTokens: p.model.maxTokens,
      temperature: p.model.temperature,
      extraBody: p.model.extraBody,
      timeoutMs: WHOLE_TIMEOUT_MS,
      responseFormat: p.responseFormat,
      fetchImpl: p.fetchPlain ?? fetch,
    });
    if (res.content) p.onDelta(res.content);
    return { ...res, streamed: false };
  } catch (e) {
    if (e instanceof AiError && e.kind === 'empty-response') return { content: '', finishReason: null, streamed: false };
    throw e;
  }
}

function markBroken(baseUrl: string): void {
  brokenFor = { baseUrl, until: Date.now() + BROKEN_TTL_MS };
}

/**
 * 流式生成；流式不通就退回整段（只发一次整段）。
 *
 * - 流式一个正文字都没拿到（读不出、乱码、刚发出去就断）：client 自己改发一次普通请求（带同样的思考参数、
 *   给足几分钟超时），这里通知界面；整段成功了才记下「这台设备收不到流式」，之后一阵子直接走整段。
 * - 一个字节都没收到就空闲超时：client 不改发，这里补发一次整段。
 * 不重试的：读者点了停止、Key 不对、余额不足、地址是网页、已经出了字再断、思考到一半断了（重发要把
 * 思考的钱再花一遍，交给读者自己点「再写一次」）、client 已经改发过一次、流是通的但模型没写出正文。
 */
export async function generate(p: GenerateParams): Promise<GenerateResult> {
  const baseUrl = p.model.config.baseUrl;
  // 没有能边到边读的 fetch（拿不到 expo/fetch）：流式只能等全文一次读回、空闲计时等于总时限，
  // 精档长文必然超时、思考白花一遍钱。直接整段要。
  if (!p.fetchStream || isStreamBroken(baseUrl)) return generateWhole(p);
  let got = false;
  let reasoned = false;
  let fellBack = false;
  try {
    const res = await chatStream({
      config: p.model.config,
      messages: p.messages,
      signal: p.signal,
      maxTokens: p.model.maxTokens,
      temperature: p.model.temperature,
      extraBody: p.model.extraBody,
      // 思考模型出第一个正文字之前可能想很久，但思考的字也在流里走，空闲计时照样被重置。
      idleTimeoutMs: 90_000,
      fetchImpl: p.fetchStream ?? fetch,
      fallbackFetchImpl: p.fetchPlain ?? fetch,
      fallbackTimeoutMs: WHOLE_TIMEOUT_MS,
      resendWhenEmpty: false,
      onFallback: () => {
        fellBack = true;
        p.onWhole?.();
      },
      onReasoning: () => {
        reasoned = true;
      },
      onDelta: (d) => {
        got = true;
        p.onDelta(d);
      },
    });
    if (res.viaFallback) {
      // 流式不行、整段行：是流式这条路的问题。两边都不行（断网）不会走到这里。
      if (res.content.trim()) markBroken(baseUrl);
      return { content: res.content, finishReason: res.finishReason, streamed: false };
    }
    return { ...res, streamed: true };
  } catch (e) {
    if (!(e instanceof AiError) || p.signal?.aborted) throw e;
    if (e.kind === 'empty-response') return { content: '', finishReason: null, streamed: !fellBack };
    if (got || reasoned || fellBack || e.kind !== 'timeout') throw e;
    const res = await generateWhole(p);
    if (res.content.trim()) markBroken(baseUrl);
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
    extraBody: p.model.extraBody,
    timeoutMs: p.model.thinking ? WHOLE_TIMEOUT_MS : 120_000,
    responseFormat: p.responseFormat,
    fetchImpl: p.fetchPlain ?? fetch,
  });
}
