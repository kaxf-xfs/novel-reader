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

  describe('亲属说法不一的不写（复审 B2）', () => {
    const base = (relations: Codex['relations']): Codex => ({
      characters: [
        char({ name: '艾伦', identity: [{ text: '转生者', idx: 0 }] }),
        char({ name: '艾莉丝', identity: [{ text: '大小姐', idx: 20 }], firstChapterIdx: 20 }),
        char({ name: '菲利普', identity: [{ text: '市长', idx: 20 }], firstChapterIdx: 20 }),
      ],
      terms: [],
      relations,
    });

    it('同一对人有两种说明（第 29 章「父女」、第 60 章「兄妹」）：这一对不写；只有一种说明的照常写', () => {
      const codex2 = base([
        { from: '艾伦', to: '艾莉丝', kind: '亲属', note: '父女', idx: 29 },
        { from: '菲利普', to: '艾伦', kind: '亲属', note: '父子', idx: 39 },
        { from: '艾伦', to: '艾莉丝', kind: '亲属', note: '兄妹', idx: 60 },
      ]);
      const text = summaryBackground(codex2, 100)!;
      expect(text).toContain('- 菲利普 → 艾伦：亲属（父子）');
      expect(text).not.toContain('父女');
      expect(text).not.toContain('兄妹');
      expect(text).not.toMatch(/艾伦 → 艾莉丝|艾莉丝 → 艾伦/);
      // 第二种说法还没揭示之前（第 60 章以前）只有一种说法，照常写
      expect(summaryBackground(codex2, 50)).toContain('- 艾伦 → 艾莉丝：亲属（父女）');
    });

    it('比的是亲属词不是说明全文：几条都是「父子」（生父、父子，表面不认亲）不算说法不一，写最早那条', () => {
      const text = summaryBackground(
        base([
          { from: '菲利普', to: '艾伦', kind: '亲属', note: '生父', idx: 15 },
          { from: '菲利普', to: '艾伦', kind: '亲属', note: '父子', idx: 39 },
          { from: '菲利普', to: '艾伦', kind: '亲属', note: '父子，表面不认亲', idx: 87 },
        ]),
        100,
      )!;
      expect(text.split('\n').filter((l) => l.includes('菲利普 → 艾伦'))).toEqual(['- 菲利普 → 艾伦：亲属（生父）']);
    });

    it('亲属词不同（父子 / 养父子）还是说法不一，这一对不写；同词但方向相反也不写', () => {
      const mixed = summaryBackground(
        base([
          { from: '菲利普', to: '艾伦', kind: '亲属', note: '父子', idx: 39 },
          { from: '菲利普', to: '艾伦', kind: '亲属', note: '养父子', idx: 45 },
        ]),
        100,
      )!;
      expect(mixed).not.toMatch(/菲利普 → 艾伦|艾伦 → 菲利普/);
      const flipped = summaryBackground(
        base([
          { from: '菲利普', to: '艾伦', kind: '亲属', note: '生父', idx: 15 },
          { from: '艾伦', to: '菲利普', kind: '亲属', note: '父子，关系疏远', idx: 45 },
        ]),
        100,
      )!;
      expect(flipped).not.toMatch(/菲利普 → 艾伦|艾伦 → 菲利普/);
      // 合并时已经把方向相反的那条并掉、只在留下的那条上记了章号（flippedAt）：读到那一章之后一样不写
      const marked = base([
        { from: '菲利普', to: '艾伦', kind: '亲属', note: '生父', idx: 25, flippedAt: 45 },
        { from: '菲利普', to: '艾莉丝', kind: '亲属', note: '父女', idx: 20 },
      ]);
      expect(summaryBackground(marked, 100)).not.toMatch(/菲利普 → 艾伦|艾伦 → 菲利普/);
      expect(summaryBackground(marked, 100)).toContain('- 菲利普 → 艾莉丝：亲属（父女）');
      expect(summaryBackground(marked, 46)).not.toMatch(/菲利普 → 艾伦/);
      // 还没读到写反的那一章（第 45 章）：当时只有一种写法，照常写
      expect(summaryBackground(marked, 45)).toContain('- 菲利普 → 艾伦：亲属（生父）');
    });

    it('同一对人正反两个方向都有（长幼写反了一条）：这一对不写', () => {
      const text = summaryBackground(
        base([
          { from: '菲利普', to: '艾莉丝', kind: '亲属', note: '父女', idx: 20 },
          { from: '艾莉丝', to: '菲利普', kind: '亲属', note: '父女', idx: 45 },
          { from: '菲利普', to: '艾伦', kind: '亲属', note: '父子', idx: 39 },
        ]),
        100,
      )!;
      expect(text).toContain('- 菲利普 → 艾伦：亲属（父子）');
      expect(text).not.toContain('父女');
    });

    it('同一种说法重复出现（一条带说明、一条没带）只写一行，写带说明的；伴侣关系不受影响', () => {
      const text = summaryBackground(
        base([
          { from: '菲利普', to: '艾伦', kind: '亲属', idx: 30 },
          { from: '菲利普', to: '艾伦', kind: '亲属', note: '父子', idx: 39 },
          { from: '艾伦', to: '艾莉丝', kind: '夫妻', idx: 80 },
        ]),
        100,
      )!;
      expect(text.match(/菲利普 → 艾伦/g)).toHaveLength(1);
      expect(text).toContain('- 菲利普 → 艾伦：亲属（父子）');
      expect(text).toContain('- 艾伦 和 艾莉丝：夫妻');
    });

    it('16 条上限照旧，说法不一的那几对不占名额', () => {
      const kids = Array.from({ length: 20 }, (_, i) => `孩子${i}`);
      const codex3: Codex = {
        characters: [char({ name: '族长', events: [{ text: '执掌家族', idx: 0 }] }), ...kids.map((name) => char({ name }))],
        terms: [],
        relations: [
          { from: '族长', to: '孩子0', kind: '亲属', note: '父子', idx: 1 },
          { from: '族长', to: '孩子0', kind: '亲属', note: '叔侄', idx: 2 },
          ...kids.slice(1).map((name) => ({ from: '族长', to: name, kind: '亲属', note: '父子', idx: 3 })),
        ],
      };
      const lines = summaryBackground(codex3, 100)!.split('\n').filter((l) => l.includes('→') && l.startsWith('- '));
      expect(lines).toHaveLength(16);
      expect(lines[0]).toBe('- 族长 → 孩子1：亲属（父子）');
    });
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
