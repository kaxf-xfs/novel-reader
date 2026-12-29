/**
 * 入戏测试的夹具：一本小书（每章若干段）+ 记录读取范围的文件网关 + 假的模型服务。
 * 示例文字是为测试现写的，不是任何一本真实小说的内容。
 */
import { Buffer } from 'buffer';

import type { AiConfig } from '../../ai/config';
import { DEFAULT_AI_CONFIG } from '../../ai/config';
import type { FileGateway } from '../../import/importBook';
import type { BookRecord, ChapterRecord } from '../../import/repository';

export interface SeedChapter {
  title: string;
  blocks: string[];
}

export interface SeededBook {
  book: BookRecord;
  chapters: ChapterRecord[];
  fs: FileGateway;
  /** 每次 readRange 读了哪一章（按 byteStart 反查）。 */
  readChapters: number[];
}

export function seedBook(seed: SeedChapter[], bookId = 'book-1', title = '测试小说'): SeededBook {
  let text = '';
  let cursor = 0;
  const chapters: ChapterRecord[] = seed.map((ch, index) => {
    const segment = `${[ch.title, ...ch.blocks].join('\n')}\n`;
    const bytes = Buffer.byteLength(segment, 'utf8');
    const rec: ChapterRecord = { bookId, index, title: ch.title, level: 1, byteStart: cursor, byteEnd: cursor + bytes };
    text += segment;
    cursor += bytes;
    return rec;
  });
  const all = Buffer.from(text, 'utf8');
  const readChapters: number[] = [];
  const fs: FileGateway = {
    async readBytes() {
      return new Uint8Array(all);
    },
    async writeNormalized() {
      return 'mem://book';
    },
    async readRange(_uri, start, end) {
      const hit = chapters.find((c) => c.byteStart === start);
      if (hit) readChapters.push(hit.index);
      return new Uint8Array(all.subarray(start, end));
    },
  };
  const book: BookRecord = {
    id: bookId, title, originalName: `${title}.txt`, encoding: 'utf-8', sizeBytes: all.length,
    importedAt: 0, coverColor: '#888888', strategy: 'regex', normalizedPath: 'mem://book',
  };
  return { book, chapters, fs, readChapters };
}

export const TEST_CONFIG: AiConfig = { ...DEFAULT_AI_CONFIG, apiKey: 'sk-test', enabled: true, consentAt: 1 };

export interface FakeRequest {
  url: string;
  body: {
    model: string;
    stream: boolean;
    messages: { role: string; content: string }[];
    [k: string]: unknown;
  };
}

export type FakeReply = string | { status: number } | { sse: string } | Error;

/** 番外每段正文前「替对方算账」那一步（weighMessages）的默认假回答。 */
export const WEIGH_REPLY = '（替对方算的账：对方此刻的盘算和这一下的应法。）';

/**
 * 假的 chat/completions。reply(req) 决定回什么：字符串 = 正常回答；{status} = HTTP 错误；
 * {sse} = 原样当响应体；Error = 网络层直接抛。响应没有可读流，所以流式请求走「一次读全文」那条路。
 * 「替对方算账」的请求默认直接回 WEIGH_REPLY（照样记进 requests），不交给 reply；要管它的测试传 opts.weigh。
 */
export function fakeFetch(
  reply: (req: FakeRequest) => FakeReply | Promise<FakeReply>,
  opts: { weigh?: (req: FakeRequest) => FakeReply | Promise<FakeReply> } = {},
): { fetch: typeof fetch; requests: FakeRequest[] } {
  const requests: FakeRequest[] = [];
  const f = async (input: unknown, init?: { body?: unknown; signal?: AbortSignal }) => {
    if (init?.signal?.aborted) {
      const e = new Error('aborted');
      e.name = 'AbortError';
      throw e;
    }
    const req: FakeRequest = { url: String(input), body: JSON.parse(String(init?.body ?? '{}')) as FakeRequest['body'] };
    requests.push(req);
    const out = kindOf(req) === 'weigh' ? await (opts.weigh ?? (() => WEIGH_REPLY))(req) : await reply(req);
    if (out instanceof Error) throw out;
    if (typeof out === 'object' && 'status' in out) {
      return { ok: false, status: out.status, json: async () => ({ error: { message: 'x' } }), text: async () => '' };
    }
    const raw =
      typeof out === 'object' && 'sse' in out
        ? out.sse
        : JSON.stringify({ choices: [{ message: { content: out }, finish_reason: 'stop' }] });
    return { ok: true, status: 200, json: async () => JSON.parse(raw) as unknown, text: async () => raw };
  };
  return { fetch: f as unknown as typeof fetch, requests };
}

/** 请求里所有消息的正文拼在一起（查有没有混进不该有的字）。 */
export function requestText(req: FakeRequest): string {
  return req.body.messages.map((m) => m.content).join('\n');
}

/** 一份合法的小传输出。 */
export function dossierReply(name: string, extra = ''): string {
  return [
    '【身份与处境】' + `${name}是营里的人。${extra}`,
    '【相貌与身段】眉眼清秀。',
    '【性情】要强，嘴硬心软。',
    '【说话】短句多。',
    '【原话】',
    '“你来做什么？”',
    '“这句话书里没有。”',
    '【称呼】自称我。',
    '【身子与情事】原文未写',
    '【与要紧的人】和对方有旧。',
    '【眼下】在帐中。',
  ].join('\n');
}

/** 按请求内容分辨这是在立传、出卡、替对方算账，还是在写正文。 */
export function kindOf(req: FakeRequest): 'dossier' | 'cards' | 'ideas' | 'tidy' | 'weigh' | 'write' {
  const sys = req.body.messages[0]?.content ?? '';
  if (sys.includes('写一份人物小传')) return 'dossier';
  if (sys.includes('写手动笔之前')) return 'weigh';
  if (sys.includes('"cards"')) return 'cards';
  if (sys.includes('"ideas"')) return 'ideas';
  if (sys.includes('语音输入写的一段人物设定')) return 'tidy';
  return 'write';
}
