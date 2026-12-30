/**
 * 图鉴整理任务（模块级）：开始了就一直跑，除非用户按停。
 * 页面不看了不停；按停才停；断网自己重试（有限次）；切走 / 锁屏回来自动接着跑；整理时屏幕不自动锁。
 */
import { AppState } from 'react-native';

import { AiError, type ChatMessage, type ChatResult } from '../../lib/ai/client';
import { CODEX_PROMPT_VERSION, __resetCodexLocks } from '../../lib/ai/ensureCodex';
import { SUMMARY_PROMPT_VERSION } from '../../lib/ai/summarize';
import { aiErrorText } from '../../lib/ai/errorText';
import { InMemoryBookRepository } from '../../lib/import/repository';
import { setKeepAwake } from '../../lib/keepAwake';
import { FakeFileGateway, seedReader } from '../../test-utils/fakes';
import {
  CODEX_KEEP_AWAKE_TAG,
  CODEX_RETRY_DELAYS_MS,
  __resetCodexJobs,
  getCodexJobState,
  startCodexJob,
  stopCodexJob,
  subscribeCodexJob,
  updateCodexJobEnv,
  type CodexJobEnv,
  type CodexJobState,
} from '../codexJobs';

jest.mock('../../lib/keepAwake', () => ({ setKeepAwake: jest.fn() }));

const keep = setKeepAwake as jest.Mock;
type Chat = (messages: ChatMessage[], signal?: AbortSignal) => Promise<ChatResult>;

const OK: ChatResult = {
  content: JSON.stringify({ characters: [{ name: '主角', identity: ['少年'] }], terms: [], relations: [] }),
  finishReason: 'stop',
};

/** 章节摘要都已经有了、「自动整理」关着：整理只会调抽人物的 chat，一块 15 章。 */
async function setup(chapterCount: number, chat: Chat): Promise<{ env: CodexJobEnv; repo: InMemoryBookRepository }> {
  const repo = new InMemoryBookRepository();
  const fs = new FakeFileGateway();
  const chapters = Array.from({ length: chapterCount }, (_, i) => ({ title: `第${i + 1}章`, body: `正文${i + 1}` }));
  const book = await seedReader(repo, fs, { bookId: 'b1', chapters });
  for (let i = 0; i < chapterCount; i++) {
    await repo.putSummary({ bookId: 'b1', level: 0, idx: i, model: 'm', promptVersion: SUMMARY_PROMPT_VERSION, summary: `摘要#${i}#`, createdAt: 1 });
  }
  const polishChat = jest.fn(async (): Promise<ChatResult> => ({ content: '{}', finishReason: 'stop' }));
  return {
    repo,
    env: {
      deps: { chat, polishChat, summarizeChat: jest.fn(async () => 'S'), fs, repo },
      book,
      chapters: await repo.getChapters('b1'),
      model: 'm',
      autoOn: false,
    },
  };
}

/** 一直在路上的请求：只有被掐（signal）或手动 fail 才结束。 */
function hanging() {
  const signals: AbortSignal[] = [];
  const fails: ((e: Error) => void)[] = [];
  const chat = jest.fn(
    (_m: ChatMessage[], signal?: AbortSignal) =>
      new Promise<ChatResult>((_resolve, reject) => {
        if (signal) signals.push(signal);
        fails.push(reject);
        signal?.addEventListener('abort', () => reject(new AiError('cancelled', 'AI 请求已取消')));
      }),
  );
  return { chat, signals, fails };
}

async function until(cond: () => boolean, ms = 3000): Promise<void> {
  const t0 = Date.now();
  while (!cond()) {
    if (Date.now() - t0 > ms) throw new Error('until: 等不到');
    await new Promise((r) => setTimeout(r, 5));
  }
}

const state = (): CodexJobState => getCodexJobState('b1') as CodexJobState;

let emitAppState: (s: string) => void = () => undefined;
let appSpy: jest.SpyInstance;

beforeEach(() => {
  __resetCodexJobs();
  __resetCodexLocks();
  keep.mockClear();
  emitAppState = () => undefined;
  appSpy = jest.spyOn(AppState, 'addEventListener').mockImplementation(((_t: string, fn: (s: string) => void) => {
    emitAppState = fn;
    return { remove: () => undefined };
  }) as unknown as typeof AppState.addEventListener);
});

afterEach(() => {
  __resetCodexJobs();
  appSpy.mockRestore();
  jest.useRealTimers();
});

