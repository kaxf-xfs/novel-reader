import { InMemoryBookRepository } from '../../import/repository';
import { CODEX_PROMPT_VERSION, type Character, type Codex } from '../codex';
import { storedSummaryBackground, summaryBackground } from '../summaryBackground';

function char(over: Partial<Character>): Character {
  return { name: 'X', aliases: [], identity: [], groups: [], firstChapterIdx: 0, ...over };
}

const codex: Codex = {
  characters: [
    char({ name: '艾伦', aliases: [{ text: '艾伦·伯雷亚斯·格雷拉特', idx: 39 }], identity: [{ text: '转生者', idx: 0 }, { text: '菲利普的长子', idx: 39 }], events: [{ text: '入学', idx: 3 }] }),
    char({ name: '菲利普', identity: [{ text: '罗亚市市长', idx: 20 }], firstChapterIdx: 20 }),
    char({ name: '艾莉丝', identity: [{ text: '伯雷亚斯家大小姐', idx: 20 }], firstChapterIdx: 20 }),
    char({ name: '希露菲', identity: [{ text: '白发少女', idx: 5 }], firstChapterIdx: 5 }),
  ],
  terms: [],
  relations: [
    { from: '菲利普', to: '艾伦', kind: '亲属', note: '父子', idx: 39 },
    { from: '艾伦', to: '希露菲', kind: '恋人', idx: 60 },
    { from: '艾伦', to: '艾莉丝', kind: '不和', note: '挨过拳头', idx: 20 },
  ],
};

describe('summaryBackground', () => {
  it('列出主要人物、别名、最新身份，和亲属 / 伴侣关系；别的关系不带', () => {
    const text = summaryBackground(codex, 100)!;
    expect(text).toContain('- 艾伦（又叫：艾伦·伯雷亚斯·格雷拉特）：菲利普的长子');
    expect(text).toContain('- 菲利普 → 艾伦：亲属（父子）');
    expect(text).toContain('- 艾伦 和 希露菲：恋人');
    expect(text).not.toContain('不和');
  });

  it('防剧透：给第 N 章用的背景只含 N 之前已经揭示的内容', () => {
    const text = summaryBackground(codex, 39)!; // 第 39 章才揭示「菲利普的长子」
    expect(text).toContain('- 艾伦：转生者');
    expect(text).not.toContain('菲利普的长子');
    expect(text).not.toContain('父子');
    expect(text).not.toContain('恋人');
    expect(summaryBackground(codex, 5)).toBe('- 艾伦：转生者'); // 希露菲在第 5 章才出场
  });

  it('图鉴里还没有人物就没有背景', () => {
    expect(summaryBackground({ characters: [], terms: [], relations: [] }, 10)).toBeUndefined();
    expect(summaryBackground(codex, 0)).toBeUndefined();
  });
});

describe('storedSummaryBackground', () => {
  const put = (repo: InMemoryBookRepository, promptVersion: string, json = JSON.stringify(codex)) =>
    repo.putCodex({ bookId: 'b1', coveredUptoIdx: 99, model: 'm', promptVersion, json, updatedAt: 1 });

  it('当前版本的图鉴才用', async () => {
    const repo = new InMemoryBookRepository();
    await put(repo, CODEX_PROMPT_VERSION);
    const bg = await storedSummaryBackground(repo, 'b1');
    expect(bg(100)).toContain('菲利普 → 艾伦');
    expect(bg(39)).not.toContain('父子');
  });

  it('旧版本图鉴认错过人，不拿来当背景；没有图鉴、读不出来也都是没有背景', async () => {
    const repo = new InMemoryBookRepository();
    expect((await storedSummaryBackground(repo, 'b1'))(100)).toBeUndefined();
    await put(repo, 'v2');
    expect((await storedSummaryBackground(repo, 'b1'))(100)).toBeUndefined();
    await put(repo, CODEX_PROMPT_VERSION, '{坏的');
    expect((await storedSummaryBackground(repo, 'b1'))(100)).toBeUndefined();
  });
});
