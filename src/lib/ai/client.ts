/**
 * 增量 5: OpenAI 兼容 chat completions 客户端。注入 fetchImpl 可测；
 * AbortController + 超时；错误分类；日志/错误信息脱敏 api key。
 * chatComplete = 非流式（摘要/抽取等后台任务）；chatStream = SSE 流式（问书的回答，
 * 边生成边显示）。
 */

import { Buffer } from 'buffer';

import type { AiConfig } from './config';

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export type AiErrorKind =
  | 'no-key'
  /** 401/403：key 不对、过期或没有权限。 */
  | 'auth'
  | 'cancelled'
  | 'timeout'
  | 'insufficient-balance'
  | 'rate-limited'
  | 'http'
  | 'bad-response'
  /** 返回的是网页（地址填错、填成了官网/控制台/登录页等），不是 AI 接口。 */
  | 'not-ai-endpoint'
  /** 接口正常但没给出正文（思考型模型把长度用完、正文为空/null）。 */
  | 'empty-response'
  | 'network';

export class AiError extends Error {
  kind: AiErrorKind;
  status?: number;
  /**
   * 脱敏后的诊断（状态码、content-type、地址、模型、返回开头 200 字）。只放进界面上可展开的
   * 「详情」和本地对话记录，方便用户截图排查；不进主提示文案。
   */
  detail?: string;
  /**
   * 只有 empty-response 会带：这次空回复的结束原因（`content_filter` = 被内容审核收走）
   * 和有没有思考内容。整理图鉴靠它分清「被挡了，换个办法再试」和「思考把长度用完」（见 isBlockedEmpty）。
   */
  finishReason?: string | null;
  reasoned?: boolean;
  constructor(kind: AiErrorKind, message: string, status?: number, detail?: string) {
    super(message);
    this.name = 'AiError';
    this.kind = kind;
    this.status = status;
    this.detail = detail;
  }
}

/** 被内容审核收走的空回复（DeepSeek：`finish_reason` 是 `content_filter`，正文为空）。 */
export function isContentFiltered(e: unknown): boolean {
  return e instanceof AiError && e.kind === 'empty-response' && e.finishReason === 'content_filter';
}

/**
 * 这次空回复算不算「这一份内容模型不肯写」（章小结 / 图鉴抽取的兜底只接这一种）：
 * 被审核收走的算；没有思考内容、正常结束（`stop` / 没标原因）的空正文也算（别家接口不一定标 content_filter）。
 * 「思考把长度用完」「只有思考没有正文」不算——那是模型 / 参数的问题，每一章都会这样，不能当挡章去换模型。
 * 别的结束原因（如 DeepSeek 的 `insufficient_system_resource`：服务端资源不足）也不算：那是临时故障，该报错重试，
 * 不该记成占位。没带结束原因的 empty-response（不是 chatComplete 抛的）也不算。
 */
export function isBlockedEmpty(e: unknown): boolean {
  if (!(e instanceof AiError) || e.kind !== 'empty-response') return false;
  if (e.finishReason === 'content_filter') return true;
  return (e.finishReason === 'stop' || e.finishReason === null) && !e.reasoned;
}

export interface ChatResult {
  content: string;
  finishReason: string | null;
  /** 流式没拿到可用数据，自动改用一次普通请求拿到的结果（只在发生时出现）。 */
  viaFallback?: true;
}

export interface ChatOptions {
  config: AiConfig;
  messages: ChatMessage[];
  fetchImpl?: typeof fetch;
  signal?: AbortSignal;
  maxTokens?: number;
  temperature?: number;
  timeoutMs?: number;
  /** best-effort JSON mode；部分 endpoint 不支持时静默忽略，由调用方自行做健壮 JSON 解析兜底。 */
  responseFormat?: 'json_object';
  /**
   * 并进请求体的额外参数，排在最后、优先于默认值（包括下面 thinkingParams 的「关思考」）。
   * 入戏的「快 / 精」两档要开思考，就从这里传 `thinking: { type: 'enabled' }`。
   * 流式失败改发普通请求时也会带上，两次请求的参数一致。
   */
  extraBody?: Record<string, unknown>;
}

