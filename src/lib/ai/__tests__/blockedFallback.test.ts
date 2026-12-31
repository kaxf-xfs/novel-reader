/**
 * 内容审核挡章兜底（复审 docs/reports/2026-12-30-atlas-round2-1a-review.md §2）：
 * 四处空回复（小结 / 抽取 / 润色 / 弧小结）、§2.3 的五条、换 Pro 的上限。
 */
import { FakeFileGateway, seedReader } from '../../../test-utils/fakes';
import { InMemoryBookRepository, type SummaryRecord } from '../../import/repository';
import { FallbackTracker, fallbackPlan, PRO_FALLBACK_LIMIT } from '../blockedFallback';
import { AiError, chatComplete, isBlockedEmpty, isContentFiltered, type ChatMessage, type ChatResult } from '../client';
import { extractCodex } from '../codexExtract';
import { polishCodex } from '../codexPolish';
import { buildAskContext } from '../companion';
import type { AiConfig } from '../config';
import { codexFallbackForCutoff, ensureCodex, __resetCodexLocks, type StoredCodex } from '../ensureCodex';
import { buildResumeRecap, generateRecentRecap, RECAP_NOTHING } from '../recap';
import {
  ARC_SIZE, ensureSummaries, SUMMARY_PLACEHOLDER_TEXT, SUMMARY_PLACEHOLDER_VERSION, SUMMARY_PROMPT_VERSION,
} from '../summarize';

type Sum = jest.Mock<Promise<string>, [ChatMessage[], AbortSignal?]>;
type Chat = jest.Mock<Promise<ChatResult>, [ChatMessage[], AbortSignal?]>;

/** 被内容审核收走的空回复（chatComplete 抛的那种）。 */
function blocked(): AiError {
  const e = new AiError('empty-response', 'AI 没有给出正文');
  e.finishReason = 'content_filter';
  e.reasoned = false;
  return e;
}
/** 思考把长度用完的空回复：不是挡章。 */
function thoughtOut(): AiError {
  const e = new AiError('empty-response', 'AI 没有给出正文');
  e.finishReason = 'length';
  e.reasoned = true;
  return e;
}

const sumFn = (impl: (m: ChatMessage[], s?: AbortSignal) => Promise<string>): Sum => jest.fn<Promise<string>, [ChatMessage[], AbortSignal?]>(impl);
const chatFn = (impl: (m: ChatMessage[], s?: AbortSignal) => Promise<ChatResult>): Chat => jest.fn<Promise<ChatResult>, [ChatMessage[], AbortSignal?]>(impl);

const LONG = '他推开门，看见屋里坐着一个人。'.repeat(20); // 300 字
const NO_BODY = '（本章没有正文）';
const userText = (m: ChatMessage[]) => m[1].content;
const titleIdx = (m: ChatMessage[]) => Number(/章节标题：第(\d+)章/.exec(userText(m))![1]) - 1;

async function seed(count: number, body: string = LONG) {
  const repo = new InMemoryBookRepository();
  const fs = new FakeFileGateway();
  const book = await seedReader(repo, fs, {
    bookId: 'b1', chapters: Array.from({ length: count }, (_, i) => ({ title: `第${i + 1}章`, body })),
  });
  return { repo, fs, book, chapters: await repo.getChapters('b1') };
}

const okJson = (name = '主角'): ChatResult => ({
  content: JSON.stringify({ characters: [{ name, identity: ['少年'] }], terms: [], relations: [] }),
  finishReason: 'stop',
});

beforeEach(() => __resetCodexLocks());

describe('client：空回复带上结束原因（§2.3 ①）', () => {
  const config: AiConfig = {
    enabled: true, baseUrl: 'https://api.deepseek.com', apiKey: 'k', model: 'deepseek-chat', autoSummarize: true, consentAt: 1,
  } as AiConfig;
  const reply = (message: unknown, finish: string) =>
    (async () => ({
      ok: true, status: 200, headers: new Headers({ 'content-type': 'application/json' }),
      text: async () => JSON.stringify({ choices: [{ message, finish_reason: finish }] }),
    })) as unknown as typeof fetch;
  const failure = async (f: typeof fetch): Promise<unknown> =>
    chatComplete({ config, messages: [{ role: 'user', content: 'x' }], fetchImpl: f }).then(() => null, (e) => e);

  it('content_filter：抛的错带着它，算挡章', async () => {
    const e = await failure(reply({ content: '' }, 'content_filter'));
    expect(e).toMatchObject({ kind: 'empty-response', finishReason: 'content_filter' });
    expect(isContentFiltered(e)).toBe(true);
    expect(isBlockedEmpty(e)).toBe(true);
  });

  it('思考把长度用完：不算挡章', async () => {
    const e = await failure(reply({ content: '', reasoning_content: '想了很久' }, 'length'));
    expect(e).toMatchObject({ kind: 'empty-response', finishReason: 'length', reasoned: true });
    expect(isContentFiltered(e)).toBe(false);
    expect(isBlockedEmpty(e)).toBe(false);
  });

  it('只有思考没有正文（正常结束）：不算挡章；别家接口没标原因的空正文：算', async () => {
    expect(isBlockedEmpty(await failure(reply({ content: '', reasoning_content: '想' }, 'stop')))).toBe(false);
    expect(isBlockedEmpty(await failure(reply({ content: null }, 'stop')))).toBe(true);
  });

  it('服务端资源不足（insufficient_system_resource）是临时故障，不算挡章', async () => {
    expect(isBlockedEmpty(await failure(reply({ content: '' }, 'insufficient_system_resource')))).toBe(false);
  });

  it('不是 chatComplete 抛的 empty-response（没带结束原因）、别的错：都不算', () => {
    expect(isBlockedEmpty(new AiError('empty-response', ''))).toBe(false);
    expect(isBlockedEmpty(new AiError('timeout', ''))).toBe(false);
    expect(isBlockedEmpty(new Error('x'))).toBe(false);
  });
});

