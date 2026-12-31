import { EMPTY_CODEX, type Character, type Codex, type Term } from '../codex';
import type { CodexBlockResult } from '../codexExtract';
import { mergeCodex } from '../codexMerge';

function char(over: Partial<Character>): Character {
  return { name: 'X', aliases: [], identity: [], groups: [], firstChapterIdx: 0, ...over };
}

function term(over: Partial<Term>): Term {
  return { name: 'T', category: '其它', def: [], firstChapterIdx: 0, ...over };
}

describe('mergeCodex', () => {
  it('folds partials sorted by maxIdx ascending, so canonical name is the earliest block\'s name even out-of-order input', () => {
    // 块 B（maxIdx=10）先叫他「玄天真人」且在 aliases 里带出他的旧名「小明」；
    // 块 A（maxIdx=3，更早）叫他「小明」。runPool 产出顺序把块 B 排在数组前面。
    const blockResults: CodexBlockResult[] = [
      {
        maxIdx: 10,
        partial: {
          characters: [char({ name: '玄天真人', aliases: [{ text: '小明', idx: 10 }], firstChapterIdx: 10 })],
          terms: [],
          relations: [],
        },
      },
      {
        maxIdx: 3,
        partial: { characters: [char({ name: '小明', firstChapterIdx: 3 })], terms: [], relations: [] },
      },
    ];
    const merged = mergeCodex(EMPTY_CODEX, blockResults);
    expect(merged.characters).toHaveLength(1);
    expect(merged.characters[0].name).toBe('小明'); // 最早块（maxIdx=3）的字面名，永不被后续块覆盖
    expect(merged.characters[0].firstChapterIdx).toBe(3);
    expect(merged.characters[0].aliases.map((a) => a.text)).toContain('玄天真人'); // 后续块的新称呼进别名
  });

  it('Term.category is first-write-wins across blocks in fold order', () => {
    const blockResults: CodexBlockResult[] = [
      { maxIdx: 1, partial: { characters: [], terms: [term({ name: '青云诀', category: '功法', def: [{ text: '入门吐纳法', idx: 1 }], firstChapterIdx: 1 })], relations: [] } },
      { maxIdx: 9, partial: { characters: [], terms: [term({ name: '青云诀', category: '境界', def: [{ text: '实为仙法', idx: 9 }], firstChapterIdx: 9 })], relations: [] } },
    ];
    const merged = mergeCodex(EMPTY_CODEX, blockResults);
    expect(merged.terms[0].category).toBe('功法'); // 不被后块的「境界」改判
    expect(merged.terms[0].def.map((d) => d.text)).toEqual(['入门吐纳法', '实为仙法']); // 版本化累加
  });

  it('Relation dedup key includes kind: an earlier relation of a different kind is not silently overwritten', () => {
    const blockResults: CodexBlockResult[] = [
      { maxIdx: 2, partial: { characters: [], terms: [], relations: [{ from: '甲', to: '乙', kind: '结盟', idx: 2 }] } },
      { maxIdx: 8, partial: { characters: [], terms: [], relations: [{ from: '甲', to: '乙', kind: '结怨', idx: 8 }] } },
    ];
    const merged = mergeCodex(EMPTY_CODEX, blockResults);
    expect(merged.relations).toHaveLength(2);
    expect(merged.relations.map((r) => r.kind).sort()).toEqual(['结怨', '结盟']);
  });

  it('extends an already-persisted existing Codex rather than resetting it', () => {
    const existing = mergeCodex(EMPTY_CODEX, [
      { maxIdx: 1, partial: { characters: [char({ name: '老王', firstChapterIdx: 1 })], terms: [], relations: [] } },
    ]);
    const merged = mergeCodex(existing, [
      { maxIdx: 5, partial: { characters: [char({ name: '小李', firstChapterIdx: 5 })], terms: [], relations: [] } },
    ]);
    expect(merged.characters.map((c) => c.name).sort()).toEqual(['小李', '老王']);
  });
});