function redact(text: string, key: string): string {
  return key ? text.split(key).join('***') : text;
}

/**
 * DeepSeek 官方接口（deepseek-flash / deepseek-v4-pro）默认开「思考」：流式先吐一大段
 * reasoning_content、正文迟迟不来；非流式时思考会把 max_tokens 吃完，正文变成空串。
 * 伴读和后台整理都是「照着已读原文作答」，不需要思考，所以对官方地址显式关掉。
 * 出处：https://api-docs.deepseek.com/guides/thinking_mode 与
 * https://api-docs.deepseek.com/api/create-chat-completion 的 `thinking` 参数
 *（`{"type": "enabled" | "disabled"}`，提供时优先于 reasoning_effort）。
 * 只对官方地址发：别家的 OpenAI 兼容接口未必认识这个字段，可能直接报 400。
 */
export function thinkingParams(config: AiConfig): Record<string, unknown> {
  return /^https:\/\/api\.deepseek\.com(\/|$)/i.test(config.baseUrl) ? { thinking: { type: 'disabled' } } : {};
}

/** 请求体里的模型参数：默认值 → 关思考（官方 DeepSeek）→ 调用方的 extraBody（最后，谁都盖不掉它）。 */
function requestParams(opts: ChatOptions): Record<string, unknown> {
  const { config, maxTokens, temperature, responseFormat, extraBody } = opts;
  return {
    ...(maxTokens != null ? { max_tokens: maxTokens } : {}),
    ...(temperature != null ? { temperature } : {}),
    ...(responseFormat != null ? { response_format: { type: responseFormat } } : {}),
    ...thinkingParams(config),
    ...(extraBody ?? {}),
  };
}

function headerOf(res: Response, name: string): string | null {
  try {
    const v = (res.headers as Headers | undefined)?.get?.(name);
    return typeof v === 'string' ? v : null;
  } catch {
    return null;
  }
}

/** 读响应全文。测试替身可能只有 json()，也兼容。text() 自身的失败（断网、取消）照常抛出。 */
async function readBody(res: Response): Promise<string> {
  if (typeof res.text === 'function') return res.text();
  if (typeof res.json === 'function') {
    try {
      return JSON.stringify(await res.json());
    } catch {
      return '';
    }
  }
  return '';
}

function looksLikeHtml(contentType: string | null, text: string): boolean {
  return /text\/html/i.test(contentType ?? '') || /^\s*</.test(text);
}

export interface DiagnosticInput {
  status?: number;
  contentType?: string | null;
  /** 返回内容开头（会再截到 200 字）。 */
  head: string;
  bytes?: number;
  note?: string;
}

/** 一行脱敏诊断：状态码、content-type、地址、模型、返回开头 200 字。不含 key。 */
export function buildDiagnostic(config: AiConfig, info: DiagnosticInput): string {
  const parts: string[] = [];
  if (info.note) parts.push(info.note);
  parts.push(info.status != null ? `HTTP ${info.status}` : 'HTTP ?');
  parts.push(`类型 ${info.contentType || '未标明'}`);
  parts.push(`地址 ${config.baseUrl}/chat/completions`);
  parts.push(`模型 ${config.model}`);
  if (info.bytes != null) parts.push(`收到 ${info.bytes} 字节`);
  const head = info.head.replace(/\s+/g, ' ').trim().slice(0, 200);
  parts.push(`返回开头：${head || '（空）'}`);
  return redact(parts.join(' · '), config.apiKey);
}