describe('fallbackPlan：换哪个模型', () => {
  const base = { enabled: true, apiKey: 'k', autoSummarize: true, consentAt: 1 } as AiConfig;
  it('DeepSeek + flash：换 Pro，不原样重试', () => {
    const plan = fallbackPlan({ ...base, baseUrl: 'https://api.deepseek.com', model: 'deepseek-chat' });
    expect(plan.proConfig).toMatchObject({ model: 'deepseek-v4-pro', baseUrl: 'https://api.deepseek.com', apiKey: 'k' });
    expect(plan.retrySame).toBe(false);
  });
  it('本来就设的 Pro：没有可换的，也不原样重发', () => {
    expect(fallbackPlan({ ...base, baseUrl: 'https://api.deepseek.com', model: 'deepseek-v4-pro' })).toEqual({ proConfig: null, retrySame: false });
  });
  it('不是 DeepSeek：没有 Pro，原模型重试一次', () => {
    expect(fallbackPlan({ ...base, baseUrl: 'https://example.com/v1', model: 'x' })).toEqual({ proConfig: null, retrySame: true });
  });
});

describe('章小结的兜底顺序（§2.1）', () => {
  const run = async (o: {
    chat: Sum; proChat?: Sum; retrySame?: boolean; background?: string; tracker?: FallbackTracker; count?: number; body?: string;
  }) => {
    const { repo, fs, book, chapters } = await seed(o.count ?? 1, o.body);
    await ensureSummaries(
      { chat: o.chat, fs, repo, fallback: { proChat: o.proChat, retrySame: o.retrySame, tracker: o.tracker } },
      { book, chapters, cutoff: (o.count ?? 1) - 1, model: 'deepseek-chat', concurrency: 1, background: () => o.background },
    );
    return { repo, stored: await repo.listSummaries('b1', 0, 99) };
  };

  it('空回复 → 直接换 Pro（带背景），不先让原模型重试；model 仍存用户设的（§2.3 ③）', async () => {
    const chat: Sum = sumFn(async () => { throw blocked(); });
    const proChat: Sum = sumFn(async () => '- Pro 写的小结');
    const tracker = new FallbackTracker();
    const { stored } = await run({ chat, proChat, background: '- 甲：少年', tracker });
    expect(chat).toHaveBeenCalledTimes(1);
    expect(proChat).toHaveBeenCalledTimes(1);
    expect(proChat.mock.calls[0][0]).toEqual(chat.mock.calls[0][0]); // 同一份请求（带背景），只换模型
    expect(userText(proChat.mock.calls[0][0])).toContain('已知人物');
    expect(stored[0]).toMatchObject({ summary: '- Pro 写的小结', model: 'deepseek-chat', promptVersion: SUMMARY_PROMPT_VERSION });
    expect([...tracker.proIdx]).toEqual([0]);
    expect(tracker.summaryCalls).toBe(1);
  });

  it('正文够长却说没有正文 → 换 Pro；Pro 带背景还这么说 → 去掉背景再用 Pro 一次（不原样重发）', async () => {
    const chat: Sum = sumFn(async () => NO_BODY);
    const proChat: Sum = jest.fn<Promise<string>, [ChatMessage[], AbortSignal?]>()
      .mockResolvedValueOnce(NO_BODY).mockResolvedValueOnce('- 去背景后写出来了');
    const { stored } = await run({ chat, proChat, background: '- 甲：少年' });
    expect(chat).toHaveBeenCalledTimes(1);
    expect(proChat).toHaveBeenCalledTimes(2);
    expect(userText(proChat.mock.calls[0][0])).toContain('已知人物');
    expect(userText(proChat.mock.calls[1][0])).not.toContain('已知人物');
    expect(stored[0].summary).toBe('- 去背景后写出来了');
  });

  it('本来就没有背景：Pro 不行就占位，不把同一份请求再发一遍', async () => {
    const chat: Sum = sumFn(async () => { throw blocked(); });
    const proChat: Sum = sumFn(async () => NO_BODY);
    const { stored } = await run({ chat, proChat });
    expect(proChat).toHaveBeenCalledTimes(1);
    expect(stored[0]).toMatchObject({ promptVersion: SUMMARY_PLACEHOLDER_VERSION, summary: SUMMARY_PLACEHOLDER_TEXT });
  });

  it('都不行 → 记占位（自己的版本记号），不抛错，接着做下一章', async () => {
    const chat: Sum = sumFn(async (m: ChatMessage[]) => {
      if (titleIdx(m) === 1) throw blocked();
      return `- 第 ${titleIdx(m) + 1} 章的小结`;
    });
    const proChat: Sum = sumFn(async () => { throw blocked(); });
    const tracker = new FallbackTracker();
    const { stored } = await run({ chat, proChat, background: '- 甲：少年', tracker, count: 3 });
    expect(stored.map((s) => s.promptVersion)).toEqual([SUMMARY_PROMPT_VERSION, SUMMARY_PLACEHOLDER_VERSION, SUMMARY_PROMPT_VERSION]);
    expect(stored[1]).toMatchObject({ summary: SUMMARY_PLACEHOLDER_TEXT, model: 'deepseek-chat' });
    expect(stored[2].summary).toBe('- 第 3 章的小结');
    expect(proChat).toHaveBeenCalledTimes(2); // 带背景一次、去背景一次
    expect([...tracker.proIdx]).toEqual([]);
  });

  it('Pro 只写了一句：算做出来了，不再重试', async () => {
    const chat: Sum = sumFn(async () => { throw blocked(); });
    const proChat: Sum = sumFn(async () => '本章为情色描写，无新增人物背景。');
    const { stored } = await run({ chat, proChat, background: '- 甲：少年' });
    expect(proChat).toHaveBeenCalledTimes(1);
    expect(stored[0]).toMatchObject({ summary: '本章为情色描写，无新增人物背景。', promptVersion: SUMMARY_PROMPT_VERSION });
  });

  it('不是 DeepSeek（没有 Pro）：原模型重试一次 → 去背景 → 占位', async () => {
    const chat: Sum = sumFn(async () => { throw blocked(); });
    const { stored } = await run({ chat, retrySame: true, background: '- 甲：少年' });
    expect(chat).toHaveBeenCalledTimes(3);
    expect(chat.mock.calls[1][0]).toEqual(chat.mock.calls[0][0]);
    expect(userText(chat.mock.calls[2][0])).not.toContain('已知人物');
    expect(stored[0].promptVersion).toBe(SUMMARY_PLACEHOLDER_VERSION);
  });

  it('不是 DeepSeek：重试那次过了就收下', async () => {
    const chat: Sum = jest.fn<Promise<string>, [ChatMessage[], AbortSignal?]>().mockRejectedValueOnce(blocked()).mockResolvedValueOnce('- 过了');
    const { stored } = await run({ chat, retrySame: true, background: '- 甲：少年' });
    expect(chat).toHaveBeenCalledTimes(2);
    expect(stored[0]).toMatchObject({ summary: '- 过了', promptVersion: SUMMARY_PROMPT_VERSION });
  });

  it('用户本来就设的 Pro：跳过换 Pro，直接去背景', async () => {
    const chat: Sum = jest.fn<Promise<string>, [ChatMessage[], AbortSignal?]>().mockResolvedValueOnce(NO_BODY).mockResolvedValueOnce('- 去背景过了');
    const { stored } = await run({ chat, retrySame: false, background: '- 甲：少年' });
    expect(chat).toHaveBeenCalledTimes(2);
    expect(userText(chat.mock.calls[1][0])).not.toContain('已知人物');
    expect(stored[0].summary).toBe('- 去背景过了');
  });

  it('思考把长度用完的空回复不是挡章：照常抛错，不换 Pro、不记占位', async () => {
    const chat: Sum = sumFn(async () => { throw thoughtOut(); });
    const proChat: Sum = sumFn(async () => 'x');
    const { repo, fs, book, chapters } = await seed(1);
    await expect(
      ensureSummaries({ chat, fs, repo, fallback: { proChat } }, { book, chapters, cutoff: 0, model: 'm' }),
    ).rejects.toMatchObject({ kind: 'empty-response' });
    expect(proChat).not.toHaveBeenCalled();
    expect(await repo.listSummaries('b1', 0, 9)).toEqual([]);
  });

  it('断网这类错照常抛出（不当成挡章吞掉）', async () => {
    const chat: Sum = sumFn(async () => { throw new AiError('network', '断网'); });
    const { repo, fs, book, chapters } = await seed(1);
    await expect(ensureSummaries({ chat, fs, repo }, { book, chapters, cutoff: 0, model: 'm' })).rejects.toMatchObject({ kind: 'network' });
  });

  it('正文很短的章说没有正文：是真的没有，不走兜底', async () => {
    const chat: Sum = sumFn(async () => NO_BODY);
    const proChat: Sum = sumFn(async () => 'x');
    const { stored } = await run({ chat, proChat, body: '请假一天。' });
    expect(chat).toHaveBeenCalledTimes(1);
    expect(proChat).not.toHaveBeenCalled();
    expect(stored[0]).toMatchObject({ summary: NO_BODY, promptVersion: SUMMARY_PROMPT_VERSION });
  });
});