describe('页面不看了不停，按停才停', () => {
  it('取消订阅（离开阅读页）任务照跑、请求不掐；stopCodexJob 才掐掉并收场', async () => {
    const h = hanging();
    const { env } = await setup(15, h.chat);
    const seen: CodexJobState[] = [];
    const off = subscribeCodexJob('b1', (s) => seen.push(s));

    expect(startCodexJob(env, { cutoff: 14 })).toBe(true);
    await until(() => h.chat.mock.calls.length === 1);
    expect(state().busy).toBe(true);

    off(); // 页面走了
    await new Promise((r) => setTimeout(r, 20));
    expect(h.signals[0].aborted).toBe(false);
    expect(state().busy).toBe(true);

    // 已经在跑：再点一次不另起一个
    expect(startCodexJob(env, { cutoff: 14 })).toBe(false);
    expect(h.chat).toHaveBeenCalledTimes(1);

    // 回来（重新订阅）还能按停
    const back: CodexJobState[] = [];
    subscribeCodexJob('b1', (s) => back.push(s));
    stopCodexJob('b1');
    expect(h.signals[0].aborted).toBe(true);
    await until(() => !state().busy);
    expect(state().error).toBeNull(); // 自己按的停，不算出错
    expect(state().settled).toBe(1);
    expect(back[back.length - 1].busy).toBe(false);
    expect(h.chat).toHaveBeenCalledTimes(1); // 按停之后不重试
  });

  it('跑完：给出结果，可以再开下一次', async () => {
    const chat = jest.fn(async () => OK);
    const { env, repo } = await setup(30, chat);
    startCodexJob(env, { cutoff: 29 });
    await until(() => !state().busy);
    expect(state().result?.cutoff).toBe(29);
    expect(state().result?.res.coveredUptoIdx).toBe(29);
    expect(state().error).toBeNull();
    expect((await repo.getCodex('b1'))?.coveredUptoIdx).toBe(29);
    expect(startCodexJob(env, { cutoff: 29 })).toBe(true);
    await until(() => !state().busy);
    expect(state().settled).toBe(2);
  });

  it('进度按章数报出来', async () => {
    const chat = jest.fn(async () => OK);
    const { env, repo } = await setup(45, chat);
    await repo.putCodex({ bookId: 'b1', coveredUptoIdx: 14, model: 'm', promptVersion: CODEX_PROMPT_VERSION, json: JSON.stringify({ characters: [], terms: [], relations: [] }), updatedAt: 1 });
    const chapters: ({ done: number; total: number } | undefined)[] = [];
    subscribeCodexJob('b1', (s) => {
      if (s.progress?.phase === 'extract') chapters.push(s.progress.chapters);
    });
    startCodexJob(env, { cutoff: 44 });
    await until(() => !state().busy);
    expect(chapters[0]).toMatchObject({ done: 30, total: 45 }); // 已存 15 章，不从 0 数
    expect(chapters[chapters.length - 1]).toMatchObject({ done: 45, total: 45, ratio: 1 });
    expect(state().progress).toBeNull(); // 收场后不留进度
  });
});

describe('整理时屏幕不自动锁', () => {
  it('开始打开；跑完放开', async () => {
    const chat = jest.fn(async () => OK);
    const { env } = await setup(15, chat);
    expect(keep).not.toHaveBeenCalled();
    startCodexJob(env, { cutoff: 14 });
    expect(keep).toHaveBeenLastCalledWith(CODEX_KEEP_AWAKE_TAG, true);
    await until(() => !state().busy);
    expect(keep).toHaveBeenLastCalledWith(CODEX_KEEP_AWAKE_TAG, false);
  });

  it('按停放开', async () => {
    const h = hanging();
    const { env } = await setup(15, h.chat);
    startCodexJob(env, { cutoff: 14 });
    await until(() => h.chat.mock.calls.length === 1);
    expect(keep).toHaveBeenLastCalledWith(CODEX_KEEP_AWAKE_TAG, true);
    stopCodexJob('b1');
    await until(() => !state().busy);
    expect(keep).toHaveBeenLastCalledWith(CODEX_KEEP_AWAKE_TAG, false);
  });

  it('出错停下也放开', async () => {
    const chat = jest.fn(async (): Promise<ChatResult> => {
      throw new AiError('auth', 'key 不对');
    });
    const { env } = await setup(15, chat);
    startCodexJob(env, { cutoff: 14 });
    await until(() => !state().busy);
    expect(keep).toHaveBeenLastCalledWith(CODEX_KEEP_AWAKE_TAG, false);
  });
});

