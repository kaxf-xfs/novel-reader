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
  it('列出主要人物、别名、最新一条不带亲属字眼的身份，和亲属 / 伴侣关系；别的关系不带', () => {
    const text = summaryBackground(codex, 100)!;
    // 「菲利普的长子」是亲属说法：身份行不带，亲属只走下面的关系行
    expect(text).toContain('- 艾伦（又叫：艾伦·伯雷亚斯·格雷拉特）：转生者');
    expect(text).not.toContain('菲利普的长子');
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

    it('同一层关系的不同写法（父子 / 养父子 / 名义父子 / 母子）不算打架，写最早那条；同一层但方向相反不写', () => {
      const mixed = summaryBackground(
        base([
          { from: '菲利普', to: '艾伦', kind: '亲属', note: '父子', idx: 39 },
          { from: '菲利普', to: '艾伦', kind: '亲属', note: '养父子', idx: 45 },
          { from: '菲利普', to: '艾伦', kind: '亲属', note: '名义上的父亲，关系疏远', idx: 60 },
        ]),
        100,
      )!;
      expect(mixed.split('\n').filter((l) => /菲利普 → 艾伦|艾伦 → 菲利普/.test(l))).toEqual(['- 菲利普 → 艾伦：亲属（父子）']);
      const mixedFlipped = summaryBackground(
        base([
          { from: '菲利普', to: '艾伦', kind: '亲属', note: '父子', idx: 39 },
          { from: '艾伦', to: '菲利普', kind: '亲属', note: '养父子', idx: 45 },
        ]),
        100,
      )!;
      expect(mixedFlipped).not.toMatch(/菲利普 → 艾伦|艾伦 → 菲利普/);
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

    it('不是同一层的（父子 / 兄弟、父子 / 祖孙、父子 / 叔侄、兄弟 / 堂兄弟）仍算打架，这一对不写', () => {
      for (const other of ['兄弟', '哥哥', '祖孙', '叔侄', '养叔侄']) {
        const text = summaryBackground(
          base([
            { from: '菲利普', to: '艾伦', kind: '亲属', note: '父子', idx: 39 },
            { from: '菲利普', to: '艾伦', kind: '亲属', note: other, idx: 45 },
          ]),
          100,
        )!;
        expect(text).not.toMatch(/菲利普 → 艾伦|艾伦 → 菲利普/);
      }
      const cousins = summaryBackground(
        base([
          { from: '艾伦', to: '艾莉丝', kind: '亲属', note: '兄妹', idx: 29 },
          { from: '艾伦', to: '艾莉丝', kind: '亲属', note: '堂兄妹', idx: 60 },
        ]),
        100,
      )!;
      expect(cousins).not.toMatch(/艾伦 → 艾莉丝/);
    });

    it('认不出是哪一层的说明不计票、也不写；泛泛的「亲戚」只在没有别的说法时写', () => {
      const text = summaryBackground(
        base([
          { from: '菲利普', to: '艾伦', kind: '亲属', note: '称其为儿子', idx: 20 },
          { from: '菲利普', to: '艾伦', kind: '亲属', note: '父子', idx: 39 },
          { from: '菲利普', to: '艾伦', kind: '亲属', note: '远房亲戚', idx: 50 },
          { from: '菲利普', to: '艾莉丝', kind: '亲属', note: '被菲利普一家视为家人', idx: 30 },
        ]),
        100,
      )!;
      expect(text.split('\n').filter((l) => l.includes('→'))).toEqual([
        '已知的亲属 / 伴侣关系（「→」是长辈指向晚辈）：',
        '- 菲利普 → 艾伦：亲属（父子）',
      ]);
      const vague = summaryBackground(
        base([
          { from: '菲利普', to: '艾伦', kind: '亲属', idx: 20 },
          { from: '菲利普', to: '艾伦', kind: '亲属', note: '远房亲戚', idx: 50 },
        ]),
        100,
      )!;
      expect(vague).toContain('- 菲利普 → 艾伦：亲属（远房亲戚）');
      // 只有一条没带说明的：看不出是哪一层，不写
      expect(summaryBackground(base([{ from: '菲利普', to: '艾伦', kind: '亲属', idx: 20 }]), 100)).not.toContain('→');
    });

    it('S1：后来的说明在否定亲属词本身（「父子，实为叔侄」）：哪头对说不准，整对不写', () => {
      const negated = base([
        { from: '菲利普', to: '艾伦', kind: '亲属', note: '父子', idx: 39 },
        { from: '菲利普', to: '艾伦', kind: '亲属', note: '父子，实为叔侄', idx: 60 },
      ]);
      expect(summaryBackground(negated, 100)).not.toMatch(/菲利普 → 艾伦/);
      // 还没读到否定的那一章：照常写
      expect(summaryBackground(negated, 60)).toContain('- 菲利普 → 艾伦：亲属（父子）');
      // 后半句只是说处得怎样的不算否定
      expect(
        summaryBackground(
          base([
            { from: '菲利普', to: '艾伦', kind: '亲属', note: '父子', idx: 39 },
            { from: '菲利普', to: '艾伦', kind: '亲属', note: '父子，表面不认亲', idx: 60 },
          ]),
          100,
        ),
      ).toContain('- 菲利普 → 艾伦：亲属（父子）');
    });

    it('夫妻、恋人不分方向：同一对人同一种关系只写一行', () => {
      const text = summaryBackground(
        base([
          { from: '菲利普', to: '艾莉丝', kind: '夫妻', idx: 30 },
          { from: '艾莉丝', to: '菲利普', kind: '夫妻', note: '政治联姻', idx: 40 },
          { from: '菲利普', to: '艾莉丝', kind: '夫妻', note: '感情和睦', idx: 50 },
          { from: '艾伦', to: '艾莉丝', kind: '恋人', idx: 60 },
          { from: '艾莉丝', to: '艾伦', kind: '恋人', note: '互相表白', idx: 70 },
        ]),
        100,
      )!;
      expect(text.split('\n').filter((l) => l.includes(' 和 '))).toEqual(['- 菲利普 和 艾莉丝：夫妻', '- 艾伦 和 艾莉丝：恋人']);
    });

    it('身份行不带亲属：取最新一条不带亲属字眼的；全都带就只写名字', () => {
      const codex4: Codex = {
        characters: [
          char({ name: '艾伦', identity: [{ text: '转生者', idx: 0 }, { text: '魔法大学学生', idx: 10 }, { text: '保罗之子', idx: 20 }, { text: '艾莉丝的兄长', idx: 30 }] }),
          char({ name: '希尔达', identity: [{ text: '菲利普的妻子', idx: 1 }, { text: '艾伦的生母', idx: 5 }] }),
          char({ name: '诺伦', identity: [{ text: '保罗的次女', idx: 1 }, { text: '米里斯教团骑士', idx: 5 }] }),
        ],
        terms: [],
        relations: [],
      };
      const lines = summaryBackground(codex4, 100)!.split('\n');
      expect(lines).toContain('- 艾伦：魔法大学学生');
      expect(lines).toContain('- 希尔达');
      expect(lines).toContain('- 诺伦：米里斯教团骑士');
      // 防剧透照旧：只看已经读到的身份
      expect(summaryBackground(codex4, 5)!.split('\n')).toContain('- 艾伦：转生者');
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
