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
  | 'network';

export class AiError extends Error {
  kind: AiErrorKind;
  status?: number;
  constructor(kind: AiErrorKind, message: string, status?: number) {
    super(message);
    this.name = 'AiError';
    this.kind = kind;
    this.status = status;
  }
}

export interface ChatResult {
  content: string;
  finishReason: string | null;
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
}

function redact(text: string, key: string): string {
  return key ? text.split(key).join('***') : text;
}

/** 非 2xx 响应 → 分类后的 AiError（message 已脱敏，仅供日志；给用户看的文案见 errorText.ts）。 */
async function httpError(res: Response, apiKey: string): Promise<AiError> {
  let detail = '';
  try {
    const body = (await res.json()) as { error?: { message?: string } };
    detail = body?.error?.message ?? '';
  } catch {
    detail = '';
  }
  const msg = redact(`AI 请求失败 (${res.status})${detail ? ': ' + detail : ''}`, apiKey);
  if (res.status === 401 || res.status === 403) return new AiError('auth', msg, res.status);
  if (res.status === 402) return new AiError('insufficient-balance', msg, 402);
  if (res.status === 429) return new AiError('rate-limited', msg, 429);
  return new AiError('http', msg, res.status);
}

export async function chatComplete(opts: ChatOptions): Promise<ChatResult> {
  const { config, messages, signal, maxTokens, temperature, timeoutMs = 60_000, responseFormat } = opts;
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
        ...(maxTokens != null ? { max_tokens: maxTokens } : {}),
        ...(temperature != null ? { temperature } : {}),
        ...(responseFormat != null ? { response_format: { type: responseFormat } } : {}),
      }),
      signal: controller.signal,
    });

    if (!res.ok) throw await httpError(res, config.apiKey);

    let body: { choices?: { message?: { content?: string }; finish_reason?: string }[] };
    try {
      body = (await res.json()) as typeof body;
    } catch {
      throw new AiError('bad-response', 'AI 返回无法解析');
    }
    const choice = body.choices?.[0];
    const content = choice?.message?.content;
    if (typeof content !== 'string') throw new AiError('bad-response', 'AI 返回缺少内容');
    return { content, finishReason: choice?.finish_reason ?? null };
  } catch (e) {
    if (e instanceof AiError) throw e;
    const name = (e as { name?: string })?.name;
    if (name === 'AbortError') {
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
      choices?: { delta?: { content?: unknown }; finish_reason?: unknown }[];
    };
    const choice = obj.choices?.[0];
    const content = choice?.delta?.content;
    const finish = choice?.finish_reason;
    return {
      delta: typeof content === 'string' ? content : '',
      finishReason: typeof finish === 'string' ? finish : null,
      done: false,
    };
  } catch {
    return null;
  }
}

export interface ChatStreamOptions extends ChatOptions {
  /** 每来一段正文增量就回调一次（只含新增部分）。 */
  onDelta: (delta: string) => void;
  /** 空闲超时：这么久没有任何新数据就判超时（每收到数据重置）。默认 60s。 */
  idleTimeoutMs?: number;
}

/**
 * 流式 chat completions。边收边回调 onDelta，最终返回完整内容。
 *
 * 兼容三种服务端 / 运行时情况，都只发一次请求：
 *  1. 正常 SSE + 可读的 `res.body`（expo/fetch、浏览器、Node）→ 逐块解析；
 *  2. 运行时拿不到 `res.body`（React Native 自带 fetch）→ 退回 `res.text()` 一次拿全文再解析；
 *  3. 服务端无视 `stream:true` 直接回普通 JSON → 按非流式结果处理。
 *
 * 取消判断只看我们自己的 controller（expo/fetch 取消时抛的不是 AbortError）。
 * 已经收到部分正文后连接断开 → 仍抛 network，由调用方决定是否保留已显示的部分。
 */
export async function chatStream(opts: ChatStreamOptions): Promise<ChatResult> {
  const { config, messages, signal, maxTokens, temperature, onDelta, idleTimeoutMs = 60_000 } = opts;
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
  /** 喂入一行 SSE；返回 true 表示收到了 [DONE]。 */
  const feedLine = (line: string): boolean => {
    const ev = parseSseLine(line);
    if (!ev) return false;
    sawSseData = true;
    if (ev.done) return true;
    if (ev.finishReason) finishReason = ev.finishReason;
    if (ev.delta) {
      content += ev.delta;
      onDelta(ev.delta);
    }
    return false;
  };
  /** 整段文本不是 SSE、却是合法的非流式 JSON → 当非流式结果用。 */
  const adoptPlainJson = (raw: string): boolean => {
    try {
      const body = JSON.parse(raw) as {
        choices?: { message?: { content?: unknown }; finish_reason?: unknown }[];
      };
      const choice = body.choices?.[0];
      const text = choice?.message?.content;
      if (typeof text !== 'string') return false;
      content = text;
      finishReason = typeof choice?.finish_reason === 'string' ? choice.finish_reason : null;
      if (text) onDelta(text);
      return true;
    } catch {
      return false;
    }
  };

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
        ...(maxTokens != null ? { max_tokens: maxTokens } : {}),
        ...(temperature != null ? { temperature } : {}),
      }),
      signal: controller.signal,
    });
    if (!res.ok) throw await httpError(res, config.apiKey);

    const reader = (res.body as ReadableStream<Uint8Array> | null | undefined)?.getReader?.();
    if (!reader) {
      // 情况 2：拿不到可读流，一次性取全文。
      const raw = await res.text();
      for (const line of raw.split('\n')) {
        if (feedLine(line)) break;
      }
      if (!sawSseData && !adoptPlainJson(raw)) throw new AiError('bad-response', 'AI 返回无法解析');
      return { content, finishReason };
    }

    // 情况 1：按字节累积、按换行切行。0x0A 不会出现在 UTF-8 多字节序列内部，
    // 所以「只解码完整的行」不会把一个汉字劈成两半。
    let pending: Buffer = Buffer.alloc(0);
    let rawAll = '';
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
      if (!value || value.length === 0) continue;
      armIdleTimer();
      pending = Buffer.concat([pending, Buffer.from(value)]);
      let nl = pending.indexOf(0x0a);
      while (nl !== -1) {
        const line = pending.subarray(0, nl).toString('utf8');
        pending = pending.subarray(nl + 1);
        if (!sawSseData && rawAll.length < 200_000) rawAll += line + '\n';
        if (feedLine(line)) {
          finished = true;
          break;
        }
        nl = pending.indexOf(0x0a);
      }
    }
    if (finished) {
      // 收到 [DONE] 就够了，不等服务端慢慢关连接。
      void reader.cancel().catch(() => undefined);
    } else if (pending.length > 0) {
      const tail = pending.toString('utf8');
      if (!sawSseData) rawAll += tail;
      feedLine(tail);
    }
    // 情况 3：服务端回的是普通 JSON。
    if (!sawSseData && !adoptPlainJson(rawAll)) throw new AiError('bad-response', 'AI 返回无法解析');
    return { content, finishReason };
  } catch (e) {
    if (e instanceof AiError) throw e;
    if (controller.signal.aborted) {
      throw timedOut ? new AiError('timeout', 'AI 请求超时') : new AiError('cancelled', 'AI 请求已取消');
    }
    const raw = e instanceof Error ? e.message : String(e);
    throw new AiError('network', redact(`网络错误: ${raw}`, config.apiKey));
  } finally {
    if (timer) clearTimeout(timer);
    if (signal) signal.removeEventListener('abort', onExternalAbort);
  }
}