/** 非 2xx 响应 → 分类后的 AiError（message 已脱敏，仅供日志；给用户看的文案见 errorText.ts）。 */
async function httpError(res: Response, config: AiConfig): Promise<AiError> {
  let raw = '';
  try {
    raw = await readBody(res);
  } catch {
    raw = '';
  }
  let detail = '';
  try {
    detail = (JSON.parse(raw) as { error?: { message?: string } })?.error?.message ?? '';
  } catch {
    detail = '';
  }
  const contentType = headerOf(res, 'content-type');
  const diag = buildDiagnostic(config, { status: res.status, contentType, head: raw });
  const msg = redact(`AI 请求失败 (${res.status})${detail ? ': ' + detail : ''}`, config.apiKey);
  // 4xx 却回了一张网页：多半是地址填成了官网 / 控制台 / CDN（实测 https://www.deepseek.com 回 403 网页），
  // 说成「Key 不对」会把人带偏。5xx 网页（网关报错）和 402/429 仍按原分类。
  if (res.status >= 400 && res.status < 500 && res.status !== 402 && res.status !== 429 && looksLikeHtml(contentType, raw)) {
    return new AiError('not-ai-endpoint', msg, res.status, diag);
  }
  if (res.status === 401 || res.status === 403) return new AiError('auth', msg, res.status, diag);
  if (res.status === 402) return new AiError('insufficient-balance', msg, 402, diag);
  if (res.status === 429) return new AiError('rate-limited', msg, 429, diag);
  return new AiError('http', msg, res.status, diag);
}

/**
 * 解读一个非流式 JSON 结果。
 *  - 不认识的格式（没有 choices[0].message）→ null，由调用方报 bad-response；
 *  - 有正文 → 结果；
 *  - 正文为空/null → empty-response。唯一例外：没有思考内容、单纯被 length 截断的空串，
 *    原样返回——图鉴抽取靠 finishReason==='length' 二分重试。
 */
function interpretPlain(body: unknown, diag: () => string): ChatResult | null {
  const choice = (body as { choices?: unknown[] } | null)?.choices?.[0] as
    | { message?: { content?: unknown; reasoning_content?: unknown }; finish_reason?: unknown }
    | undefined;
  const message = choice?.message;
  if (!message || typeof message !== 'object') return null;
  const content = message.content;
  const finishReason = typeof choice?.finish_reason === 'string' ? choice.finish_reason : null;
  if (typeof content === 'string' && content.trim()) return { content, finishReason };
  if (typeof content !== 'string' && content != null) return null;
  const reasoned = typeof message.reasoning_content === 'string' && message.reasoning_content.length > 0;
  if (content === '' && finishReason === 'length' && !reasoned) return { content: '', finishReason };
  const err = new AiError('empty-response', 'AI 没有给出正文', undefined, diag());
  err.finishReason = finishReason;
  err.reasoned = reasoned;
  throw err;
}

export async function chatComplete(opts: ChatOptions): Promise<ChatResult> {
  const { config, messages, signal, timeoutMs = 60_000 } = opts;
  const doFetch = opts.fetchImpl ?? fetch;
  if (!config.apiKey) throw new AiError('no-key', 'AI 未配置 API key');

  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);
  const onExternalAbort = () => controller.abort();
  if (signal) {
    if (signal.aborted) controller.abort();
    else signal.addEventListener('abort', onExternalAbort);
  }

  try {
    const res = await doFetch(`${config.baseUrl}/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${config.apiKey}`,
      },
      body: JSON.stringify({
        model: config.model,
        messages,
        stream: false,
        ...requestParams(opts),
      }),
      signal: controller.signal,
    });

    if (!res.ok) throw await httpError(res, config);

    const contentType = headerOf(res, 'content-type');
    const raw = await readBody(res);
    const diag = () => buildDiagnostic(config, { status: res.status, contentType, head: raw });
    if (looksLikeHtml(contentType, raw)) {
      throw new AiError('not-ai-endpoint', 'AI 地址返回的是网页', res.status, diag());
    }
    let body: unknown;
    try {
      body = JSON.parse(raw);
    } catch {
      throw new AiError('bad-response', 'AI 返回无法解析', res.status, diag());
    }
    const result = interpretPlain(body, diag);
    if (!result) throw new AiError('bad-response', 'AI 返回缺少内容', res.status, diag());
    return result;
  } catch (e) {
    if (e instanceof AiError) throw e;
    const name = (e as { name?: string })?.name;
    if (name === 'AbortError' || controller.signal.aborted) {
      throw timedOut
        ? new AiError('timeout', 'AI 请求超时')
        : new AiError('cancelled', 'AI 请求已取消');
    }
    const raw = e instanceof Error ? e.message : String(e);
    throw new AiError('network', redact(`网络错误: ${raw}`, config.apiKey));
  } finally {
    clearTimeout(timer);
    if (signal) signal.removeEventListener('abort', onExternalAbort);
  }
}