describe('断网 / 请求出错：有限次自动重试', () => {
  it('失败两次、第三次成功：不报错，自己接上', async () => {
    let n = 0;
    const chat = jest.fn(async (): Promise<ChatResult> => {
      n += 1;
      if (n <= 2) throw new AiError('network', '断网');
      return OK;
    });
    const { env } = await setup(15, chat);
    jest.useFakeTimers();
    startCodexJob(env, { cutoff: 14 });
    await jest.advanceTimersByTimeAsync(10);
    expect(chat).toHaveBeenCalledTimes(1);
    expect(state().busy).toBe(true); // 等着重试，任务还在
    expect(state().error).toBeNull();

    await jest.advanceTimersByTimeAsync(CODEX_RETRY_DELAYS_MS[0]);
    expect(chat).toHaveBeenCalledTimes(2);
    await jest.advanceTimersByTimeAsync(CODEX_RETRY_DELAYS_MS[1]);
    expect(chat).toHaveBeenCalledTimes(3);
    await jest.advanceTimersByTimeAsync(10);
    expect(state().busy).toBe(false);
    expect(state().error).toBeNull();
    expect(state().result?.res.coveredUptoIdx).toBe(14);
  });

  it('连续失败 3 次才报错，然后停下，不再烧钱', async () => {
    const chat = jest.fn(async (): Promise<ChatResult> => {
      throw new AiError('network', '断网');
    });
    const { env } = await setup(15, chat);
    jest.useFakeTimers();
    startCodexJob(env, { cutoff: 14 });
    await jest.advanceTimersByTimeAsync(CODEX_RETRY_DELAYS_MS[0] + CODEX_RETRY_DELAYS_MS[1] + 100);
    expect(chat).toHaveBeenCalledTimes(3);
    expect(state().busy).toBe(false);
    expect(state().error).toBe(aiErrorText(new AiError('network', 'x')));
    await jest.advanceTimersByTimeAsync(60_000);
    expect(chat).toHaveBeenCalledTimes(3);
  });

  it('有进展就不算「连续」：每做完一块，失败次数重新数', async () => {
    // 4 块（60 章）。每个请求第一次都失败、第二次成功：总共失败 4 次，但没有哪一次是连着 3 次没进展。
    const tried = new Set<string>();
    const chat = jest.fn(async (messages: ChatMessage[]): Promise<ChatResult> => {
      const key = /摘要#(\d+)#/.exec(JSON.stringify(messages))?.[1] ?? '?';
      if (!tried.has(key)) {
        tried.add(key);
        throw new AiError('timeout', '超时');
      }
      return OK;
    });
    const { env } = await setup(60, chat);
    jest.useFakeTimers();
    startCodexJob(env, { cutoff: 59 });
    await jest.advanceTimersByTimeAsync(120_000);
    expect(state().busy).toBe(false);
    expect(state().error).toBeNull();
    expect(state().result?.res.coveredUptoIdx).toBe(59);
  });

  it('有一块每次都慢失败、别的块先做完报了进度：不算「有进展」，3 次就报错停下', async () => {
    // 3 块（45 章）。第一块每次都超时；它慢，同批另外两块先做完并报了进度——
    // 但第 1 块没完成，这两块不存档。以前这会把失败次数清零 → 永远重试、不报错。
    const chat = jest.fn(async (messages: ChatMessage[]): Promise<ChatResult> => {
      const idx = Number(/摘要#(\d+)#/.exec(JSON.stringify(messages))?.[1] ?? '-1');
      if (idx < 15) {
        await new Promise((r) => setTimeout(r, 50));
        throw new AiError('timeout', '超时');
      }
      return OK;
    });
    const { env } = await setup(45, chat);
    jest.useFakeTimers();
    startCodexJob(env, { cutoff: 44 });
    await jest.advanceTimersByTimeAsync(CODEX_RETRY_DELAYS_MS[0] + CODEX_RETRY_DELAYS_MS[1] + 2000);
    expect(state().busy).toBe(false);
    expect(state().error).toBe(aiErrorText(new AiError('timeout', 'x')));
    const calls = chat.mock.calls.length;
    await jest.advanceTimersByTimeAsync(120_000);
    expect(chat).toHaveBeenCalledTimes(calls); // 报错就停，不再烧钱
  });

  it('key 不对这类再试也没用的：不重试，直接报', async () => {
    const chat = jest.fn(async (): Promise<ChatResult> => {
      throw new AiError('auth', 'key 不对');
    });
    const { env } = await setup(15, chat);
    startCodexJob(env, { cutoff: 14 });
    await until(() => !state().busy);
    expect(chat).toHaveBeenCalledTimes(1);
    expect(state().error).toBe(aiErrorText(new AiError('auth', 'x')));
  });

  it('重建：还没存过档就失败，重试仍然是从零重抽，不会悄悄变回旧图鉴', async () => {
    let n = 0;
    const chat = jest.fn(async (): Promise<ChatResult> => {
      n += 1;
      if (n === 1) throw new AiError('network', '断网');
      return OK;
    });
    const { env, repo } = await setup(15, chat);
    await repo.putCodex({
      bookId: 'b1', coveredUptoIdx: 14, model: 'OLD', promptVersion: 'v0',
      json: JSON.stringify({ characters: [{ name: '老角色', aliases: [], identity: [], groups: [], firstChapterIdx: 0 }], terms: [], relations: [] }),
      updatedAt: 1,
    });
    jest.useFakeTimers();
    startCodexJob(env, { cutoff: 14, forceRebuild: true });
    await jest.advanceTimersByTimeAsync(CODEX_RETRY_DELAYS_MS[0] + 100);
    expect(state().busy).toBe(false);
    expect(state().result?.res.codex.characters.map((c) => c.name)).toEqual(['主角']);
  });

  it('重试用页面放进来的最新环境（比如改了 key）', async () => {
    const bad = jest.fn(async (): Promise<ChatResult> => {
      throw new AiError('network', '断网');
    });
    const good = jest.fn(async () => OK);
    const { env } = await setup(15, bad);
    jest.useFakeTimers();
    startCodexJob(env, { cutoff: 14 });
    await jest.advanceTimersByTimeAsync(10);
    updateCodexJobEnv({ ...env, deps: { ...env.deps, chat: good } });
    await jest.advanceTimersByTimeAsync(CODEX_RETRY_DELAYS_MS[0] + 100);
    expect(good).toHaveBeenCalledTimes(1);
    expect(state().result?.res.coveredUptoIdx).toBe(14);
  });
});

describe('切到别的 App / 锁屏：回来自动接着跑', () => {
  it('后台期间断掉的请求不算失败、不报错；回到前台不用点就续上', async () => {
    const h = hanging();
    let useHanging = true;
    const chat = jest.fn((m: ChatMessage[], s?: AbortSignal) => (useHanging ? h.chat(m, s) : Promise.resolve(OK)));
    const { env } = await setup(15, chat);
    startCodexJob(env, { cutoff: 14 });
    await until(() => h.fails.length === 1);

    emitAppState('background');
    h.fails[0](new AiError('network', '系统把连接掐了'));
    await until(() => state().waiting);
    expect(state().busy).toBe(true); // 任务还在，只是等着
    expect(state().error).toBeNull();
    expect(keep).toHaveBeenLastCalledWith(CODEX_KEEP_AWAKE_TAG, false); // 等着的时候不占着屏幕
    await new Promise((r) => setTimeout(r, 30));
    expect(chat).toHaveBeenCalledTimes(1); // 在后台不发请求，不假装在跑

    useHanging = false;
    emitAppState('active');
    await until(() => !state().busy);
    expect(chat).toHaveBeenCalledTimes(2);
    expect(state().error).toBeNull();
    expect(state().result?.res.coveredUptoIdx).toBe(14);
  });

  it('去过后台又回来、请求这时才断：同样不算失败，立刻接着跑', async () => {
    const h = hanging();
    let useHanging = true;
    const chat = jest.fn((m: ChatMessage[], s?: AbortSignal) => (useHanging ? h.chat(m, s) : Promise.resolve(OK)));
    const { env } = await setup(15, chat);
    startCodexJob(env, { cutoff: 14 });
    await until(() => h.fails.length === 1);
    emitAppState('background');
    emitAppState('active');
    useHanging = false;
    h.fails[0](new AiError('timeout', '超时'));
    await until(() => !state().busy);
    expect(state().error).toBeNull();
    expect(chat).toHaveBeenCalledTimes(2);
  });

  it('在后台等着的时候按过停（回来之前）：回来不再续', async () => {
    const h = hanging();
    const { env } = await setup(15, h.chat);
    startCodexJob(env, { cutoff: 14 });
    await until(() => h.fails.length === 1);
    emitAppState('background');
    h.fails[0](new AiError('network', '断'));
    await until(() => state().waiting);
    stopCodexJob('b1');
    await until(() => !state().busy);
    emitAppState('active');
    await new Promise((r) => setTimeout(r, 30));
    expect(h.chat).toHaveBeenCalledTimes(1);
    expect(state().error).toBeNull();
  });
});
