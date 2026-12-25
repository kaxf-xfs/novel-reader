/**
 * 长篇下的问书：不再「先整理完全书才能问」。
 * 红线不变：任何拼进上下文、发给模型的内容，章 idx 必须 ≤ cutoff。
 */
import { FakeFileGateway, seedReader } from '../../../test-utils/fakes';
import { InMemoryBookRepository } from '../../import/repository';
import type { ChatMessage } from '../client';
import {
  ASK_BACKFILL_LIMIT, FULL_BACKFILL_THRESHOLD, askBookMessages, backfillAllSummaries, buildAskContext,
  buildReadContext, countMissingSummaries,
} from '../companion';
import { extractQueryTerms, scanReadPassages } from '../retrieval';

const UNREAD = 'UNREAD_SPOILER_MARKER';

/** n 章的书：第 3 章（idx 2）藏着「墨大夫」，最后几章带未读标记。 */
async function seedLong(n: number, unreadFrom: number) {
  const repo = new InMemoryBookRepository();
  const fs = new FakeFileGateway();
  const chapters = Array.from({ length: n }, (_, i) => ({
    title: `第${i + 1}章`,
    body:
      i >= unreadFrom
        ? `${UNREAD} 墨大夫的真面目在这里揭晓`
        : i === 2
          ? '墨大夫是七玄门的大夫，收韩立为徒，暗中另有图谋'
          : `平平无奇的第${i + 1}章正文`,
  }));
  const book = await seedReader(repo, fs, { bookId: 'b1', chapters });
  return { repo, fs, book, chapters: await repo.getChapters('b1') };
}

function makeChat(termReply: string) {
  const calls: ChatMessage[][] = [];
  const chat = jest.fn(async (messages: ChatMessage[]) => {
    calls.push(messages);
    const sys = messages[0]?.content ?? '';
    if (sys.includes('提取用于检索的关键词')) return termReply;
    if (sys.includes('摘要助手')) return '梗概：这一章没什么特别的';
    return '';
  });
  const summaryCalls = () => calls.filter((m) => (m[0]?.content ?? '').includes('摘要助手') && (m[0]?.content ?? '').includes('事实要点'));
  return { chat, calls, summaryCalls };
}

