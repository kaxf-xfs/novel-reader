/**
 * 数据同步：把快照 POST 到电脑上的写作服务（`/api/reader-sync`）。
 *
 * 地址不另配：用「创作」那边的地址表（家里局域网 + 隧道，隧道地址由那边自动维护并落盘），
 * 探路也用同一个 WriterClient——并行探所有地址，谁先通用谁，结果缓存几分钟。
 * 每次上传前把地址表从磁盘重读一遍，隧道地址换了这边自然跟上。
 *
 * POST 不自动重发；这一条路走不通就把探路结果作废，错误交给上层（上层按退避再来）。
 */

import { WriterClient } from '../writer/client';
import { isPrivateUrl, type WriterConfig } from '../writer/config';
import { WriterError, describeError, isConnectivityError, isWriterError } from '../writer/errors';
import { TransportFailure, type Transport } from '../writer/transport';

export const READER_SYNC_PATH = '/api/reader-sync';
/** 两端共用的固定口令（纯自用，只是防别的程序误打到这个接口）。 */
export const READER_SYNC_TOKEN = 'novel-reader-sync-2026';

/**
 * 快照可能有几 MB，隧道上传慢：等响应头和总时长都给足 120 秒。
 * （服务器要收完整个请求体才回响应头，所以不能只给 30 秒。）
 */
const UPLOAD_TIMEOUT_MS = 120_000;
/** 和电脑端 /api/reader-sync 的上限一致；超了在手机上就拦下，别白传一大包再吃 413。 */
export const MAX_SNAPSHOT_BYTES = 25 * 1024 * 1024;

export interface SyncPayload {
  device: string;
  appVersion?: string;
  at: number;
  snapshot: object;
}

export interface UploadResult {
  /** 走的哪条路：家里局域网，还是外面的隧道。 */
  via: 'lan' | 'tunnel';
  /** 请求体大小（UTF-8 字节）。 */
  bytes: number;
  /** 电脑收到的时间（电脑的钟）。 */
  receivedAt: number | null;
}

/** 电脑收到了请求，但没收下（口令不对、太大、接口还没有……）。 */
export class SyncRejected extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.name = 'SyncRejected';
    this.status = status;
  }
}

export interface UploaderDeps {
  transport: Transport;
  /** 读「创作」那边的地址表（每次上传前调一次）。 */
  loadConfig: () => Promise<WriterConfig>;
  now?: () => number;
}

export type SyncUploader = (payload: SyncPayload) => Promise<UploadResult>;

const utf8Encoder = new TextEncoder();

export function utf8Bytes(text: string): number {
  // Hermes 的 TextEncoder 是原生的（RN 0.74 起）；手工逐字数是几百毫秒，会卡翻页。
  return utf8Encoder.encode(text).byteLength;
}

interface SyncReply {
  ok?: unknown;
  receivedAt?: unknown;
  error?: unknown;
}

function parseReply(text: string): SyncReply | null {
  try {
    const parsed = JSON.parse(text) as unknown;
    return parsed && typeof parsed === 'object' ? (parsed as SyncReply) : null;
  } catch {
    return null;
  }
}

export function createSyncUploader(deps: UploaderDeps): SyncUploader {
  let config: WriterConfig = { servers: [], lastGoodId: null };
  let configKey = '';
  const client = new WriterClient({
    transport: deps.transport,
    getConfig: () => config,
    checkInternet: WriterClient.internetChecker(deps.transport),
    now: deps.now,
  });

  return async (payload) => {
    const loaded = await deps.loadConfig();
    const key = JSON.stringify(loaded.servers.map((s) => s.url));
    if (key !== configKey) client.invalidate();
    config = loaded;
    configKey = key;

    const body = JSON.stringify(payload);
    const bytes = utf8Bytes(body);
    if (bytes > MAX_SNAPSHOT_BYTES) throw new SyncRejected(413, '快照超过 25MB');
    const server = await client.resolve();
    let res;
    try {
      res = await deps.transport({
        method: 'POST',
        url: server.url + READER_SYNC_PATH,
        headers: {
          'content-type': 'application/json',
          accept: 'application/json',
          'x-reader-sync-token': READER_SYNC_TOKEN,
        },
        body,
        connectTimeoutMs: UPLOAD_TIMEOUT_MS,
        totalTimeoutMs: UPLOAD_TIMEOUT_MS,
      });
    } catch (e) {
      client.invalidate();
      const kind = e instanceof TransportFailure && (e.kind === 'timeout' || e.kind === 'stalled') ? 'timeout' : 'unreachable';
      throw new WriterError(kind);
    }

    const json = parseReply(res.text);
    if (res.status >= 200 && res.status < 300 && json?.ok === true) {
      return {
        via: isPrivateUrl(server.url) ? 'lan' : 'tunnel',
        bytes,
        receivedAt: typeof json.receivedAt === 'number' ? json.receivedAt : null,
      };
    }
    // 隧道 / 服务挂了：这条路先别用了
    if (res.status === 0 || res.status === 502 || res.status === 503 || res.status === 504 || (res.status >= 520 && res.status <= 530)) {
      client.invalidate();
      throw new WriterError('service-down', { status: res.status });
    }
    throw new SyncRejected(res.status, typeof json?.error === 'string' ? json.error.slice(0, 120) : '');
  };
}

/** 没同步上的原因，一句人话（给设置页看）。 */
export function describeSyncError(e: unknown): string {
  if (e instanceof SyncRejected) {
    if (e.status === 404) return '电脑上的写作服务还没有接收同步的接口，要先更新电脑那边';
    if (e.status === 401 || e.status === 403) return '电脑没认这边的口令';
    if (e.status === 413) return '数据太大，电脑没收下';
    const said = /[㐀-鿿]/.test(e.message) ? `：${e.message}` : '';
    return `电脑没收下这份数据${said}`;
  }
  if (isWriterError(e)) {
    if (e.kind === 'not-configured') return '还没有写作电脑的地址';
    if (isConnectivityError(e)) return describeError(e).title;
    return describeError(e).title;
  }
  return '手机这边整理数据时出了错';
}