// ───────────────────────────── 流式（SSE） ─────────────────────────────

export interface SseEvent {
  /** 本条带来的正文增量（可能为空串）。 */
  delta: string;
  finishReason: string | null;
  /** 收到 `data: [DONE]`。 */
  done: boolean;
  /** 本条带的是思考内容（reasoning_content），不是正文。 */
  reasoning?: true;
}

/**
 * 解析 SSE 的一行。只认 `data:` 行；空行、注释行（`: keep-alive`）、`event:` 等返回 null。
 * 坏 JSON 也返回 null（跳过这一条，不让一个坏包毁掉整段回答）。纯函数。
 */
export function parseSseLine(line: string): SseEvent | null {
  const trimmed = line.trim();
  if (!trimmed.startsWith('data:')) return null;
  const payload = trimmed.slice(5).trim();
  if (!payload) return null;
  if (payload === '[DONE]') return { delta: '', finishReason: null, done: true };
  try {
    const obj = JSON.parse(payload) as {
      choices?: { delta?: { content?: unknown; reasoning_content?: unknown }; finish_reason?: unknown }[];
    };
    const choice = obj.choices?.[0];
    const content = choice?.delta?.content;
    const reasoning = choice?.delta?.reasoning_content;
    const finish = choice?.finish_reason;
    const ev: SseEvent = {
      delta: typeof content === 'string' ? content : '',
      finishReason: typeof finish === 'string' ? finish : null,
      done: false,
    };
    if (typeof reasoning === 'string' && reasoning.length > 0) ev.reasoning = true;
    return ev;
  } catch {
    return null;
  }
}

/** 运行时给的块可能是 Uint8Array / Buffer / ArrayBuffer / 普通数组 / 字符串，统一成 Uint8Array。 */
function toBytes(v: unknown): Uint8Array | null {
  if (v == null) return null;
  if (ArrayBuffer.isView(v)) return new Uint8Array(v.buffer, v.byteOffset, v.byteLength);
  if (Object.prototype.toString.call(v) === '[object ArrayBuffer]') return new Uint8Array(v as ArrayBuffer);
  if (typeof v === 'string') return toBytes(Buffer.from(v, 'utf8'));
  if (Array.isArray(v)) return Uint8Array.from(v as number[]);
  return null;
}

function concatBytes(a: Uint8Array, b: Uint8Array): Uint8Array {
  if (a.length === 0) return b;
  const out = new Uint8Array(a.length + b.length);
  out.set(a, 0);
  out.set(b, a.length);
  return out;
}

/**
 * 把 bytes[start, end) 按 UTF-8 解码。
 * 不能写成 `buf.subarray(start, end).toString('utf8')`：iOS 上的 Hermes 不支持 Symbol.species，
 * Buffer 的 subarray 返回的是普通 Uint8Array，toString 会变成「100,97,116,97,…」这样的数字串
 *（2026-12-26 真机「返回的内容无法识别」就是这么来的）。Buffer.from(arrayBuffer, offset, len)
 * 由 buffer 包自己设好原型，Hermes/V8 下都是真正的 Buffer。
 */
