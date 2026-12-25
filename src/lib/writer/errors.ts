/**
 * AI 写作功能区：出错的分类和给用户看的话。
 *
 * 所有「连不上 / 出错了」的文案只在这里生成，界面各处引用同一份，
 * 不在调用点各写一句（否则同一个问题会出现几种说法）。
 */

export type WriterErrorKind =
  /** 还没填后端地址 */
  | 'not-configured'
  /** 请求根本没发出去或没有回音：没网、地址不对、电脑关机、隧道地址失效 */
  | 'unreachable'
  /** 等了很久没回音 */
  | 'timeout'
  /** 隧道/网关通了，但后面的写作服务没开（502/503/504/52x） */
  | 'service-down'
  /** 回来的不是写作服务的内容（地址填错、隧道拦截页） */
  | 'not-writer'
  /** 服务明确报错（带原因） */
  | 'server'
  /** 请求的东西不存在（存档被删、待审记录已处理） */
  | 'not-found'
  /** 同一件事已经在跑（409） */
  | 'busy'
  /** 回来的内容解析不了 */
  | 'bad-response'
  /** 主动取消，不算出错 */
  | 'aborted';

export class WriterError extends Error {
  readonly kind: WriterErrorKind;
  readonly status?: number;
  /** 服务端给的原因（已去掉 "Error: " 前缀），只有 kind=server 等才有。 */
  readonly detail?: string;

  constructor(kind: WriterErrorKind, opts: { status?: number; detail?: string } = {}) {
    super(opts.detail ?? kind);
    this.name = 'WriterError';
    this.kind = kind;
    this.status = opts.status;
    this.detail = opts.detail;
  }
}

export function isWriterError(e: unknown): e is WriterError {
  return e instanceof WriterError;
}

export function toWriterError(e: unknown): WriterError {
  if (isWriterError(e)) return e;
  // 不是我们自己分类过的错（多半是程序里的异常）：原文对用户没有意义，不带出去
  return new WriterError('server');
}

const HAS_CJK = /[\u3400-\u9fff]/;

/**
 * 后台给的失败原因 → 给用户看的一句话。
 * 中文原因直接用；英文原因（比如上游模型接口的报错）放在一句人话后面当补充，不当标题。
 */
export function reasonText(raw: unknown, fallback: string): string {
  const msg = cleanServerMessage(raw);
  if (!msg) return fallback;
  if (HAS_CJK.test(msg)) return msg;
  const short = msg.length > 90 ? `${msg.slice(0, 90)}…` : msg;
  return `${fallback.replace(/[。.]$/, '')}（后台原话：${short}）`;
}

/** 这类错误说明「这条地址现在走不通」，可以换一条地址再试。 */
export function isConnectivityError(e: unknown): boolean {
  return (
    isWriterError(e) &&
    (e.kind === 'unreachable' || e.kind === 'timeout' || e.kind === 'service-down' || e.kind === 'not-writer')
  );
}

/** 去掉服务端异常串里的「Error: 」前缀、压掉多余空白，并限制长度。 */
export function cleanServerMessage(raw: unknown): string {
  const s = String(raw ?? '')
    .replace(/^(?:\w*Error:\s*)+/i, '')
    .replace(/\s+/g, ' ')
    .trim();
  return s.length > 200 ? `${s.slice(0, 200)}…` : s;
}

export interface ErrorCopy {
  /** 一句话说清发生了什么 */
  title: string;
  /** 能做什么 */
  hint: string;
  /** 是不是该引导去「连接设置」 */
  suggestSettings: boolean;
}

export function describeError(e: unknown): ErrorCopy {
  const err = toWriterError(e);
  switch (err.kind) {
    case 'not-configured':
      return {
        title: '还没连接到写作电脑',
        hint: '填上家里电脑的地址，就能在手机上接着写。',
        suggestSettings: true,
      };
    case 'unreachable':
      return {
        title: '连不上写作电脑',
        hint: '看看电脑有没有开着、写作服务在不在跑；在外面的话，隧道地址可能换了。',
        suggestSettings: true,
      };
    case 'timeout':
      return {
        title: '电脑半天没回应',
        hint: '网络可能不太好，稍后再试一次。',
        suggestSettings: false,
      };
    case 'service-down':
      return {
        title: '隧道通了，写作服务没开',
        hint: '电脑上的 ai-writer 没在运行，启动之后再试。',
        suggestSettings: false,
      };
    case 'not-writer':
      return {
        title: '这个地址不是写作服务',
        hint: '地址可能填错了，或者隧道地址已经失效。',
        suggestSettings: true,
      };
    case 'not-found':
      return {
        title: '这条记录已经不在了',
        hint: '可能在电脑上处理过了，刷新看看最新状态。',
        suggestSettings: false,
      };
    case 'busy':
      return {
        title: '后台正在处理',
        hint: '同一件事已经在跑，等它做完就好。',
        suggestSettings: false,
      };
    case 'bad-response':
      return {
        title: '收到的内容看不懂',
        hint: '写作服务可能刚更新过，稍后再试；一直这样就到电脑上看看。',
        suggestSettings: false,
      };
    case 'aborted':
      return { title: '已取消', hint: '', suggestSettings: false };
    case 'server':
    default:
      return {
        title: '写作服务报了个错',
        hint: reasonText(err.detail, '稍后再试一次。'),
        suggestSettings: false,
      };
  }
}