describe('mergeCodex — containment near-dup guard', () => {
  it('CRITICAL: when a longer fragment subsumes an earlier shorter one, the surviving text keeps its OWN idx — never the earlier (shorter) fragment\'s idx, never the minimum of the two', () => {
    const blockResults: CodexBlockResult[] = [
      { maxIdx: 10, partial: { characters: [char({ name: '林某', identity: [{ text: '出身贫寒的少年', idx: 10 }], firstChapterIdx: 10 })], terms: [], relations: [] } },
      { maxIdx: 200, partial: { characters: [char({ name: '林某', identity: [{ text: '出身贫寒的少年，后来弑父夺得魔教教主之位', idx: 200 }], firstChapterIdx: 10 })], terms: [], relations: [] } },
    ];
    const merged = mergeCodex(EMPTY_CODEX, blockResults);
    const identity = merged.characters[0].identity;
    // 只应存活一条（长文本吸收短文本），且必须带长文本自身的 idx=200，不能是 10，也不能是二者的 min。
    expect(identity).toHaveLength(1);
    expect(identity[0]).toEqual({ text: '出身贫寒的少年，后来弑父夺得魔教教主之位', idx: 200 });
  });

  it('distinct-but-similar fragments (neither is a substring of the other) both survive', () => {
    const blockResults: CodexBlockResult[] = [
      { maxIdx: 5, partial: { characters: [char({ name: '林某', identity: [{ text: '出身贫寒', idx: 5 }], firstChapterIdx: 5 })], terms: [], relations: [] } },
      { maxIdx: 30, partial: { characters: [char({ name: '林某', identity: [{ text: '自幼失怙', idx: 30 }], firstChapterIdx: 5 })], terms: [], relations: [] } },
    ];
    const merged = mergeCodex(EMPTY_CODEX, blockResults);
    expect(merged.characters[0].identity.map((i) => i.text).sort()).toEqual(['出身贫寒', '自幼失怙']);
  });

  it('a fragment identical after normalization (whitespace/trailing punctuation only) still collapses to one, keeping the longer/later idx', () => {
    const blockResults: CodexBlockResult[] = [
      { maxIdx: 3, partial: { characters: [char({ name: '林某', identity: [{ text: '出身贫寒。', idx: 3 }], firstChapterIdx: 3 })], terms: [], relations: [] } },
      { maxIdx: 7, partial: { characters: [char({ name: '林某', identity: [{ text: '出身贫寒', idx: 7 }], firstChapterIdx: 3 })], terms: [], relations: [] } },
    ];
    const merged = mergeCodex(EMPTY_CODEX, blockResults);
    expect(merged.characters[0].identity).toHaveLength(1);
  });

  it('an incoming fragment that subsumes TWO separate existing fragments replaces both with a single entry carrying its own idx', () => {
    const blockResults: CodexBlockResult[] = [
      { maxIdx: 5, partial: { characters: [char({ name: '林某', identity: [{ text: '出身贫寒', idx: 5 }], firstChapterIdx: 5 })], terms: [], relations: [] } },
      { maxIdx: 30, partial: { characters: [char({ name: '林某', identity: [{ text: '自幼失怙', idx: 30 }], firstChapterIdx: 5 })], terms: [], relations: [] } },
      { maxIdx: 88, partial: { characters: [char({ name: '林某', identity: [{ text: '出身贫寒，自幼失怙，后拜入青云门', idx: 88 }], firstChapterIdx: 5 })], terms: [], relations: [] } },
    ];
    const merged = mergeCodex(EMPTY_CODEX, blockResults);
    const identity = merged.characters[0].identity;
    // 只应存活一条：新碎片自身，带自己的 idx=88；两条被吸收的旧碎片都不应残留。
    expect(identity).toHaveLength(1);
    expect(identity[0]).toEqual({ text: '出身贫寒，自幼失怙，后拜入青云门', idx: 88 });
    expect(identity.map((i) => i.text)).not.toContain('出身贫寒');
    expect(identity.map((i) => i.text)).not.toContain('自幼失怙');
  });

  it('trailing punctuation preceded by whitespace still normalizes to match the punctuation-free form', () => {
    const blockResults: CodexBlockResult[] = [
      { maxIdx: 3, partial: { characters: [char({ name: '林某', identity: [{ text: '出身贫寒 。', idx: 3 }], firstChapterIdx: 3 })], terms: [], relations: [] } },
      { maxIdx: 7, partial: { characters: [char({ name: '林某', identity: [{ text: '出身贫寒', idx: 7 }], firstChapterIdx: 3 })], terms: [], relations: [] } },
    ];
    const merged = mergeCodex(EMPTY_CODEX, blockResults);
    expect(merged.characters[0].identity).toHaveLength(1);
  });
});

// 2026-12-30：整理改成「批内连续做完的块先存」。中途停下再接着来 = 先合前几块、存档、
// 读回来再合后几块。这里证明分两次合并和一次合并结果一样（经过 JSON 存档来回也一样）。
describe('mergeCodex — 分批合并与一次合并等价', () => {
  const blocks: CodexBlockResult[] = [
    {
      maxIdx: 14,
      partial: {
        characters: [
          char({ name: '小明', identity: [{ text: '山村少年', idx: 14 }], firstChapterIdx: 14 }),
          char({ name: '老张', groups: [{ name: '青云宗', idx: 14 }], firstChapterIdx: 14 }),
        ],
        terms: [term({ name: '青云诀', category: '功法', def: [{ text: '入门吐纳法', idx: 14 }], firstChapterIdx: 14 })],
        relations: [{ from: '小明', to: '老张', kind: '师徒', idx: 14 }],
      },
    },
    {
      maxIdx: 29,
      partial: {
        characters: [
          char({ name: '玄天真人', aliases: [{ text: '小明', idx: 29 }], identity: [{ text: '青云宗弟子', idx: 29 }], firstChapterIdx: 29 }),
          char({ name: '阿岚', firstChapterIdx: 29, events: [{ text: '下山', idx: 29 }] }),
        ],
        terms: [term({ name: '青云诀', category: '境界', def: [{ text: '实为仙法', idx: 29 }], firstChapterIdx: 29 })],
        relations: [{ from: '阿岚', to: '小明', kind: '同门', idx: 29 }],
      },
    },
    {
      maxIdx: 44,
      partial: {
        characters: [char({ name: '老张', identity: [{ text: '宗门长老', idx: 44 }], firstChapterIdx: 44 })],
        terms: [term({ name: '灵石', category: '物品', def: [{ text: '修炼用的石头', idx: 44 }], firstChapterIdx: 44 })],
        relations: [
          { from: '小明', to: '老张', kind: '师徒', idx: 44 }, // 重复的关系不该多出一条
          { from: '老张', to: '阿岚', kind: '师徒', idx: 44 },
        ],
      },
    },
    {
      maxIdx: 59,
      partial: {
        characters: [char({ name: '阿岚', identity: [{ text: '剑修', idx: 59 }], firstChapterIdx: 59 })],
        terms: [],
        relations: [{ from: '阿岚', to: '老张', kind: '反目', idx: 59 }],
      },
    },
  ];
  const viaStorage = <T,>(v: T): T => JSON.parse(JSON.stringify(v)) as T;

  it.each([1, 2, 3])('前 %i 块先合并存档，剩下的再合并 = 四块一次合并', (cut) => {
    const once = mergeCodex(EMPTY_CODEX, blocks);
    const first = viaStorage(mergeCodex(EMPTY_CODEX, blocks.slice(0, cut)));
    const twice = mergeCodex(first, blocks.slice(cut));
    expect(viaStorage(twice)).toEqual(viaStorage(once));
  });

  it('在已有图鉴上也一样（接着上一批往后整理）', () => {
    const base = mergeCodex(EMPTY_CODEX, blocks.slice(0, 1));
    const once = mergeCodex(base, blocks.slice(1));
    const twice = mergeCodex(mergeCodex(base, blocks.slice(1, 3)), blocks.slice(3));
    expect(twice).toEqual(once);
  });
});