describe('换 Pro 的上限（§2.4）', () => {
  it('默认 60 次', () => {
    expect(PRO_FALLBACK_LIMIT).toBe(60);
    const t = new FallbackTracker();
    for (let i = 0; i < 60; i++) expect(t.take('summary')).toBe(true);
    expect(t.capHit).toBe(false);
    expect(t.take('extract')).toBe(false);
    expect(t.capHit).toBe(true);
    expect(t.calls).toBe(60);
  });

  it('到了上限就停用 Pro：剩下的记占位，不再发 Pro 请求，也不抛错', async () => {
    const { repo, fs, book, chapters } = await seed(4);
    const chat: Sum = sumFn(async () => { throw blocked(); });
    const proChat: Sum = sumFn(async (m: ChatMessage[]) => `- Pro 第 ${titleIdx(m) + 1} 章`);
    const tracker = new FallbackTracker(2);
    await ensureSummaries(
      { chat, fs, repo, fallback: { proChat, tracker } },
      { book, chapters, cutoff: 3, model: 'm', concurrency: 1 },
    );
    const stored = await repo.listSummaries('b1', 0, 9);
    expect(proChat).toHaveBeenCalledTimes(2);
    expect(stored.map((s) => s.promptVersion)).toEqual([
      SUMMARY_PROMPT_VERSION, SUMMARY_PROMPT_VERSION, SUMMARY_PLACEHOLDER_VERSION, SUMMARY_PLACEHOLDER_VERSION,
    ]);
    expect(tracker.capHit).toBe(true);
    expect(tracker.usd).toBeGreaterThan(0);
  });
});

