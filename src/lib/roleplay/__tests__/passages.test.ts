import { clampPos, comparePos, posLE, sanitizePos } from '../position';
import {
  bodyScore, chooseExcerpts, formatExcerpts, nameVariants, readChapterBlocksUpTo, runsInChapter, sanitizeRuns, scanCharacterRuns,
  type PassageRun,
} from '../passages';
import { seedBook } from '../testing/fixtures';

describe('ReadPos', () => {
  it('先比章，再比段', () => {
    expect(comparePos({ chapterIdx: 1, blockIdx: 9 }, { chapterIdx: 2, blockIdx: 0 })).toBeLessThan(0);
    expect(comparePos({ chapterIdx: 2, blockIdx: 3 }, { chapterIdx: 2, blockIdx: 1 })).toBeGreaterThan(0);
    expect(posLE({ chapterIdx: 2, blockIdx: 1 }, { chapterIdx: 2, blockIdx: 1 })).toBe(true);
    expect(posLE({ chapterIdx: 3, blockIdx: 0 }, { chapterIdx: 2, blockIdx: 99 })).toBe(false);
  });

  it('clampPos 把越界的位置夹回去；sanitizePos 认不出就返回 null', () => {
    expect(clampPos({ chapterIdx: 99, blockIdx: -3 }, 5)).toEqual({ chapterIdx: 4, blockIdx: 0 });
    expect(clampPos({ chapterIdx: NaN, blockIdx: 2.7 }, 5)).toEqual({ chapterIdx: 0, blockIdx: 2 });
    expect(sanitizePos({ chapterIdx: 2, blockIdx: 5 })).toEqual({ chapterIdx: 2, blockIdx: 5 });
    expect(sanitizePos({ chapterIdx: '2' })).toBeNull();
    expect(sanitizePos(null)).toBeNull();
  });
});

const BOOK = [
  { title: '第一章 初见', blocks: ['营里起了风。', '阿岚掀开帐帘，眉眼清秀，一身短甲。', '她看了石九一眼，没有说话。', '夜深了。'] },
  { title: '第二章 夜谈', blocks: ['石九坐在火边。', '阿岚把刀放下，低声道：“你来做什么？”', '火光照着两个人。', '她的呻吟压在喉咙里，胴体贴了上来。', '远处有人巡夜。', '第二天的事还没有发生。'] },
  { title: '第三章 未读', blocks: ['阿岚死在了雪里。', '石九才知道她是公主。'] },
];

describe('readChapterBlocksUpTo（读原文的唯一入口）', () => {
  it('当前章只到读到的那一段；之后的章返回空、并且不读文件', async () => {
    const b = seedBook(BOOK);
    const pos = { chapterIdx: 1, blockIdx: 3 };
    expect(await readChapterBlocksUpTo(b.fs, b.book, b.chapters, 0, pos)).toHaveLength(5); // 章名 + 4 段
    const cur = await readChapterBlocksUpTo(b.fs, b.book, b.chapters, 1, pos);
    expect(cur).toEqual(['第二章 夜谈', '石九坐在火边。', '阿岚把刀放下，低声道：“你来做什么？”', '火光照着两个人。']);
    b.readChapters.length = 0;
    expect(await readChapterBlocksUpTo(b.fs, b.book, b.chapters, 2, pos)).toEqual([]);
    expect(b.readChapters).toEqual([]);
  });
});

describe('nameVariants', () => {
  it('三四个字的汉字名带上后两个字；一个字的不要', () => {
    expect(nameVariants({ name: '柳琴儿' })).toEqual(['柳琴儿', '琴儿']);
    expect(nameVariants({ name: '阿岚', aliases: ['岚', '岚姑娘', ' '] })).toEqual(['阿岚', '岚姑娘']);
    expect(nameVariants({ name: 'Anna' })).toEqual(['Anna']);
    expect(nameVariants(null)).toEqual([]);
  });
});

describe('runsInChapter', () => {
  it('点到名字的段落前带一段、后带两段，连成一小段；标出对方在不在场', () => {
    const blocks = ['甲', '乙', '阿岚来了。', '丙', '丁', '戊', '己', '庚'];
    const runs = runsInChapter(0, blocks, ['阿岚'], ['石九']);
    expect(runs).toHaveLength(1);
    expect(runs[0]).toMatchObject({ startBlock: 1, endBlock: 4, together: false });
    expect(runs[0].text).toBe('乙\n阿岚来了。\n丙\n丁');
    const withFocus = runsInChapter(0, ['阿岚看着石九。'], ['阿岚'], ['石九']);
    expect(withFocus[0].together).toBe(true);
    expect(withFocus[0].score).toBeGreaterThan(runs[0].score);
  });

  it('后面接着的情事段落（只写「她」）顺势带上', () => {
    const blocks = ['阿岚解了衣。', '甲', '乙', '她的呻吟压不住，胴体发烫。', '她泄了，娇喘不止。', '天亮了。'];
    const runs = runsInChapter(0, blocks, ['阿岚'], []);
    expect(runs[0].endBlock).toBe(4);
  });

  it('这一章没写到这个人：空', () => {
    expect(runsInChapter(0, ['甲', '乙'], ['阿岚'], [])).toEqual([]);
    expect(bodyScore('她的呻吟压在喉咙里，胴体贴了上来。')).toBeGreaterThan(0);
  });
});