describe('scanReadPassages', () => {
  it('finds passages in read chapters only, newest scanned first, output in chapter order', async () => {
    const { fs, book, chapters } = await seedLong(40, 30);
    const read: number[] = [];
    const spy = { ...fs, readRange: async (u: string, s: number, e: number) => { read.push(s); return fs.readRange(u, s, e); } };
    const { passages, scannedChapters, exhausted } = await scanReadPassages(
      { fs: spy as unknown as FakeFileGateway },
      { book, chapters, terms: ['墨大夫'], cutoff: 29 },
    );
    expect(exhausted).toBe(true);
    expect(scannedChapters).toBe(30);
    expect(passages.map((p) => p.chapterIdx)).toEqual([2]);
    expect(passages[0].text).toContain('收韩立为徒');
    // 未读章（idx ≥ 30）一个字节都没读
    const unreadStart = chapters[30].byteStart;
    expect(read.every((s) => s < unreadStart)).toBe(true);
    expect(JSON.stringify(passages)).not.toContain(UNREAD);
  });

  it('ranks passages matching more distinct terms first and honours maxBlocks', async () => {
    const repo = new InMemoryBookRepository();
    const fs = new FakeFileGateway();
    const book = await seedReader(repo, fs, {
      chapters: [
        { title: 'c1', body: '韩立来了' },
        { title: 'c2', body: '韩立遇到墨大夫' },
        { title: 'c3', body: '墨大夫走了' },
        { title: 'c4', body: '无关' },
      ],
    });
    const chapters = await repo.getChapters(book.id);
    const { passages } = await scanReadPassages({ fs }, { book, chapters, terms: ['韩立', '墨大夫'], cutoff: 3, maxBlocks: 2 });
    expect(passages.map((p) => p.chapterIdx)).toEqual([1, 2]); // 双命中的 c2 必入选；同分取更近的 c3
    const both = passages.find((p) => p.chapterIdx === 1)!.score;
    const one = passages.find((p) => p.chapterIdx === 2)!.score;
    expect(both).toBeGreaterThan(one);
  });

  it('a name that appears once is not crowded out by the protagonist, who is everywhere (found in a live run)', async () => {
    const repo = new InMemoryBookRepository();
    const fs = new FakeFileGateway();
    // 第 1 章提到一次「韩铸」；之后 60 章每章都有好几段「韩立」。
    const chapters = Array.from({ length: 61 }, (_, i) => ({
      title: `c${i + 1}`,
      body: i === 0 ? '韩铸是二哥，正挨着弟弟酣睡' : '韩立又修炼了一夜',
    }));
    const book = await seedReader(repo, fs, { chapters });
    const recs = await repo.getChapters(book.id);
    const { passages } = await scanReadPassages({ fs }, { book, chapters: recs, terms: ['韩铸', '韩立'], cutoff: 60, maxBlocks: 8 });
    expect(passages).toHaveLength(8);
    expect(passages[0].chapterIdx).toBe(0);
    expect(passages[0].text).toContain('韩铸是二哥');
    // 稀有的那段分数最高
    expect(Math.max(...passages.map((p) => p.score))).toBe(passages[0].score);
  });

  it('keeps the earliest mention of a frequent term too (first appearances answer "who is X")', async () => {
    const repo = new InMemoryBookRepository();
    const fs = new FakeFileGateway();
    const chapters = Array.from({ length: 40 }, (_, i) => ({
      title: `c${i + 1}`,
      body: i === 0 ? '墨大夫初次登场，是七玄门的大夫' : '墨大夫又来了',
    }));
    const book = await seedReader(repo, fs, { chapters });
    const recs = await repo.getChapters(book.id);
    const { passages } = await scanReadPassages({ fs }, { book, chapters: recs, terms: ['墨大夫'], cutoff: 39, maxBlocks: 4 });
    expect(passages.map((p) => p.chapterIdx)).toContain(0);
    expect(passages[0].text).toContain('初次登场');
  });

  it('skips chapters already covered and ignores single-character terms', async () => {
    const { fs, book, chapters } = await seedLong(10, 10);
    const skipped = await scanReadPassages({ fs }, { book, chapters, terms: ['墨大夫'], cutoff: 9, skipIdx: [2] });
    expect(skipped.passages).toEqual([]);
    const single = await scanReadPassages({ fs }, { book, chapters, terms: ['的', ' '], cutoff: 9 });
    expect(single).toEqual({ passages: [], scannedChapters: 0, exhausted: true });
  });

  it('stops at the time budget (reports not exhausted) instead of stalling on a huge book', async () => {
    const { fs, book, chapters } = await seedLong(50, 50);
    let t = 0;
    const res = await scanReadPassages(
      { fs, now: () => (t += 100) }, // 每次看表前进 100ms
      { book, chapters, terms: ['墨大夫'], cutoff: 49, budgetMs: 550 },
    );
    expect(res.exhausted).toBe(false);
    expect(res.scannedChapters).toBeLessThan(10);
    expect(res.scannedChapters).toBeGreaterThan(0);
  });

  it('cutoff -1 (reading chapter one) reads nothing', async () => {
    const { fs, book, chapters } = await seedLong(5, 0);
    expect(await scanReadPassages({ fs }, { book, chapters, terms: ['墨大夫'], cutoff: -1 })).toEqual({
      passages: [], scannedChapters: 0, exhausted: true,
    });
  });
});

describe('buildAskContext on a long, never-summarized book', () => {
  it('summarizes only the most recent few chapters, yet still answers from early raw text', async () => {
    const { repo, fs, book, chapters } = await seedLong(70, 60);
    const { chat, summaryCalls } = makeChat('墨大夫');
    const onSearchStart = jest.fn();

    const res = await buildAskContext(
      { chat, fs, repo },
      {
        book, chapters, currentChapterIndex: 60, currentBlockIndex: 0, model: 'm',
        question: '墨大夫是谁？', onSearchStart, scanBudgetMs: 60_000,
      },
    );

    // 60 章已读、全没整理：只同步补最近 ASK_BACKFILL_LIMIT 章，而不是 60 章
    expect(summaryCalls()).toHaveLength(ASK_BACKFILL_LIMIT);
    expect((await repo.listSummaries('b1', 0, 1000)).map((s) => s.idx)).toEqual(
      Array.from({ length: ASK_BACKFILL_LIMIT }, (_, k) => 60 - ASK_BACKFILL_LIMIT + k),
    );
    expect(res.coverage).toBe('partial');
    expect(res.missingChapters).toBe(60 - ASK_BACKFILL_LIMIT);
    expect(onSearchStart).toHaveBeenCalledTimes(1);

    // 第 3 章没有小结，但原文检索把它找出来了
    expect(res.contextText).toContain('【相关原文·第3章】');
    expect(res.contextText).toContain('收韩立为徒');
    expect(res.includedChapterIdx).toContain(2);

    // 红线
    expect(res.contextText).not.toContain(UNREAD);
    expect(res.includedChapterIdx.every((i) => i <= 59)).toBe(true);
    for (const call of chat.mock.calls) expect(JSON.stringify(call[0])).not.toContain(UNREAD);
  });

  it('small gaps are still filled completely (coverage full)', async () => {
    const { repo, fs, book, chapters } = await seedLong(20, 15);
    const { chat } = makeChat('墨大夫');
    const res = await buildAskContext(
      { chat, fs, repo },
      { book, chapters, currentChapterIndex: 15, currentBlockIndex: 0, model: 'm', question: '墨大夫是谁？' },
    );
    expect(15).toBeLessThanOrEqual(FULL_BACKFILL_THRESHOLD);
    expect(res).toMatchObject({ coverage: 'full', missingChapters: 0 });
    expect((await repo.listSummaries('b1', 0, 1000)).length).toBe(15);
  });

  it('backfill:"all" and backfillAllSummaries fill everything read, never past the cutoff', async () => {
    const { repo, fs, book, chapters } = await seedLong(70, 60);
    const { chat } = makeChat('墨大夫');
    const progress: [number, number][] = [];
    await backfillAllSummaries(
      { chat, fs, repo },
      { book, chapters, currentChapterIndex: 60, model: 'm', onProgress: (d, t) => progress.push([d, t]) },
    );
    const idx = (await repo.listSummaries('b1', 0, 1000)).map((s) => s.idx);
    expect(idx).toHaveLength(60);
    expect(Math.max(...idx)).toBe(59);
    expect(progress[progress.length - 1]).toEqual([60, 60]);
    expect(await countMissingSummaries(repo, 'b1', chapters.length, 59)).toBe(0);
    for (const call of chat.mock.calls) expect(JSON.stringify(call[0])).not.toContain(UNREAD);

    const again = await buildReadContext(
      { chat, fs, repo },
      { book, chapters, currentChapterIndex: 60, currentBlockIndex: 0, model: 'm', backfill: 'all' },
    );
    expect(again.coverage).toBe('full');
  });

  it('buildReadContext (recap) is bounded the same way', async () => {
    const { repo, fs, book, chapters } = await seedLong(70, 60);
    const { chat, summaryCalls } = makeChat('');
    const res = await buildReadContext(
      { chat, fs, repo },
      { book, chapters, currentChapterIndex: 60, currentBlockIndex: 0, model: 'm' },
    );
    expect(summaryCalls()).toHaveLength(ASK_BACKFILL_LIMIT);
    expect(res.coverage).toBe('partial');
    expect(res.contextText).not.toContain(UNREAD);
  });
});