describe('占位什么时候重做（§2.3 ④ ⑤）', () => {
  const placeholder = (idx: number, createdAt: number, model = 'm'): SummaryRecord => ({
    bookId: 'b1', level: 0, idx, model, promptVersion: SUMMARY_PLACEHOLDER_VERSION, summary: SUMMARY_PLACEHOLDER_TEXT, createdAt,
  });

  it('自动整理（upgradeStale: true）不重试占位', async () => {
    const { repo, fs, book, chapters } = await seed(2);
    await repo.putSummary(placeholder(0, 100));
    const chat: Sum = sumFn(async () => '- 新的');
    await ensureSummaries({ chat, fs, repo }, { book, chapters, cutoff: 1, model: 'm', upgradeStale: true });
    expect(chat).toHaveBeenCalledTimes(1);
    expect(titleIdx(chat.mock.calls[0][0])).toBe(1);
    expect((await repo.getSummary('b1', 0, 0))?.promptVersion).toBe(SUMMARY_PLACEHOLDER_VERSION);
  });

  it("重建图鉴那条路（upgradeStale: 'prompt'）、问书那条路（false）平时也不重试", async () => {
    for (const upgradeStale of ['prompt', false] as const) {
      const { repo, fs, book, chapters } = await seed(1);
      await repo.putSummary(placeholder(0, 100));
      const chat: Sum = sumFn(async () => '- 新的');
      await ensureSummaries({ chat, fs, repo }, { book, chapters, cutoff: 0, model: 'm', upgradeStale });
      expect(chat).not.toHaveBeenCalled();
    }
  });

  it('用户点了重建（retryPlaceholdersBefore）：这之前的占位重做一次；这之后记的不再做', async () => {
    const { repo, fs, book, chapters } = await seed(2);
    await repo.putSummary(placeholder(0, 100)); // 重建之前
    await repo.putSummary(placeholder(1, 300)); // 这次重建里刚记的
    const chat: Sum = sumFn(async () => '- 这次做出来了');
    await ensureSummaries(
      { chat, fs, repo },
      { book, chapters, cutoff: 1, model: 'm', upgradeStale: 'prompt', fillMissing: false, retryPlaceholdersBefore: 200 },
    );
    expect(chat).toHaveBeenCalledTimes(1);
    expect(titleIdx(chat.mock.calls[0][0])).toBe(0);
    expect(await repo.getSummary('b1', 0, 0)).toMatchObject({ summary: '- 这次做出来了', promptVersion: SUMMARY_PROMPT_VERSION });
    expect((await repo.getSummary('b1', 0, 1))?.promptVersion).toBe(SUMMARY_PLACEHOLDER_VERSION);
  });

  it('换了模型：自动整理会拿新模型再试一次占位（记下新模型后就不再试）', async () => {
    const { repo, fs, book, chapters } = await seed(1);
    await repo.putSummary(placeholder(0, 100, 'old'));
    const chat: Sum = sumFn(async () => { throw blocked(); });
    await ensureSummaries({ chat, fs, repo, fallback: { retrySame: false } }, { book, chapters, cutoff: 0, model: 'm', upgradeStale: true });
    expect(chat).toHaveBeenCalledTimes(1);
    expect(await repo.getSummary('b1', 0, 0)).toMatchObject({ model: 'm', promptVersion: SUMMARY_PLACEHOLDER_VERSION });
    await ensureSummaries({ chat, fs, repo, fallback: { retrySame: false } }, { book, chapters, cutoff: 0, model: 'm', upgradeStale: true });
    expect(chat).toHaveBeenCalledTimes(1);
  });

  it('旧占位（v3、正文够长、小结只有「（本章没有正文）」）：平时不动，重建时当成缺的重做', async () => {
    const { repo, fs, book, chapters } = await seed(2);
    const legacy = (idx: number): SummaryRecord => ({
      bookId: 'b1', level: 0, idx, model: 'm', promptVersion: SUMMARY_PROMPT_VERSION, summary: NO_BODY, createdAt: 100,
    });
    await repo.putSummary(legacy(0));
    await repo.putSummary({ ...legacy(1), summary: '- 正常小结，顺带提到本章没有正文以外的附注' });
    const chat: Sum = sumFn(async () => '- 重做出来了');
    await ensureSummaries({ chat, fs, repo }, { book, chapters, cutoff: 1, model: 'm', upgradeStale: true });
    expect(chat).not.toHaveBeenCalled();
    await ensureSummaries({ chat, fs, repo }, { book, chapters, cutoff: 1, model: 'm', upgradeStale: 'prompt', retryPlaceholdersBefore: 200 });
    expect(chat).toHaveBeenCalledTimes(1);
    expect(titleIdx(chat.mock.calls[0][0])).toBe(0);
    expect((await repo.getSummary('b1', 0, 0))?.summary).toBe('- 重做出来了');
  });

  it('旧的「（本章没有正文）」但这一章本来就很短：重建也不重做', async () => {
    const { repo, fs, book, chapters } = await seed(1, '请假一天。');
    await repo.putSummary({ bookId: 'b1', level: 0, idx: 0, model: 'm', promptVersion: SUMMARY_PROMPT_VERSION, summary: NO_BODY, createdAt: 100 });
    const chat: Sum = sumFn(async () => 'x');
    await ensureSummaries({ chat, fs, repo }, { book, chapters, cutoff: 0, model: 'm', upgradeStale: 'prompt', retryPlaceholdersBefore: 200 });
    expect(chat).not.toHaveBeenCalled();
  });
});

describe('弧小结被挡（§2.2）', () => {
  const isArc = (m: ChatMessage[]) => m[0].content.includes('弧小结');
  async function seeded() {
    const s = await seed(ARC_SIZE, '短');
    for (let i = 0; i < ARC_SIZE; i++) {
      await s.repo.putSummary({ bookId: 'b1', level: 0, idx: i, model: 'm', promptVersion: SUMMARY_PROMPT_VERSION, summary: `章${i}`, createdAt: 1 });
    }
    return s;
  }

  it('换 Pro 一次，做成了就存（model 仍是用户设的）', async () => {
    const { repo, fs, book, chapters } = await seeded();
    const chat: Sum = sumFn(async () => { throw blocked(); });
    const proChat: Sum = sumFn(async () => 'Pro 的弧小结');
    await ensureSummaries({ chat, fs, repo, fallback: { proChat } }, { book, chapters, cutoff: ARC_SIZE - 1, model: 'm' });
    expect(proChat).toHaveBeenCalledTimes(1);
    expect(isArc(proChat.mock.calls[0][0])).toBe(true);
    expect(await repo.getSummary('b1', 1, 0)).toMatchObject({ summary: 'Pro 的弧小结', model: 'm', promptVersion: SUMMARY_PROMPT_VERSION });
  });

  it('Pro 也不行：跳过这一弧（记占位），不抛错；下次不再重试，重建才重试', async () => {
    const { repo, fs, book, chapters } = await seeded();
    const chat: Sum = sumFn(async () => { throw blocked(); });
    const proChat: Sum = sumFn(async () => { throw blocked(); });
    const deps = { chat, fs, repo, fallback: { proChat } };
    await ensureSummaries(deps, { book, chapters, cutoff: ARC_SIZE - 1, model: 'm' });
    expect((await repo.getSummary('b1', 1, 0))?.promptVersion).toBe(SUMMARY_PLACEHOLDER_VERSION);
    await ensureSummaries(deps, { book, chapters, cutoff: ARC_SIZE - 1, model: 'm' });
    expect(chat).toHaveBeenCalledTimes(1);
    expect(proChat).toHaveBeenCalledTimes(1);
    await ensureSummaries(deps, { book, chapters, cutoff: ARC_SIZE - 1, model: 'm', retryPlaceholdersBefore: Date.now() + 1000 });
    expect(chat).toHaveBeenCalledTimes(2);
  });

  it('没有 Pro 可换：直接跳过这一弧，不抛错', async () => {
    const { repo, fs, book, chapters } = await seeded();
    const chat: Sum = sumFn(async () => { throw blocked(); });
    await ensureSummaries({ chat, fs, repo }, { book, chapters, cutoff: ARC_SIZE - 1, model: 'm' });
    expect(chat).toHaveBeenCalledTimes(1);
    expect((await repo.getSummary('b1', 1, 0))?.promptVersion).toBe(SUMMARY_PLACEHOLDER_VERSION);
  });

  it('重建时补做出了占位的章：那一弧重并一次（之后不再重并）', async () => {
    const { repo, fs, book, chapters } = await seeded();
    await repo.putSummary({ bookId: 'b1', level: 1, idx: 0, model: 'm', promptVersion: SUMMARY_PROMPT_VERSION, summary: '旧弧', createdAt: 50 });
    await repo.putSummary({ bookId: 'b1', level: 0, idx: 3, model: 'm', promptVersion: SUMMARY_PLACEHOLDER_VERSION, summary: SUMMARY_PLACEHOLDER_TEXT, createdAt: 1 });
    const chat = sumFn(async (m: ChatMessage[]) => (isArc(m) ? '新弧' : '- 补做的第 4 章'));
    const params = { book, chapters, cutoff: ARC_SIZE - 1, model: 'm', upgradeStale: 'prompt' as const, retryPlaceholdersBefore: 100 };
    await ensureSummaries({ chat, fs, repo }, params);
    expect((await repo.getSummary('b1', 1, 0))?.summary).toBe('新弧');
    expect(userText(chat.mock.calls[1][0])).toContain('补做的第 4 章');
    await ensureSummaries({ chat, fs, repo }, params);
    expect(chat).toHaveBeenCalledTimes(2);
  });

  it('并弧时跳过占位的章', async () => {
    const { repo, fs, book, chapters } = await seeded();
    await repo.putSummary({ bookId: 'b1', level: 0, idx: 3, model: 'm', promptVersion: SUMMARY_PLACEHOLDER_VERSION, summary: SUMMARY_PLACEHOLDER_TEXT, createdAt: 1 });
    const chat: Sum = sumFn(async () => '弧');
    await ensureSummaries({ chat, fs, repo }, { book, chapters, cutoff: ARC_SIZE - 1, model: 'm' });
    expect(chat).toHaveBeenCalledTimes(1);
    const sent = userText(chat.mock.calls[0][0]);
    expect(sent).not.toContain(SUMMARY_PLACEHOLDER_TEXT);
    expect(sent.split('\n')).toHaveLength(ARC_SIZE - 1);
  });
});