describe('scanCharacterRuns', () => {
  it('只扫读过的部分：未读章一个字节都不读，未读的事不出现', async () => {
    const b = seedBook(BOOK);
    const res = await scanCharacterRuns({ fs: b.fs }, { book: b.book, chapters: b.chapters, pos: { chapterIdx: 1, blockIdx: 4 }, target: { name: '阿岚' }, focus: { name: '石九' } });
    expect(b.readChapters.sort()).toEqual([0, 1]);
    const text = res.runs.map((r) => r.text).join('\n');
    expect(text).toContain('眉眼清秀');
    expect(text).toContain('你来做什么');
    expect(text).not.toContain('第二天的事'); // 当前章里读到的位置之后
    expect(text).not.toContain('公主'); // 未读章
    expect(res.runs[0].first).toBe(true);
    expect(res.runs[res.runs.length - 1].latest).toBe(true);
    expect(res.truncated).toBe(false);
  });

  it('after：只取上次位置之后新读到的', async () => {
    const b = seedBook(BOOK);
    const res = await scanCharacterRuns(
      { fs: b.fs },
      { book: b.book, chapters: b.chapters, pos: { chapterIdx: 1, blockIdx: 5 }, target: { name: '阿岚' }, after: { chapterIdx: 1, blockIdx: 0 } },
    );
    const text = res.runs.map((r) => r.text).join('\n');
    expect(text).toContain('你来做什么');
    expect(text).not.toContain('眉眼清秀');
    expect(res.runs[0].startBlock).toBeGreaterThan(0);
  });

  it('时间不够：从两头往中间扫，到点就停并如实标 truncated', async () => {
    const many = Array.from({ length: 9 }, (_, i) => ({ title: `第${i + 1}章`, blocks: [`阿岚在第${i + 1}章。`] }));
    const b = seedBook(many);
    let t = 0;
    const res = await scanCharacterRuns(
      { fs: b.fs, now: () => (t += 10) },
      { book: b.book, chapters: b.chapters, pos: { chapterIdx: 8, blockIdx: 1 }, target: { name: '阿岚' }, budgetMs: 35 },
    );
    expect(res.truncated).toBe(true);
    expect(res.scannedChapters).toBeLessThan(9);
    // 最早和最近的章都在
    expect(b.readChapters).toContain(0);
    expect(b.readChapters).toContain(8);
  });

  it('读过的部分里没有这个人：空', async () => {
    const b = seedBook(BOOK);
    const res = await scanCharacterRuns({ fs: b.fs }, { book: b.book, chapters: b.chapters, pos: { chapterIdx: 1, blockIdx: 5 }, target: { name: '路人甲' } });
    expect(res.runs).toEqual([]);
  });
});

describe('chooseExcerpts / formatExcerpts', () => {
  const run = (chapterIdx: number, startBlock: number, text: string, score: number, extra: Partial<PassageRun> = {}): PassageRun => ({
    chapterIdx, startBlock, endBlock: startBlock, text, score, together: false, ...extra,
  });

  it('第一次和最近一次出场一定在；其余按分数放进预算；最后按原文先后排', () => {
    const runs = [
      run(0, 1, 'A'.repeat(100), 1, { first: true }),
      run(1, 1, 'B'.repeat(100), 9),
      run(2, 1, 'C'.repeat(100), 5),
      run(3, 1, 'D'.repeat(100), 2),
      run(4, 1, 'E'.repeat(100), 1, { latest: true }),
    ];
    const picked = chooseExcerpts(runs, 320);
    expect(picked.map((r) => r.text[0])).toEqual(['A', 'B', 'E']);
    expect(chooseExcerpts(runs, 0)).toEqual([]);
  });

  it('formatExcerpts：按章标题分块，同一章的小段之间用省略号隔开', () => {
    const b = seedBook(BOOK);
    const text = formatExcerpts([run(0, 1, '甲', 1), run(0, 5, '乙', 1), run(1, 2, '丙', 1)], b.chapters);
    expect(text).toBe('〔第一章 初见〕\n甲\n……\n乙\n〔第二章 夜谈〕\n丙');
  });

  it('sanitizeRuns 丢掉坏条目', () => {
    expect(sanitizeRuns([{ text: 'x', chapterIdx: 1, startBlock: 0, endBlock: 2, score: 3, together: true, first: true }, { text: '' }, null, 5])).toEqual([
      { text: 'x', chapterIdx: 1, startBlock: 0, endBlock: 2, score: 3, together: true, first: true },
    ]);
    expect(sanitizeRuns('nope')).toEqual([]);
  });
});