// 2026-12-30 认人规则重写。下面的名字都是两本长篇（无职、凡人）审计里真翻车的例子，
// 见 docs/reports/2026-12-30-codex-merge-rules.md。
describe('mergeCodex — 认人规则（审计翻车实例）', () => {
  const block = (maxIdx: number, characters: Character[], relations: { from: string; to: string; kind: string }[] = []): CodexBlockResult => ({
    maxIdx,
    partial: {
      characters: characters.map((c) => ({ ...c, firstChapterIdx: c.firstChapterIdx || maxIdx })),
      terms: [],
      relations: relations.map((r) => ({ ...r, idx: maxIdx })),
    },
  });
  const al = (idx: number, ...texts: string[]) => texts.map((text) => ({ text, idx }));
  const names = (codex: { characters: Character[] }) => codex.characters.map((c) => c.name);
  const who = (codex: { characters: Character[] }, name: string): Character => {
    const c = codex.characters.find((x) => x.name === name);
    if (!c) throw new Error(`人物表里没有「${name}」`);
    return c;
  };
  const aliasesOf = (codex: { characters: Character[] }, name: string) => who(codex, name).aliases.map((a) => a.text);

  describe('不再把两个人并成一个', () => {
    it('无职：鲁迪挂了错别名「希露弗」，希露菲不会被并进去，鲁迪的关系还是鲁迪的', () => {
      const merged = mergeCodex(EMPTY_CODEX, [
        block(5, [char({ name: '鲁迪乌斯' }), char({ name: '保罗' })], [{ from: '保罗', to: '鲁迪乌斯', kind: '父子' }]),
        // 索引 20：小结把「希露菲」听成「希露弗」写反了，抽取给鲁迪挂了别名「希露弗」
        block(20, [char({ name: '鲁迪乌斯', aliases: al(20, '希露弗') }), char({ name: '希露菲' })], [{ from: '鲁迪乌斯', to: '希露菲', kind: '朋友' }]),
        // 索引 129：名册回喂，模型给希露菲也带上「希露弗」
        block(129, [char({ name: '希露菲', aliases: al(129, '希露弗', '菲兹') }), char({ name: '鲁迪乌斯', aliases: al(129, '希露弗') })], [{ from: '鲁迪乌斯', to: '希露菲', kind: '夫妻' }]),
      ]);
      expect(names(merged).sort()).toEqual(['保罗', '希露菲', '鲁迪乌斯']);
      expect(aliasesOf(merged, '鲁迪乌斯')).not.toContain('希露弗'); // 和别人名字只差一个字，不收
      expect(aliasesOf(merged, '希露菲')).toEqual(['菲兹']);
      expect(merged.relations).toEqual([
        { from: '保罗', to: '鲁迪乌斯', kind: '父子', idx: 5 },
        { from: '鲁迪乌斯', to: '希露菲', kind: '朋友', idx: 20 },
        { from: '鲁迪乌斯', to: '希露菲', kind: '夫妻', idx: 129 },
      ]);
    });

    it('「希露弗」先挂上了、希露菲后出场：希露菲另立一条；已有的别名不因为只差一个字被删（复审 S4）', () => {
      const merged = mergeCodex(EMPTY_CODEX, [
        block(20, [char({ name: '鲁迪乌斯', aliases: al(20, '希露弗', '鲁迪') })]),
        block(25, [char({ name: '希露菲', identity: al(25, '白发少女') })]),
      ]);
      expect(names(merged)).toEqual(['鲁迪乌斯', '希露菲']);
      expect(who(merged, '鲁迪乌斯').identity).toEqual([]);
      // 已知代价：这个错别名留在鲁迪身上了（以前会被删）。删它的那条规则分不清「错别名」和下面那条的「正确别名」。
      expect(aliasesOf(merged, '鲁迪乌斯')).toEqual(['希露弗', '鲁迪']);
    });

    it('复审 S4：新人「希露弗」进表，不删希露菲叶特的正确别名「希露菲」；之后单叫「希露菲」的还对得上人', () => {
      const merged = mergeCodex(EMPTY_CODEX, [
        block(10, [char({ name: '希露菲叶特', aliases: al(10, '希露菲') })]),
        block(40, [char({ name: '希露弗' })]), // 读错的名字，另立一条
        block(60, [char({ name: '希露菲', identity: al(60, '魔法大学学生') })]),
      ]);
      expect(names(merged)).toEqual(['希露菲叶特', '希露弗']);
      expect(aliasesOf(merged, '希露菲叶特')).toEqual(['希露菲']);
      expect(who(merged, '希露菲叶特').identity).toEqual(al(60, '魔法大学学生'));
    });

    it('复审 S4：同辈名字只差一个字（王卓文 / 王卓武），新人进表不删别人的别名；完全同名的别名照旧拿掉', () => {
      const merged = mergeCodex(EMPTY_CODEX, [
        block(10, [char({ name: '王家大少', aliases: al(10, '王卓文', '卓文哥') })]),
        block(20, [char({ name: '王卓武' })]),
      ]);
      expect(names(merged)).toEqual(['王家大少', '王卓武']);
      expect(aliasesOf(merged, '王家大少')).toEqual(['王卓文', '卓文哥']);
      // 同一块里把「王家大少」和「卓文哥」分开列成两个人：「卓文哥」另立一条，成了他的正式名字，从王家大少身上拿掉
      const split = mergeCodex(merged, [block(30, [char({ name: '王家大少' }), char({ name: '卓文哥' })])]);
      expect(names(split)).toEqual(['王家大少', '王卓武', '卓文哥']);
      expect(aliasesOf(split, '王家大少')).toEqual(['王卓文']);
    });

    it('复审 S3：「水神·伊佐露缇」不并进只叫「水神」的人（称号会换人当）；反过来也不并', () => {
      const merged = mergeCodex(EMPTY_CODEX, [
        block(50, [char({ name: '水神', identity: al(50, '列妲，水神流当代宗主') })]),
        block(200, [char({ name: '水神·伊佐露缇', identity: al(200, '新任水神') })]),
      ]);
      expect(names(merged)).toEqual(['水神', '水神·伊佐露缇']);
      expect(aliasesOf(merged, '水神')).toEqual([]);
      expect(who(merged, '水神').identity).toEqual(al(50, '列妲，水神流当代宗主'));

      const reversed = mergeCodex(EMPTY_CODEX, [
        block(50, [char({ name: '剑王·基列奴' })]),
        block(200, [char({ name: '剑王', identity: al(200, '另一位剑王') })]),
      ]);
      expect(names(reversed)).toEqual(['剑王·基列奴', '剑王']);
    });

    it('复审 S3 没误伤：普通译名的全名和第一段照样接上', () => {
      const merged = mergeCodex(EMPTY_CODEX, [
        block(5, [char({ name: '保罗' })]),
        block(9, [char({ name: '保罗·格雷拉特', identity: al(9, '剑士') })]),
        block(12, [char({ name: '伊佐露缇·克鲁埃尔' })]),
        block(15, [char({ name: '伊佐露缇', identity: al(15, '水神流剑士') })]),
      ]);
      expect(names(merged)).toEqual(['保罗', '伊佐露缇·克鲁埃尔']);
      expect(who(merged, '保罗').identity).toEqual(al(9, '剑士'));
      expect(who(merged, '伊佐露缇·克鲁埃尔').identity).toEqual(al(15, '水神流剑士'));
    });

    it('同一对人、同一个亲属词只留最早那条（说明换了写法、方向写反都不算新的）；亲属词不同的照旧各留一条', () => {
      const rel = (maxIdx: number, relations: { from: string; to: string; kind: string; note?: string }[]): CodexBlockResult => ({
        maxIdx,
        partial: { characters: [], terms: [], relations: relations.map((r) => ({ ...r, idx: maxIdx })) },
      });
      const merged = mergeCodex(EMPTY_CODEX, [
        block(10, [char({ name: '菲利普' }), char({ name: '艾伦' }), char({ name: '詹姆士' })]),
        rel(15, [{ from: '菲利普', to: '艾伦', kind: '亲属', note: '生父' }, { from: '詹姆士', to: '艾伦', kind: '亲属', note: '养父' }]),
        rel(39, [{ from: '菲利普', to: '艾伦', kind: '亲属', note: '父子' }, { from: '詹姆士', to: '艾伦', kind: '亲属', note: '养父子' }]),
        rel(87, [{ from: '菲利普', to: '艾伦', kind: '亲属', note: '父子，表面不认亲' }]),
        rel(119, [{ from: '艾伦', to: '菲利普', kind: '亲属', note: '父子，关系疏远' }]),
        rel(151, [{ from: '艾伦', to: '菲利普', kind: '亲属', note: '父子' }]),
        rel(215, [{ from: '艾伦', to: '菲利普', kind: '亲属', note: '养父子' }]),
        rel(239, [{ from: '詹姆士', to: '艾伦', kind: '亲属', note: '称其为儿子' }]),
        rel(303, [{ from: '詹姆士', to: '艾伦', kind: '亲属', note: '兄弟' }]),
      ]);
      expect(merged.relations).toEqual([
        // 第 119 块把方向写反了（艾伦 → 菲利普：父子）：不另存一条，在留下的这条上记一笔，背景据此不写这一对
        { from: '菲利普', to: '艾伦', kind: '亲属', note: '生父', idx: 15, flippedAt: 119 },
        { from: '詹姆士', to: '艾伦', kind: '亲属', note: '养父', idx: 15 },
        { from: '艾伦', to: '菲利普', kind: '亲属', note: '养父子', idx: 215 }, // 亲属词不同：留着（B2）
        { from: '詹姆士', to: '艾伦', kind: '亲属', note: '称其为儿子', idx: 239 }, // 归不了的原样留
        { from: '詹姆士', to: '艾伦', kind: '亲属', note: '兄弟', idx: 303 },
      ]);
    });

    it('旧图鉴里已经存下的重复亲属，接着合并时一并收掉；分几次合并和一次合并结果一样', () => {
      const rel = (maxIdx: number, relations: { from: string; to: string; kind: string; note?: string }[]): CodexBlockResult => ({
        maxIdx,
        partial: { characters: [], terms: [], relations: relations.map((r) => ({ ...r, idx: maxIdx })) },
      });
      const old: Codex = {
        characters: [char({ name: '希尔达' }), char({ name: '艾伦' })],
        terms: [],
        relations: [
          { from: '希尔达', to: '艾伦', kind: '亲属', note: '生母', idx: 15 },
          { from: '希尔达', to: '艾伦', kind: '亲属', note: '母子', idx: 111 },
          { from: '希尔达', to: '艾伦', kind: '亲属', note: '母子（尚未相认）', idx: 143 },
          { from: '希尔达', to: '艾伦', kind: '朋友', idx: 150 },
          { from: '艾伦', to: '希尔达', kind: '朋友', idx: 160 }, // 别的关系照旧按方向分，不动
        ],
      };
      const next = rel(191, [{ from: '希尔达', to: '艾伦', kind: '亲属', note: '母子，希尔达不相认' }]);
      const merged = mergeCodex(old, [next]);
      expect(merged.relations).toEqual([
        { from: '希尔达', to: '艾伦', kind: '亲属', note: '生母', idx: 15 },
        { from: '希尔达', to: '艾伦', kind: '朋友', idx: 150 },
        { from: '艾伦', to: '希尔达', kind: '朋友', idx: 160 },
      ]);
      expect(mergeCodex(mergeCodex(old, []), [next])).toEqual(merged);
      // 方向相反的那条记在留下的那条上；记过之后再存、再合，这一笔不丢
      const flipped = mergeCodex(merged, [rel(215, [{ from: '艾伦', to: '希尔达', kind: '亲属', note: '母子，刚相认' }])]);
      expect(flipped.relations[0]).toEqual({ from: '希尔达', to: '艾伦', kind: '亲属', note: '生母', idx: 15, flippedAt: 215 });
      expect(mergeCodex(flipped, [next]).relations).toEqual(flipped.relations);
      // 记的是最早那次：后面再写反一次不往后挪
      const again = mergeCodex(flipped, [rel(300, [{ from: '艾伦', to: '希尔达', kind: '亲属', note: '母子' }])]);
      expect(again.relations[0].flippedAt).toBe(215);
      // 旧图鉴里正反各存着一条：收成一条，记下反的那条的章号
      const bothWays: Codex = {
        ...old,
        relations: [old.relations[0], { from: '艾伦', to: '希尔达', kind: '亲属', note: '母子，关系疏远', idx: 119 }],
      };
      expect(mergeCodex(bothWays, []).relations).toEqual([
        { from: '希尔达', to: '艾伦', kind: '亲属', note: '生母', idx: 15, flippedAt: 119 },
      ]);
      expect(old.relations).toHaveLength(5); // 不改传进来的图鉴
    });

    it('复审 B2：同一对人的「亲属」说明不同，两条都留下，后来对的不会被最早那条顶掉；别的关系照旧只留第一条', () => {
      const rel = (maxIdx: number, relations: { from: string; to: string; kind: string; note?: string }[]): CodexBlockResult => ({
        maxIdx,
        partial: { characters: [], terms: [], relations: relations.map((r) => ({ ...r, idx: maxIdx })) },
      });
      const merged = mergeCodex(EMPTY_CODEX, [
        block(20, [char({ name: '艾伦' }), char({ name: '艾莉丝' })]),
        rel(29, [{ from: '艾伦', to: '艾莉丝', kind: '亲属', note: '父女' }, { from: '艾伦', to: '艾莉丝', kind: '朋友', note: '青梅竹马' }]),
        rel(60, [{ from: '艾伦', to: '艾莉丝', kind: '亲属', note: '兄妹' }, { from: '艾伦', to: '艾莉丝', kind: '朋友', note: '同窗' }]),
        rel(90, [{ from: '艾伦', to: '艾莉丝', kind: '亲属', note: '兄妹' }, { from: '艾伦', to: '艾莉丝', kind: '亲属' }]),
      ]);
      expect(merged.relations).toEqual([
        { from: '艾伦', to: '艾莉丝', kind: '亲属', note: '父女', idx: 29 },
        { from: '艾伦', to: '艾莉丝', kind: '朋友', note: '青梅竹马', idx: 29 },
        { from: '艾伦', to: '艾莉丝', kind: '亲属', note: '兄妹', idx: 60 },
        { from: '艾伦', to: '艾莉丝', kind: '亲属', idx: 90 },
      ]);
    });

    it('无职：艾莉丝被安上希露菲的外貌「白发少女」，不会并进希露菲', () => {
      const merged = mergeCodex(EMPTY_CODEX, [
        block(30, [char({ name: '希露菲', aliases: al(30, '白发少女') }), char({ name: '艾莉丝' })]),
        block(273, [char({ name: '艾莉丝', aliases: al(273, '白发少女', '红发狂犬', '艾莉丝大小姐'), identity: al(273, '小道场首席') })]),
      ]);
      expect(names(merged)).toEqual(['希露菲', '艾莉丝']);
      expect(aliasesOf(merged, '希露菲')).toEqual([]); // 外貌描写不进别名
      expect(aliasesOf(merged, '艾莉丝')).toEqual(['红发狂犬', '艾莉丝大小姐']);

      const wordy = mergeCodex(EMPTY_CODEX, [
        block(3, [char({ name: '洛琪希', aliases: al(3, '蓝发魔族小个子少女', '蓝妈妈', '家庭教师的老师', '老师') })]),
      ]);
      expect(aliasesOf(wordy, '洛琪希')).toEqual(['蓝妈妈']);
      expect(who(merged, '希露菲').identity).toEqual([]);
    });

    it('无职：艾莉丝和艾伦共用绰号「小首席」——同一块里都要的谁也不给，分两块的先到先得，都不并人', () => {
      const sameBlock = mergeCodex(EMPTY_CODEX, [
        block(10, [char({ name: '艾伦' }), char({ name: '艾莉丝' })]),
        block(60, [char({ name: '艾伦', aliases: al(60, '小首席') }), char({ name: '艾莉丝', aliases: al(60, '小首席') })]),
      ]);
      expect(names(sameBlock)).toEqual(['艾伦', '艾莉丝']);
      expect(aliasesOf(sameBlock, '艾伦')).toEqual([]);
      expect(aliasesOf(sameBlock, '艾莉丝')).toEqual([]);

      const twoBlocks = mergeCodex(EMPTY_CODEX, [
        block(60, [char({ name: '艾伦', aliases: al(60, '小首席') })]),
        block(75, [char({ name: '艾莉丝', aliases: al(75, '小首席', '艾莉丝·伯雷亚斯·格雷拉特') })]),
      ]);
      expect(names(twoBlocks)).toEqual(['艾伦', '艾莉丝']);
      expect(aliasesOf(twoBlocks, '艾伦')).toEqual(['小首席']);
      expect(aliasesOf(twoBlocks, '艾莉丝')).toEqual(['艾莉丝·伯雷亚斯·格雷拉特']);
    });

    it('无职：写信的艾伦别名「我」、米里斯神别名「神」——代词和单字不认人', () => {
      const merged = mergeCodex(EMPTY_CODEX, [
        block(3, [char({ name: '系统', aliases: al(3, '我') }), char({ name: '洛琪希', aliases: al(3, '神', '洛琪希老师') })]),
        block(90, [char({ name: '艾伦', aliases: al(90, '我') }), char({ name: '米里斯神', aliases: al(90, '神') })], [{ from: '艾伦', to: '洛琪希', kind: '通信' }]),
      ]);
      expect(names(merged)).toEqual(['系统', '洛琪希', '艾伦', '米里斯神']);
      expect(aliasesOf(merged, '洛琪希')).toEqual(['洛琪希老师']);
      expect(merged.relations).toEqual([{ from: '艾伦', to: '洛琪希', kind: '通信', idx: 90 }]);
    });

    it.each([
      ['北王维德', '北王', '纳库尔贾德'],
      ['第一王子', '第一王子', '大流士'],
      ['猫娘杀手', '猫娘', '女仆猫娘'],
      ['女仆阿里法', '兔耳娘', '兔耳刺客'],
    ])('无职：%s 和已有人物共用别名「%s」，不并进 %s（不做别名对别名）', (incoming, shared, existing) => {
      const merged = mergeCodex(EMPTY_CODEX, [
        block(100, [char({ name: existing, aliases: al(100, shared) })]),
        block(200, [char({ name: incoming, aliases: incoming === shared ? [] : al(200, shared), identity: al(200, `${incoming}的身份`) })]),
      ]);
      expect(names(merged)).toEqual([existing, incoming]);
      expect(who(merged, existing).identity).toEqual([]);
    });

    it('凡人：模型随手输出「韩立, aliases:[曲魂]」，张铁不会并进韩立，墨大夫劫持的还是张铁', () => {
      const merged = mergeCodex(EMPTY_CODEX, [
        block(10, [char({ name: '韩立' }), char({ name: '张铁' }), char({ name: '墨大夫' })], [{ from: '韩立', to: '张铁', kind: '密友' }]),
        block(65, [char({ name: '张铁' }), char({ name: '墨大夫' })], [{ from: '墨大夫', to: '张铁', kind: '劫持并炼成尸人' }]),
        block(101, [char({ name: '韩立', aliases: al(101, '曲魂') })]),
        block(104, [char({ name: '张铁', aliases: al(104, '曲魂') }), char({ name: '韩立' })], [{ from: '韩立', to: '曲魂', kind: '主仆' }]),
        block(110, [char({ name: '曲魂', aliases: al(110, '张铁') })]), // 只在别名里带出张铁
        block(120, [char({ name: '韩立' }), char({ name: '曲魂' })], [{ from: '韩立', to: '曲魂', kind: '驱使' }]),
      ]);
      // 「曲魂」先被韩立占了，张铁收不到；块 110 点名「曲魂 = 张铁」后两边打架，别名从韩立身上拿掉；
      // 块 120 韩立、曲魂分开列，曲魂另立一条。张铁 / 曲魂是拆开了，但谁也没并进韩立。
      expect(names(merged).sort()).toEqual(['墨大夫', '张铁', '曲魂', '韩立']);
      expect(aliasesOf(merged, '张铁')).toEqual([]);
      expect(aliasesOf(merged, '韩立')).toEqual([]);
      expect(who(merged, '韩立').identity).toEqual([]);
      expect(merged.relations).toContainEqual({ from: '墨大夫', to: '张铁', kind: '劫持并炼成尸人', idx: 65 });
      expect(merged.relations).toContainEqual({ from: '韩立', to: '张铁', kind: '密友', idx: 10 });
      expect(merged.relations.filter((r) => r.from === r.to)).toEqual([]); // 没有「韩立 → 韩立」
      expect(merged.relations.filter((r) => r.from === '墨大夫' && r.to === '韩立')).toEqual([]);
    });

    it('凡人：韩立挂着错别名「曲魂」，同一块里韩立和曲魂分开列 → 当两个人，错别名收回', () => {
      const merged = mergeCodex(EMPTY_CODEX, [
        block(101, [char({ name: '韩立', aliases: al(101, '曲魂') })]),
        block(120, [char({ name: '韩立' }), char({ name: '曲魂', identity: al(120, '尸人') })], [{ from: '韩立', to: '曲魂', kind: '驱使' }]),
      ]);
      expect(names(merged)).toEqual(['韩立', '曲魂']);
      expect(aliasesOf(merged, '韩立')).toEqual([]);
      expect(who(merged, '韩立').identity).toEqual([]);
      expect(merged.relations).toEqual([{ from: '韩立', to: '曲魂', kind: '驱使', idx: 120 }]);
    });

    it('凡人：「胖子 / 大哥 / 少女」这类泛称不进别名，后来叫这个的人不会并进来', () => {
      const merged = mergeCodex(EMPTY_CODEX, [
        block(1, [char({ name: '韩立三叔', aliases: al(1, '胖子', '三叔') }), char({ name: '韩铸', aliases: al(1, '大哥', '韩立大哥') })]),
        block(40, [char({ name: '张袖儿', aliases: al(40, '少女', '白衣少女') })]),
        block(99, [char({ name: '胖子', identity: al(99, '王门主的亲信') })], [{ from: '胖子', to: '王门主', kind: '亲信' }]),
        block(150, [char({ name: '大哥', identity: al(150, '劫匪头目') }), char({ name: '少女', identity: al(150, '掩月宗弟子') })]),
      ]);
      expect(names(merged)).toEqual(['韩立三叔', '韩铸', '张袖儿', '胖子', '大哥', '少女']);
      expect(aliasesOf(merged, '韩立三叔')).toEqual([]);
      expect(aliasesOf(merged, '韩铸')).toEqual(['韩立大哥']);
      expect(aliasesOf(merged, '张袖儿')).toEqual([]);
      expect(who(merged, '韩立三叔').identity).toEqual([]);
      expect(who(merged, '张袖儿').identity).toEqual([]);
      expect(merged.relations).toEqual([{ from: '胖子', to: '王门主', kind: '亲信', idx: 99 }]);
    });

    it('先以泛称「少女」登场、后来有了名字：带着「张袖儿」来的归张袖儿，不掉回泛称条目', () => {
      const merged = mergeCodex(EMPTY_CODEX, [
        block(30, [char({ name: '少女', identity: al(30, '山中偶遇') })]),
        block(40, [char({ name: '张袖儿', aliases: al(40, '少女') })]),
        block(50, [char({ name: '少女', aliases: al(50, '张袖儿'), identity: al(50, '张家小姐') })]),
      ]);
      expect(names(merged)).toEqual(['少女', '张袖儿']);
      expect(who(merged, '张袖儿').identity).toEqual([{ text: '张家小姐', idx: 50 }]);
      expect(aliasesOf(merged, '张袖儿')).toEqual([]);
    });

    it('旧图鉴里已经存下的泛称别名不再当钥匙', () => {
      const legacy = { characters: [char({ name: '韩立三叔', aliases: al(1, '胖子') })], terms: [], relations: [] };
      const merged = mergeCodex(legacy, [block(99, [char({ name: '胖子' })], [{ from: '胖子', to: '王门主', kind: '亲信' }])]);
      expect(names(merged)).toEqual(['韩立三叔', '胖子']);
      expect(merged.relations[0].from).toBe('胖子');
    });

    it('别名撞到别人的名字不收；名字完全相同优先于排在前面的人的别名', () => {
      const legacy = {
        characters: [char({ name: '希露菲', aliases: al(129, '鲁迪') }), char({ name: '鲁迪' }), char({ name: '保罗' })],
        terms: [],
        relations: [],
      };
      const merged = mergeCodex(legacy, [
        block(130, [char({ name: '鲁迪', identity: al(130, '魔术师') }), char({ name: '保罗', aliases: al(130, '希露菲') })]),
      ]);
      expect(who(merged, '鲁迪').identity).toEqual([{ text: '魔术师', idx: 130 }]);
      expect(who(merged, '希露菲').identity).toEqual([]);
      expect(aliasesOf(merged, '保罗')).toEqual([]);
    });
  });

  describe('不再把一个人拆成几条', () => {
    it('「鲁迪」是「鲁迪乌斯·格雷拉特」的子串：别名留得住，后面单叫「鲁迪」的还是他', () => {
      const merged = mergeCodex(EMPTY_CODEX, [
        block(2, [char({ name: '鲁迪乌斯' })]),
        block(9, [char({ name: '鲁迪乌斯', aliases: al(9, '鲁迪乌斯·格雷拉特', '鲁迪') })]),
        block(15, [char({ name: '鲁迪乌斯', aliases: al(15, '鲁迪', '鲁迪乌斯·格雷拉特') })]),
        block(40, [char({ name: '鲁迪', identity: al(40, '魔术师') })], [{ from: '保罗', to: '鲁迪', kind: '父子' }]),
        block(60, [char({ name: '鲁迪乌斯·格雷拉特', identity: al(60, '格雷拉特家长子') })]),
      ]);
      expect(names(merged)).toEqual(['鲁迪乌斯']);
      expect(aliasesOf(merged, '鲁迪乌斯')).toEqual(['鲁迪乌斯·格雷拉特', '鲁迪']); // 完全相同才去重
      expect(who(merged, '鲁迪乌斯').identity.map((i) => i.text)).toEqual(['魔术师', '格雷拉特家长子']);
      expect(merged.relations).toEqual([{ from: '保罗', to: '鲁迪乌斯', kind: '父子', idx: 40 }]);
    });

    it('错别名「艾伦·艾伦·伯雷亚斯·格雷拉特」不再吃掉正确的全名，用全名写的关系对得到主角', () => {
      const merged = mergeCodex(EMPTY_CODEX, [
        block(39, [char({ name: '艾伦', aliases: al(39, '艾伦·伯雷亚斯·格雷拉特') })]),
        block(80, [char({ name: '艾伦', aliases: al(80, '艾伦·艾伦·伯雷亚斯·格雷拉特') })]),
        block(300, [char({ name: '晖尔因' })], [{ from: '艾伦·伯雷亚斯·格雷拉特', to: '晖尔因', kind: '击杀' }]),
      ]);
      expect(aliasesOf(merged, '艾伦')).toEqual(['艾伦·伯雷亚斯·格雷拉特', '艾伦·艾伦·伯雷亚斯·格雷拉特']);
      expect(merged.relations).toEqual([{ from: '艾伦', to: '晖尔因', kind: '击杀', idx: 300 }]);
    });

    it('头几十章各块各起各的名：「保罗」和「保罗·格雷拉特」、「列妲·莉亚」和「列妲」接成一条', () => {
      const merged = mergeCodex(EMPTY_CODEX, [
        block(7, [char({ name: '保罗·格雷拉特', identity: al(7, '剑士') }), char({ name: '列妲' })]),
        block(9, [char({ name: '保罗', identity: al(9, '鲁迪之父') })], [{ from: '保罗', to: '鲁迪乌斯', kind: '父子' }]),
        block(31, [char({ name: '列妲·莉亚', identity: al(31, '水神') })]),
        block(60, [char({ name: '保罗·诺托斯·格雷拉特' })]),
      ]);
      expect(names(merged)).toEqual(['保罗·格雷拉特', '列妲']);
      expect(aliasesOf(merged, '保罗·格雷拉特')).toEqual(['保罗', '保罗·诺托斯·格雷拉特']);
      expect(aliasesOf(merged, '列妲')).toEqual(['列妲·莉亚']);
      expect(who(merged, '保罗·格雷拉特').identity.map((i) => i.text)).toEqual(['剑士', '鲁迪之父']);
      expect(merged.relations).toEqual([{ from: '保罗·格雷拉特', to: '鲁迪乌斯', kind: '父子', idx: 9 }]);
    });

    it('全名只看第一段：同姓的不并；两个全名同一个名、或同一块里分开列的，拿不准就不并', () => {
      const merged = mergeCodex(EMPTY_CODEX, [
        block(5, [char({ name: '艾伦·伯雷亚斯·格雷拉特' }), char({ name: '艾莉丝·伯雷亚斯·格雷拉特' })]),
        block(9, [char({ name: '格雷拉特' }), char({ name: '伯雷亚斯·格雷拉特' })]),
        block(20, [char({ name: '詹姆士·甲' }), char({ name: '詹姆士·乙' })]),
        block(30, [char({ name: '詹姆士' })]),
        block(40, [char({ name: '艾莉丝' }), char({ name: '艾莉丝·伯雷亚斯·格雷拉特' })]),
      ]);
      expect(names(merged)).toEqual([
        '艾伦·伯雷亚斯·格雷拉特', '艾莉丝·伯雷亚斯·格雷拉特', '格雷拉特', '伯雷亚斯·格雷拉特', '詹姆士·甲', '詹姆士·乙', '詹姆士', '艾莉丝',
      ]);
    });

    it('身份、经历仍然「互为子串留长的」——只有别名改了', () => {
      const merged = mergeCodex(EMPTY_CODEX, [
        block(5, [char({ name: '保罗', identity: al(5, '剑士'), events: al(5, '离家') })]),
        block(9, [char({ name: '保罗', identity: al(9, '剑士，原为贵族'), events: al(9, '离家出走当冒险者') })]),
      ]);
      expect(who(merged, '保罗').identity).toEqual([{ text: '剑士，原为贵族', idx: 9 }]);
      expect(who(merged, '保罗').events).toEqual([{ text: '离家出走当冒险者', idx: 9 }]);
    });
  });

  describe('关系：只给对不上人的重新认，已经对上的不动', () => {
    it('一次错并不回头改写以前的关系', () => {
      // 旧图鉴：以前的关系端点都是正式名字。后来希露菲多了个别名「鲁迪」（旧数据里的错并），
      // 以前写给「鲁迪」这个人的关系不许被改成希露菲。
      const legacy = {
        characters: [char({ name: '希露菲', aliases: al(129, '鲁迪酱') }), char({ name: '鲁迪' }), char({ name: '保罗' })],
        terms: [],
        relations: [{ from: '保罗', to: '鲁迪', kind: '父子', idx: 5 }],
      };
      const merged = mergeCodex(legacy, [block(200, [char({ name: '希露菲', aliases: al(200, '鲁迪') })])]);
      expect(merged.relations).toEqual([{ from: '保罗', to: '鲁迪', kind: '父子', idx: 5 }]);
      expect(aliasesOf(merged, '希露菲')).toEqual(['鲁迪酱']);
    });

    it('关系里先用了绰号，绰号后来才挂到人身上：悬着的那条接上，和已有的重复就不多出一条', () => {
      const merged = mergeCodex(EMPTY_CODEX, [
        block(10, [char({ name: '艾莉丝' }), char({ name: '基列奴' })], [
          { from: '基列奴', to: '红发狂犬', kind: '师徒' },
          { from: '基列奴', to: '剑之圣地', kind: '出身' }, // 人 → 势力：一直悬着，不许乱认
        ]),
        block(30, [char({ name: '艾莉丝', aliases: al(30, '红发狂犬') })], [{ from: '基列奴', to: '艾莉丝', kind: '师徒' }]),
      ]);
      expect(merged.relations).toEqual([
        { from: '基列奴', to: '艾莉丝', kind: '师徒', idx: 10 },
        { from: '基列奴', to: '剑之圣地', kind: '出身', idx: 10 },
      ]);
    });

    it('自己对自己的关系不收；对完人会变成自环的保留原来的写法', () => {
      const merged = mergeCodex(EMPTY_CODEX, [
        block(10, [char({ name: '韩立', aliases: al(10, '韩师弟') })], [
          { from: '韩立', to: '韩立', kind: '密友' },
          { from: '韩立', to: '韩师弟', kind: '同门' },
        ]),
      ]);
      expect(merged.relations).toEqual([{ from: '韩立', to: '韩师弟', kind: '同门', idx: 10 }]);
    });

    it('同一对人的旧关系不被后来的同类关系顶掉（不做「只留最新」）', () => {
      const merged = mergeCodex(EMPTY_CODEX, [
        block(20, [char({ name: '墨大夫' }), char({ name: '韩立' })], [{ from: '墨大夫', to: '韩立', kind: '师徒（表面师徒，暗中图谋夺舍）' }]),
        block(60, [], [{ from: '墨大夫', to: '韩立', kind: '师徒' }, { from: '墨大夫', to: '韩立', kind: '师徒（关门弟子）' }]),
      ]);
      expect(merged.relations.map((r) => r.kind)).toEqual(['师徒（表面师徒，暗中图谋夺舍）', '师徒', '师徒（关门弟子）']);
    });
  });

  it('分批合并 = 一次合并（带别名争抢、泛称、悬空关系的一组块）', () => {
    const blocks: CodexBlockResult[] = [
      block(10, [char({ name: '韩立', aliases: al(10, '韩师弟') }), char({ name: '张铁' })], [{ from: '厉师兄', to: '韩立', kind: '同门' }]),
      block(20, [char({ name: '厉飞雨', aliases: al(20, '厉师兄', '师兄') }), char({ name: '韩立', aliases: al(20, '曲魂') })]),
      block(30, [char({ name: '曲魂', aliases: al(30, '张铁') }), char({ name: '厉师兄' })], [{ from: '韩立', to: '曲魂', kind: '驱使' }]),
      block(40, [char({ name: '韩立' }), char({ name: '曲魂' })], [{ from: '曲魂', to: '韩立', kind: '主仆' }]),
    ];
    const once = mergeCodex(EMPTY_CODEX, blocks);
    for (const cut of [1, 2, 3]) {
      const first = JSON.parse(JSON.stringify(mergeCodex(EMPTY_CODEX, blocks.slice(0, cut))));
      expect(JSON.parse(JSON.stringify(mergeCodex(first, blocks.slice(cut))))).toEqual(JSON.parse(JSON.stringify(once)));
    }
    expect(once.characters.map((c) => c.name)).toEqual(['韩立', '张铁', '厉飞雨', '曲魂']);
    expect(once.characters[2].aliases.map((a) => a.text)).toEqual(['厉师兄']); // 「师兄」是泛称，不收
    expect(once.relations[0]).toEqual({ from: '厉飞雨', to: '韩立', kind: '同门', idx: 10 }); // 悬着的接上了
  });
});