describe('抽取被挡（§2.2）：先对半拆，单章还被挡才换 Pro，仍不行进 missedIdx', () => {
  const block = (idxs: number[]) => ({ items: idxs.map((idx) => ({ idx, summary: `小结${idx}` })) });
  const has = (m: ChatMessage[], idx: number) => userText(m).includes(`小结${idx}`);

  it('整块被挡 → 对半拆；只有含那一章的小块继续被挡，拆到单章换 Pro 做成', async () => {
    const chat: Chat = chatFn(async (m: ChatMessage[]) => {
      if (has(m, 2)) throw blocked();
      return okJson();
    });
    const proChat: Chat = chatFn(async () => okJson('Pro 抽的人'));
    const tracker = new FallbackTracker();
    const [res] = await extractCodex({ chat, fallback: { proChat, tracker } }, { blocks: [block([0, 1, 2, 3])], roster: [] });
    expect(chat).toHaveBeenCalledTimes(5); // [0-3] ✗ → [0,1] ✓、[2,3] ✗ → [2] ✗、[3] ✓
    expect(proChat).toHaveBeenCalledTimes(1);
    expect(has(proChat.mock.calls[0][0], 2)).toBe(true);
    expect(has(proChat.mock.calls[0][0], 3)).toBe(false);
    expect(res.missedIdx).toBeUndefined();
    expect(res.partial.characters?.map((c) => c.name)).toContain('Pro 抽的人');
    expect(tracker.extractCalls).toBe(1);
  });

  it('Pro 也被挡：这一章进 missedIdx，别的章照常，不抛错', async () => {
    const chat: Chat = chatFn(async (m: ChatMessage[]) => {
      if (has(m, 1)) throw blocked();
      return okJson();
    });
    const proChat: Chat = chatFn(async () => { throw blocked(); });
    const [res] = await extractCodex({ chat, fallback: { proChat } }, { blocks: [block([0, 1])], roster: [] });
    expect(res.missedIdx).toEqual([1]);
    expect(res.partial.characters?.map((c) => c.name)).toEqual(['主角']);
    expect(proChat).toHaveBeenCalledTimes(1);
  });

  it('没有 Pro 可换 / 换 Pro 到了上限：单章被挡直接进 missedIdx', async () => {
    const chat: Chat = chatFn(async () => { throw blocked(); });
    const [a] = await extractCodex({ chat }, { blocks: [block([5])], roster: [] });
    expect(a.missedIdx).toEqual([5]);
    const proChat: Chat = chatFn(async () => okJson());
    const tracker = new FallbackTracker(0);
    const [b] = await extractCodex({ chat, fallback: { proChat, tracker } }, { blocks: [block([5, 6])], roster: [] });
    expect(b.missedIdx).toEqual([5, 6]);
    expect(proChat).not.toHaveBeenCalled();
    expect(tracker.capHit).toBe(true);
  });

  it('不是挡章的错（超时）照常抛出', async () => {
    const chat: Chat = chatFn(async () => { throw new AiError('timeout', '超时'); });
    await expect(extractCodex({ chat }, { blocks: [block([0, 1])], roster: [] })).rejects.toMatchObject({ kind: 'timeout' });
  });

  it('截断后重试的那一次被挡：留下第一次抢救出来的，记进 missedIdx', async () => {
    const cut = '{"characters":[{"name":"甲","identity":["少年"]},{"name":"乙","iden';
    const chat: Chat = jest.fn<Promise<ChatResult>, [ChatMessage[], AbortSignal?]>()
      .mockResolvedValueOnce({ content: cut, finishReason: 'length' })
      .mockRejectedValueOnce(blocked());
    const [res] = await extractCodex({ chat }, { blocks: [block([7])], roster: [] });
    expect(res.missedIdx).toEqual([7]);
    expect(res.partial.characters?.map((c) => c.name)).toEqual(['甲']);
  });
});