function decodeUtf8(bytes: Uint8Array, start = 0, end = bytes.length): string {
  if (end <= start) return '';
  return Buffer.from(bytes.buffer as ArrayBuffer, bytes.byteOffset + start, end - start).toString('utf8');
}

export interface ChatStreamOptions extends ChatOptions {
  /** 每来一段正文增量就回调一次（只含新增部分）。 */
  onDelta: (delta: string) => void;
  /** 思考型模型开始思考（收到 reasoning_content、还没有正文）时回调一次，界面可显示「正在思考」。 */
  onReasoning?: () => void;
  /** 空闲超时：这么久没有任何新数据就判超时（每收到数据重置）。默认 60s。 */
  idleTimeoutMs?: number;
  /**
   * 流式没拿到可用的正文时，用它改发一次普通（非流式）请求。默认全局 fetch——在 App 里就是
   * React Native 自带的 fetch，不经过 expo/fetch，绕开流式读取本身的问题。
   */
  fallbackFetchImpl?: typeof fetch;
  /** 改发普通请求那次的总超时。默认 max(idleTimeoutMs, 90s)；开了思考的长文要给到几分钟。 */
  fallbackTimeoutMs?: number;
  /** 就要改发普通请求了（界面可以换成「写完会整段出现」的提示）。只在真的改发时调一次。 */
  onFallback?: () => void;
  /**
   * 流是通的（收到了 SSE 数据，或服务端回了合法的普通 JSON）、却没拿到正文时，要不要再发一次。
   * 默认 true（伴读不开思考，重发便宜）。开了思考的调用方给 false：思考的钱已经花了，重发要再花一遍——
   * 模型没写出正文就返回空正文（交给调用方报「没写出东西」），收到过数据之后才断线就照实报网络错误。
   * 「一点数据都没收到 / 读不出」这种真正收不了流的情况，两种取值都会改发一次普通请求。
   */
  resendWhenEmpty?: boolean;
}

/**
 * 流式 chat completions。边收边回调 onDelta，最终返回完整内容。
 *
 * 兼容几种服务端 / 运行时情况：
 *  1. 正常 SSE + 可读的 `res.body`（expo/fetch、浏览器、Node）→ 逐块解析；
 *  2. 运行时拿不到 `res.body`（React Native 自带 fetch）→ 退回 `res.text()` 一次拿全文再解析；
 *  3. 服务端无视 `stream:true` 直接回普通 JSON → 按非流式结果处理；
 *  4. 返回的是网页 → not-ai-endpoint（地址填错，重试没用，不重发）；
 *  5. 其余「一个字正文都没拿到」的情况（空 body、读不出、乱码、只有思考没有正文、流式读取中途报错）
 *     → 自动改发一次普通请求，用户无感；那次也没正文才报错。
 *
 * 取消判断只看我们自己的 controller（expo/fetch 取消时抛的不是 AbortError）。
 * 已经收到部分正文后连接断开 → 仍抛 network，由调用方决定是否保留已显示的部分。
 */