describe('mergeCodex — 上下级 / 主仆 / 师徒两个方向都有的只留最早那条', () => {
  const blockOf = (maxIdx: number, relations: { from: string; to: string; kind: string; note?: string }[]): CodexBlockResult => ({
    maxIdx,
    partial: {
      characters: [char({ name: '魏虎', firstChapterIdx: maxIdx }), char({ name: '吕坤平', firstChapterIdx: maxIdx })],
      terms: [],
      relations: relations.map((r) => ({ ...r, idx: maxIdx })),
    },
  });

  it('后面的块把同一对人反着又写了一遍：不收；别的 kind 照旧按方向分', () => {
    const merged = mergeCodex(EMPTY_CODEX, [
      blockOf(15, [{ from: '魏虎', to: '吕坤平', kind: '上下级', note: '头领与部将' }, { from: '魏虎', to: '吕坤平', kind: '敌对' }]),
      blockOf(40, [
        { from: '吕坤平', to: '魏虎', kind: '上下级', note: '听他调度' },
        { from: '吕坤平', to: '魏虎', kind: '主仆' },
        { from: '吕坤平', to: '魏虎', kind: '敌对' },
      ]),
      blockOf(60, [{ from: '魏虎', to: '吕坤平', kind: '主仆' }, { from: '魏虎', to: '吕坤平', kind: '师徒' }, { from: '吕坤平', to: '魏虎', kind: '师徒' }]),
    ]);
    expect(merged.relations.map((r) => `${r.from}>${r.to}:${r.kind}@${r.idx}`)).toEqual([
      '魏虎>吕坤平:上下级@15', '魏虎>吕坤平:敌对@15', '吕坤平>魏虎:主仆@40', '吕坤平>魏虎:敌对@40', '魏虎>吕坤平:师徒@60',
    ]);
    expect(merged.relations.every((r) => r.flippedAt === undefined)).toBe(true);
  });

  it('旧图鉴里正反各存了一条的，再合并时收成一条', () => {
    const old: Codex = {
      characters: [char({ name: '魏虎' }), char({ name: '吕坤平' })],
      terms: [],
      relations: [
        { from: '吕坤平', to: '魏虎', kind: '上下级', idx: 8 },
        { from: '魏虎', to: '吕坤平', kind: '上下级', idx: 15 },
      ],
    };
    expect(mergeCodex(old, []).relations).toEqual([{ from: '吕坤平', to: '魏虎', kind: '上下级', idx: 8 }]);
  });
});