describe('润色被挡（§2.2）：跳过这一批', () => {
  it('不抛错；被挡那一批保持原样（下次再润），别的批照常', async () => {
    const mk = (name: string, idx: number) => ({
      name, aliases: [], identity: [{ text: `${name}的身份`, idx }], origin: [], groups: [], firstChapterIdx: idx, events: [{ text: `${name}做了事`, idx }],
    });
    const codex = { characters: Array.from({ length: 8 }, (_, i) => mk(`人${i}`, i)), terms: [], relations: [] };
    const chat: Chat = chatFn(async (m: ChatMessage[]) => {
      if (userText(m).includes('人0')) throw blocked();
      const names = [...userText(m).matchAll(/人\d/g)].map((x) => x[0]);
      return { content: JSON.stringify({ bios: [...new Set(names)].map((name) => ({ name, bio: `${name}的简介` })) }), finishReason: 'stop' };
    });
    const out = await polishCodex({ chat }, { codex });
    expect(chat.mock.calls.length).toBeGreaterThanOrEqual(2);
    expect(out.characters[0].bio ?? []).toEqual([]); // 被挡那一批：没润，仍然是脏的
    expect(out.characters[7].bio?.[0].text).toBe('人7的简介');
  });

  it('别的错照常抛出', async () => {
    const codex = {
      characters: [{ name: '甲', aliases: [], identity: [{ text: '少年', idx: 0 }], origin: [], groups: [], firstChapterIdx: 0, events: [] }],
      terms: [], relations: [],
    };
    const chat: Chat = chatFn(async () => { throw new AiError('network', '断网'); });
    await expect(polishCodex({ chat }, { codex })).rejects.toMatchObject({ kind: 'network' });
  });
});