export async function chatStream(opts: ChatStreamOptions): Promise<ChatResult> {
  const { config, messages, signal, onDelta, onReasoning, idleTimeoutMs = 60_000, resendWhenEmpty = true } = opts;
  const doFetch = opts.fetchImpl ?? fetch;
  if (!config.apiKey) throw new AiError('no-key', 'AI 未配置 API key');

  const controller = new AbortController();
  let timedOut = false;
  let timer: ReturnType<typeof setTimeout> | null = null;
  const armIdleTimer = () => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, idleTimeoutMs);
  };
  const onExternalAbort = () => controller.abort();
  if (signal) {
    if (signal.aborted) controller.abort();
    else signal.addEventListener('abort', onExternalAbort);
  }

  let content = '';
  let finishReason: string | null = null;
  let sawSseData = false;
  let reasoningSeen = false;
  /** 喂入一行 SSE；返回 true 表示收到了 [DONE]。 */
  const feedLine = (line: string): boolean => {
    const ev = parseSseLine(line);
    if (!ev) return false;
    sawSseData = true;
    if (ev.done) return true;
    if (ev.finishReason) finishReason = ev.finishReason;
    if (ev.reasoning && !reasoningSeen && !content) {
      reasoningSeen = true;
      onReasoning?.();
    }
    if (ev.delta) {
      content += ev.delta;
      onDelta(ev.delta);
    }
    return false;
  };
  /** 服务端回了合法的普通 JSON，只是正文为空。 */
  let plainEmpty = false;
  let plainFinish: string | null = null;
  /** 整段文本不是 SSE、却是带正文的非流式 JSON → 当非流式结果用。 */
  const adoptPlainJson = (raw: string): boolean => {
    let body: unknown;
    try {
      body = JSON.parse(raw);
    } catch {
      return false;
    }
    let result: ChatResult | null;
    try {
      result = interpretPlain(body, () => '');
    } catch {
      plainEmpty = true;
      return false; // 正文为空：交给下面的「改发普通请求」
    }
    if (result && !result.content) {
      plainEmpty = true;
      plainFinish = result.finishReason;
    }
    if (!result || !result.content) return false;
    content = result.content;
    finishReason = result.finishReason;
    onDelta(result.content);
    return true;
  };

  /** 流式没拿到正文时，留给「改发普通请求」和报错用的诊断。 */
  let streamDiag = '';
  let status: number | undefined;
  let contentType: string | null = null;
  let rawHead = '';
  let rawAll = '';
  let byteCount = 0;
  const diagNow = (note: string) =>
    buildDiagnostic(config, { status, contentType, head: rawHead, bytes: byteCount, note });

  try {
    if (controller.signal.aborted) throw new AiError('cancelled', 'AI 请求已取消');
    armIdleTimer();
    const res = await doFetch(`${config.baseUrl}/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'text/event-stream',
        Authorization: `Bearer ${config.apiKey}`,
      },
      body: JSON.stringify({
        model: config.model,
        messages,
        stream: true,
        ...requestParams(opts),
      }),
      signal: controller.signal,
    });
    if (!res.ok) throw await httpError(res, config);
    status = res.status;
    contentType = headerOf(res, 'content-type');

    const reader = (res.body as ReadableStream<Uint8Array> | null | undefined)?.getReader?.();
    if (!reader) {
      // 情况 2：拿不到可读流，一次性取全文。
      const raw = await res.text();
      rawHead = raw.slice(0, 2000);
      rawAll = raw;
      byteCount = raw.length;
      for (const line of raw.split('\n')) {
        if (feedLine(line)) break;
      }
    } else {
      // 情况 1：按字节累积、按换行切行。0x0A 不会出现在 UTF-8 多字节序列内部，
      // 所以「只解码完整的行」不会把一个汉字劈成两半。
      let pending: Uint8Array = new Uint8Array(0);
      let finished = false;
      // 不指望运行时在取消时主动让 read() 报错（各家 fetch 行为不一）：自己拿 abort 去竞争，
      // 保证「停止」和空闲超时一定能立刻把这个循环打断。
      const abortedPromise = new Promise<never>((_, reject) => {
        controller.signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
      });
      abortedPromise.catch(() => undefined);
      while (!finished) {
        if (controller.signal.aborted) {
          void reader.cancel().catch(() => undefined);
          throw new Error('aborted');
        }
        const { done, value } = await Promise.race([reader.read(), abortedPromise]);
        if (done) break;
        const chunk = toBytes(value);
        if (!chunk || chunk.length === 0) continue;
        armIdleTimer();
        byteCount += chunk.length;
        if (rawHead.length < 2000) rawHead += decodeUtf8(chunk, 0, Math.min(chunk.length, 2000));
        pending = concatBytes(pending, chunk);
        let start = 0;
        let nl = pending.indexOf(0x0a, start);
        while (nl !== -1) {
          const line = decodeUtf8(pending, start, nl);
          start = nl + 1;
          if (!sawSseData && rawAll.length < 200_000) rawAll += line + '\n';
          if (feedLine(line)) {
            finished = true;
            break;
          }
          nl = pending.indexOf(0x0a, start);
        }
        pending = start > 0 ? pending.slice(start) : pending;
      }
      if (finished) {
        // 收到 [DONE] 就够了，不等服务端慢慢关连接。
        void reader.cancel().catch(() => undefined);
      } else if (pending.length > 0) {
        const tail = decodeUtf8(pending);
        if (!sawSseData) rawAll += tail;
        feedLine(tail);
      }
    }

    if (content) return { content, finishReason };
    // 一个字正文都没有。网页 = 地址填错，重发也一样，直接说清楚。
    if (looksLikeHtml(contentType, rawHead)) {
      throw new AiError('not-ai-endpoint', 'AI 地址返回的是网页', status, diagNow('流式'));
    }
    // 情况 3：服务端回的是普通 JSON。
    if (!sawSseData && adoptPlainJson(rawAll)) return { content, finishReason };
    // 流是通的、模型就是没写出正文：调用方不要重发（开了思考），原样交回空正文。
    if (!resendWhenEmpty && (sawSseData || plainEmpty)) return { content: '', finishReason: sawSseData ? finishReason : plainFinish };
    streamDiag = diagNow(
      sawSseData ? (reasoningSeen ? '流式只有思考没有正文' : '流式没有正文') : '流式读不出数据',
    );
  } catch (e) {
    if (e instanceof AiError) throw e;
    if (controller.signal.aborted) {
      throw timedOut ? new AiError('timeout', 'AI 请求超时') : new AiError('cancelled', 'AI 请求已取消');
    }
    const raw = e instanceof Error ? e.message : String(e);
    if (content) throw new AiError('network', redact(`网络错误: ${raw}`, config.apiKey));
    // 流本来是通的（已经收到过 SSE 数据，比如思考到一半）才断：是连接掉了，不是收不了流。
    // 不重发的调用方（开了思考）这里照实报网络错误，不替读者把思考的钱再花一遍。
    if (!resendWhenEmpty && sawSseData) throw new AiError('network', redact(`网络错误: ${raw}`, config.apiKey));
    // 还没显示任何正文就断了：可能是流式读取本身的问题，下面改发一次普通请求。
    streamDiag = diagNow(redact(`流式读取出错: ${raw}`, config.apiKey));
  } finally {
    if (timer) clearTimeout(timer);
    timer = null;
    if (signal) signal.removeEventListener('abort', onExternalAbort);
  }

  // 情况 5：改发一次普通请求（用户只会觉得「这次没有逐字出来」）。
  // 参数（含 extraBody 里的思考开关）和流式那次完全一样，只换 fetch 和超时。
  let result: ChatResult;
  opts.onFallback?.();
  try {
    result = await chatComplete({
      config,
      messages,
      signal,
      maxTokens: opts.maxTokens,
      temperature: opts.temperature,
      responseFormat: opts.responseFormat,
      extraBody: opts.extraBody,
      timeoutMs: opts.fallbackTimeoutMs ?? Math.max(idleTimeoutMs, 90_000),
      fetchImpl: opts.fallbackFetchImpl ?? fetch,
    });
  } catch (e) {
    if (e instanceof AiError && (e.kind === 'bad-response' || e.kind === 'empty-response' || e.kind === 'not-ai-endpoint')) {
      const wrapped = new AiError(e.kind, e.message, e.status, `${streamDiag}；改用普通请求：${e.detail ?? e.message}`);
      wrapped.finishReason = e.finishReason;
      wrapped.reasoned = e.reasoned;
      throw wrapped;
    }
    throw e;
  }
  if (!result.content) {
    throw new AiError('empty-response', 'AI 没有给出正文', undefined, `${streamDiag}；改用普通请求：正文为空（${result.finishReason ?? '无结束原因'}）`);
  }
  onDelta(result.content);
  return { ...result, viaFallback: true };
}