describe('countMissingSummaries', () => {
  it('counts chapters in [0..cutoff] without any cached summary', async () => {
    const repo = new InMemoryBookRepository();
    for (const idx of [0, 1, 5]) {
      await repo.putSummary({ bookId: 'b', level: 0, idx, model: 'old', promptVersion: 'v0', summary: 's', createdAt: 1 });
    }
    expect(await countMissingSummaries(repo, 'b', 100, 9)).toBe(7);
    expect(await countMissingSummaries(repo, 'b', 100, -1)).toBe(0);
    expect(await countMissingSummaries(repo, 'b', 4, 9)).toBe(2); // 章节数比 cutoff 少时不越界
  });
});

describe('conversation-aware prompts', () => {
  it('askBookMessages carries recent turns before the question and asks for 〔N〕 citations', () => {
    const history = Array.from({ length: 5 }, (_, i) => ({ question: `问${i}`, answer: `答${i}` }));
    const m = askBookMessages('CTX', '那他后来呢？', { history, bookTitle: '凡人修仙传', currentChapterNo: 61 });
    expect(m[0].content).toContain('《凡人修仙传》');
    expect(m[0].content).toContain('〔N〕');
    expect(m[0].content).toContain('〔61〕');
    expect(m[0].content).toMatch(/绝不能透露或推测/);
    // 只带最近 3 轮，旧 → 新，最后一条才是带上下文的本次问题
    expect(m.slice(1, -1).map((x) => x.content)).toEqual(['问2', '答2', '问3', '答3', '问4', '答4']);
    expect(m[m.length - 1]).toEqual({ role: 'user', content: '【已读内容】\nCTX\n\n【问题】那他后来呢？' });
  });

  it('truncates long past answers so history cannot crowd out the read context', () => {
    const m = askBookMessages('CTX', 'q', { history: [{ question: 'a', answer: '长'.repeat(5000) }] });
    expect(m[2].content.length).toBeLessThanOrEqual(600);
  });

  it('extractQueryTerms passes the previous turn so pronouns can be resolved', async () => {
    const chat = jest.fn(async (_messages: ChatMessage[]) => '墨大夫, 结局');
    const terms = await extractQueryTerms({ chat }, '那他后来呢？', undefined, { question: '墨大夫是谁', answer: '七玄门的大夫' });
    expect(terms).toEqual(['墨大夫', '结局']);
    const sent = chat.mock.calls[0][0];
    expect(sent[0].content).toContain('提取用于检索的关键词');
    expect(sent[1].content).toContain('墨大夫是谁');
    expect(sent[1].content).toContain('【问题】那他后来呢？');
    // 没有上一轮时，仍然只发问题本身
    await extractQueryTerms({ chat }, '韩立身世');
    expect(chat.mock.calls[1][0][1].content).toBe('韩立身世');
  });
});