describe('ensureCodex：挡章不卡住整本', () => {
  const BLOCKED = new Set([3, 12]);
  /** 第 4、13 章原模型一直被挡。 */
  const flash = (): Sum => sumFn(async (m: ChatMessage[]) => {
    if (m[0].content.includes('弧小结')) return '弧';
    if (BLOCKED.has(titleIdx(m))) throw blocked();
    return `- 第 ${titleIdx(m) + 1} 章的小结`;
  });
  const extract = (): Chat => chatFn(async () => okJson());
  const polish = (): Chat => chatFn(async () => ({ content: '{}', finishReason: 'stop' }));

  it('Pro 做成一章、另一章占位：整本做完；占位不喂给抽取；存档里记着哪几章', async () => {
    const { repo, fs, book, chapters } = await seed(20);
    const summarizeChat = flash();
    const proChat: Sum = sumFn(async (m: ChatMessage[]) => {
      if (titleIdx(m) === 12) throw blocked();
      return '- Pro 做的第 4 章';
    });
    const chat = extract();
    const res = await ensureCodex(
      { chat, summarizeChat, polishChat: polish(), summaryFallback: { proChat }, fs, repo },
      { book, chapters, cutoff: 19, model: 'deepseek-chat', autoOn: true },
    );
    expect(res.coveredUptoIdx).toBe(19);
    expect(res.complete).toBe(true);
    expect(await repo.getSummary('b1', 0, 3)).toMatchObject({ summary: '- Pro 做的第 4 章', model: 'deepseek-chat', promptVersion: SUMMARY_PROMPT_VERSION });
    expect(await repo.getSummary('b1', 0, 12)).toMatchObject({ promptVersion: SUMMARY_PLACEHOLDER_VERSION });
    const sent = chat.mock.calls.map((c) => userText(c[0])).join('\n');
    expect(sent).toContain('Pro 做的第 4 章');
    expect(sent).not.toContain(SUMMARY_PLACEHOLDER_TEXT);
    expect(res.codex.fallback).toMatchObject({ proIdx: [3], skippedIdx: [12] });
    expect(res.codex.fallback!.proUsd).toBeGreaterThan(0);
    const stored = JSON.parse((await repo.getCodex('b1'))!.json) as StoredCodex;
    expect(stored.fallback).toMatchObject({ proIdx: [3], skippedIdx: [12] });
  });

  it('做完之后再打开（没点重建）：不重试占位、不再花 Pro；记录还在', async () => {
    const { repo, fs, book, chapters } = await seed(20);
    const proChat: Sum = sumFn(async () => { throw blocked(); });
    const deps = { chat: extract(), summarizeChat: flash(), polishChat: polish(), summaryFallback: { proChat }, fs, repo };
    await ensureCodex(deps, { book, chapters, cutoff: 19, model: 'm', autoOn: true });
    const flashCalls = deps.summarizeChat.mock.calls.length;
    const proCalls = proChat.mock.calls.length;
    expect(proCalls).toBe(2); // 两章各一次（没有背景可去）
    const again = await ensureCodex(deps, { book, chapters, cutoff: 19, model: 'm', autoOn: true });
    expect(deps.summarizeChat.mock.calls.length).toBe(flashCalls);
    expect(proChat.mock.calls.length).toBe(proCalls);
    expect(again.codex.fallback).toMatchObject({ skippedIdx: [3, 12] });
  });

  it('点「重建图鉴」：占位重做一次；这次做成了就从名单里去掉', async () => {
    const { repo, fs, book, chapters } = await seed(20);
    const proChat: Sum = sumFn(async () => { throw blocked(); });
    const deps = { chat: extract(), summarizeChat: flash(), polishChat: polish(), summaryFallback: { proChat }, fs, repo };
    await ensureCodex(deps, { book, chapters, cutoff: 19, model: 'm', autoOn: true });
    await new Promise((r) => setTimeout(r, 5));
    proChat.mockImplementation(async (m: ChatMessage[]) => `- 重建时 Pro 做出了第 ${titleIdx(m) + 1} 章`);
    const before = deps.summarizeChat.mock.calls.length;
    const res = await ensureCodex(deps, { book, chapters, cutoff: 19, model: 'm', autoOn: true, forceRebuild: true });
    // 只重做两章占位（原模型各一次），别的章的小结是当前版本，不重做
    expect(deps.summarizeChat.mock.calls.length - before).toBe(2);
    expect((await repo.getSummary('b1', 0, 12))?.summary).toBe('- 重建时 Pro 做出了第 13 章');
    expect(res.codex.fallback).toMatchObject({ proIdx: [3, 12], skippedIdx: [] });
    expect(res.codex.fallback!.retryBefore).toEqual(expect.any(Number));
  });

  it('重建到一半停下再续跑：这次重建里已经记的占位不重复做、不重复花钱，也不跳章', async () => {
    const { repo, fs, book, chapters } = await seed(80);
    const proChat: Sum = sumFn(async () => { throw blocked(); });
    const summarizeChat = flash();
    const ctrl = new AbortController();
    // 第二批（第 41 章起）一开始做小结就按停
    summarizeChat.mockImplementation(async (m: ChatMessage[]) => {
      if (m[0].content.includes('弧小结')) return '弧';
      const i = titleIdx(m);
      if (i >= 40) {
        ctrl.abort();
        throw new AiError('cancelled', 'AI 请求已取消');
      }
      if (BLOCKED.has(i)) throw blocked();
      return `- 第 ${i + 1} 章的小结`;
    });
    const deps = { chat: extract(), summarizeChat, polishChat: polish(), summaryFallback: { proChat }, fs, repo };
    await expect(
      ensureCodex(deps, { book, chapters, cutoff: 79, model: 'm', autoOn: true, forceRebuild: true, signal: ctrl.signal }),
    ).rejects.toMatchObject({ kind: 'cancelled' });
    expect((await repo.getCodex('b1'))?.coveredUptoIdx).toBe(39);
    expect(proChat).toHaveBeenCalledTimes(2);

    // 续跑（不再带 forceRebuild，和 codexJobs 落过库之后一样）
    const seen: number[] = [];
    summarizeChat.mockImplementation(async (m: ChatMessage[]) => {
      if (m[0].content.includes('弧小结')) return '弧';
      seen.push(titleIdx(m));
      return `- 第 ${titleIdx(m) + 1} 章的小结`;
    });
    const res = await ensureCodex(deps, { book, chapters, cutoff: 79, model: 'm', autoOn: true });
    expect(res.coveredUptoIdx).toBe(79);
    expect(seen.sort((a, b) => a - b)).toEqual(Array.from({ length: 40 }, (_, k) => 40 + k)); // 只做后 40 章，前面的占位没重试
    expect(proChat).toHaveBeenCalledTimes(2);
    expect(res.codex.fallback).toMatchObject({ skippedIdx: [3, 12] });
    expect((await repo.listSummaries('b1', 0, 79)).map((s) => s.idx)).toEqual(Array.from({ length: 80 }, (_, k) => k));
  });

  it('重建在第一次落库之前出错重试（同一个 rebuildStartedAt）：刚记的占位不再做一遍', async () => {
    const { repo, fs, book, chapters } = await seed(20);
    const proChat = sumFn(async () => { throw blocked(); });
    const summarizeChat = flash();
    let fail = true;
    const chat = chatFn(async () => {
      if (fail) throw new AiError('timeout', '超时');
      return okJson();
    });
    const deps = { chat, summarizeChat, polishChat: polish(), summaryFallback: { proChat }, fs, repo };
    const startedAt = Date.now();
    const params = { book, chapters, cutoff: 19, model: 'm', autoOn: true, forceRebuild: true, rebuildStartedAt: startedAt };
    await expect(ensureCodex(deps, params)).rejects.toMatchObject({ kind: 'timeout' });
    expect(await repo.getCodex('b1')).toBeNull(); // 还没落过库
    const flashCalls = summarizeChat.mock.calls.length;
    expect(proChat).toHaveBeenCalledTimes(2);
    await new Promise((r) => setTimeout(r, 5));
    fail = false;
    const res = await ensureCodex(deps, params); // codexJobs 的重试：仍带 forceRebuild，时间点不变
    expect(res.coveredUptoIdx).toBe(19);
    expect(summarizeChat.mock.calls.length).toBe(flashCalls); // 占位没重做
    expect(proChat).toHaveBeenCalledTimes(2);
    expect(res.codex.fallback).toMatchObject({ skippedIdx: [3, 12], retryBefore: startedAt });
  });

  it('重建之前的旧占位在后面的批里：停下续跑后走到它时仍会重做（retryBefore 存进了存档）', async () => {
    const { repo, fs, book, chapters } = await seed(80);
    for (let i = 0; i < 80; i++) {
      await repo.putSummary({
        bookId: 'b1', level: 0, idx: i, model: 'm', createdAt: 1,
        promptVersion: i === 50 ? SUMMARY_PLACEHOLDER_VERSION : SUMMARY_PROMPT_VERSION, summary: i === 50 ? SUMMARY_PLACEHOLDER_TEXT : `- 旧小结${i}`,
      });
    }
    const summarizeChat = sumFn(async (m: ChatMessage[]) => (m[0].content.includes('弧小结') ? '弧' : `- 补做第 ${titleIdx(m) + 1} 章`));
    const ctrl = new AbortController();
    let n = 0;
    const chat = chatFn(async () => {
      n += 1;
      if (n > 5) { ctrl.abort(); throw new AiError('cancelled', 'AI 请求已取消'); } // 第一批 5 块做完，第二批一开始就停
      return okJson();
    });
    const deps = { chat, summarizeChat, polishChat: polish(), fs, repo };
    await expect(
      ensureCodex(deps, { book, chapters, cutoff: 79, model: 'm', autoOn: true, forceRebuild: true, signal: ctrl.signal }),
    ).rejects.toMatchObject({ kind: 'cancelled' });
    expect((await repo.getCodex('b1'))?.coveredUptoIdx).toBe(39);
    // 第二批的小结在停之前已经备过一次，第 51 章这时已经补做；把它改回旧占位，模拟「停在备小结之前」
    await repo.putSummary({ bookId: 'b1', level: 0, idx: 50, model: 'm', createdAt: 1, promptVersion: SUMMARY_PLACEHOLDER_VERSION, summary: SUMMARY_PLACEHOLDER_TEXT });
    summarizeChat.mockClear();
    chat.mockImplementation(async () => okJson());
    const res = await ensureCodex(deps, { book, chapters, cutoff: 79, model: 'm', autoOn: true });
    expect(res.coveredUptoIdx).toBe(79);
    expect(summarizeChat.mock.calls.filter((c) => !c[0][0].content.includes('弧小结')).map((c) => titleIdx(c[0]))).toEqual([50]);
    expect((await repo.getSummary('b1', 0, 50))?.summary).toBe('- 补做第 51 章');
    expect(res.codex.fallback?.skippedIdx ?? []).toEqual([]);
  });

  it('抽取块被挡：拆到单章换 Pro；Pro 也不行的章进 missedIdx，图鉴照常存', async () => {
    const { repo, fs, book, chapters } = await seed(8);
    const summarizeChat: Sum = sumFn(async (m: ChatMessage[]) => `- 小结${titleIdx(m)}号`);
    const chat: Chat = chatFn(async (m: ChatMessage[]) => {
      if (userText(m).includes('小结5号') || userText(m).includes('小结6号')) throw blocked();
      return okJson();
    });
    const extractProChat: Chat = chatFn(async (m: ChatMessage[]) => {
      if (userText(m).includes('小结6号')) throw blocked();
      return okJson('Pro 抽的人');
    });
    const res = await ensureCodex(
      { chat, summarizeChat, polishChat: polish(), extractProChat, fs, repo },
      { book, chapters, cutoff: 7, model: 'm', autoOn: true },
    );
    expect(res.coveredUptoIdx).toBe(7);
    expect(res.codex.missedIdx).toEqual([6]);
    expect(res.codex.characters.map((c) => c.name).sort()).toEqual(['Pro 抽的人', '主角'].sort());
    expect(extractProChat).toHaveBeenCalledTimes(2);
  });

  it('整次整理共用一个上限：调用方给的 tracker 到了上限，小结和抽取都不再换 Pro', async () => {
    const { repo, fs, book, chapters } = await seed(20);
    const proChat: Sum = sumFn(async () => '- Pro');
    const tracker = new FallbackTracker(1);
    const res = await ensureCodex(
      { chat: extract(), summarizeChat: flash(), polishChat: polish(), summaryFallback: { proChat }, fs, repo },
      { book, chapters, cutoff: 19, model: 'm', autoOn: true, fallbackTracker: tracker },
    );
    expect(proChat).toHaveBeenCalledTimes(1);
    expect(res.codex.fallback).toMatchObject({ capHit: true });
    expect(res.codex.fallback!.proIdx.length).toBe(1);
    expect(res.codex.fallback!.skippedIdx.length).toBe(1);
  });

  it('一整块都是占位：不发抽取请求，照样往下走', async () => {
    const { repo, fs, book, chapters } = await seed(8);
    const summarizeChat: Sum = sumFn(async () => { throw blocked(); });
    const chat = extract();
    const res = await ensureCodex(
      { chat, summarizeChat, polishChat: polish(), summaryFallback: { retrySame: false }, fs, repo },
      { book, chapters, cutoff: 7, model: 'm', autoOn: true },
    );
    expect(chat).not.toHaveBeenCalled();
    expect(res.coveredUptoIdx).toBe(7);
    expect(res.codex.fallback?.skippedIdx).toEqual([0, 1, 2, 3, 4, 5, 6, 7]);
  });

  it('codexFallbackForCutoff：只给读完的章；没有可说的返回 null', () => {
    const codex: StoredCodex = {
      characters: [], terms: [], relations: [],
      fallback: { proIdx: [3, 30], skippedIdx: [12, 40], proUsd: 0.004, retryBefore: 5 },
    };
    expect(codexFallbackForCutoff(codex, 20)).toEqual({ proIdx: [3], skippedIdx: [12], proUsd: 0.004 });
    expect(codexFallbackForCutoff(codex, 2)).toBeNull();
    expect(codexFallbackForCutoff({ characters: [], terms: [], relations: [] }, 99)).toBeNull();
  });
});

describe('回顾、问书跳过占位（§2.3 ④）', () => {
  const rec = (idx: number, promptVersion: string, summary: string): SummaryRecord => ({
    bookId: 'b1', level: 0, idx, model: 'm', promptVersion, summary, createdAt: 1,
  });

  it('回顾：占位不进材料，也不被当成缺的反复重做', async () => {
    const { repo, fs, book, chapters } = await seed(4);
    await repo.putSummary(rec(0, SUMMARY_PROMPT_VERSION, '- 甲'));
    await repo.putSummary(rec(1, SUMMARY_PLACEHOLDER_VERSION, SUMMARY_PLACEHOLDER_TEXT));
    await repo.putSummary(rec(2, SUMMARY_PROMPT_VERSION, '- 丙'));
    const chat: Sum = sumFn(async () => '回顾');
    const text = await generateRecentRecap({ chat, fs, repo }, { book, chapters, currentChapterIndex: 3, model: 'm' });
    expect(text).toBe('回顾');
    expect(chat).toHaveBeenCalledTimes(1); // 只有合成回顾那一次，没有重做占位
    expect(userText(chat.mock.calls[0][0])).toBe('[1] - 甲\n[2] - 丙');

    const cached = await buildResumeRecap({ chat, repo }, { bookId: 'b1', currentChapterIndex: 3, model: 'm' });
    expect(cached).toEqual({ kind: 'text', text: '回顾' });
    expect(userText(chat.mock.calls[1][0])).not.toContain(SUMMARY_PLACEHOLDER_TEXT);
  });

  it('回顾：窗口里做小结被挡 → 记占位、接着做，不抛错；全是占位就不合成', async () => {
    const { repo, fs, book, chapters } = await seed(2);
    const chat: Sum = sumFn(async () => { throw blocked(); });
    const text = await generateRecentRecap(
      { chat, fs, repo, fallback: { retrySame: false } }, { book, chapters, currentChapterIndex: 2, model: 'm' },
    );
    expect(text).toBe(RECAP_NOTHING);
    expect((await repo.listSummaries('b1', 0, 9)).map((s) => s.promptVersion)).toEqual([SUMMARY_PLACEHOLDER_VERSION, SUMMARY_PLACEHOLDER_VERSION]);
    expect(await buildResumeRecap({ chat, repo }, { bookId: 'b1', currentChapterIndex: 2, model: 'm' })).toEqual({ kind: 'needs-generation' });
  });

  it('问书：上下文里没有占位那句话', async () => {
    const { repo, fs, book, chapters } = await seed(4);
    await repo.putSummary(rec(0, SUMMARY_PROMPT_VERSION, '- 甲遇到了乙'));
    await repo.putSummary(rec(1, SUMMARY_PLACEHOLDER_VERSION, SUMMARY_PLACEHOLDER_TEXT));
    await repo.putSummary(rec(2, SUMMARY_PROMPT_VERSION, '- 丙出场'));
    const chat: Sum = sumFn(async () => '甲 乙');
    const ctx = await buildAskContext(
      { chat, fs, repo },
      { book, chapters, currentChapterIndex: 3, currentBlockIndex: 0, model: 'm', question: '甲是谁' },
    );
    expect(JSON.stringify(ctx)).not.toContain(SUMMARY_PLACEHOLDER_TEXT);
    expect(JSON.stringify(ctx)).toContain('甲遇到了乙');
  });
});
