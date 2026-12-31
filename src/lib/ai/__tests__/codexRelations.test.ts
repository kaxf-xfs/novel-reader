import type { Character, Relation } from '../codex';
import { baseKind, buildGroupedRoster, egoNetwork, isTreeKind, neighborRelations, primaryGroup, relationLabel, relationShortLabel, UNGROUPED } from '../codexRelations';

function char(over: Partial<Character>): Character {
  return { name: 'X', aliases: [], identity: [], groups: [], firstChapterIdx: 0, ...over };
}

describe('primaryGroup', () => {
  it('returns the most-recently-revealed group (highest idx)', () => {
    const c = char({ groups: [{ name: '青云门', idx: 5 }, { name: '天魔教', idx: 20 }] });
    expect(primaryGroup(c)).toBe('天魔教');
  });
  it('returns null when a character has no groups', () => {
    expect(primaryGroup(char({}))).toBeNull();
  });
});

describe('isTreeKind', () => {
  it('classifies 师徒/父子/亲缘-style kinds as tree kinds', () => {
    expect(isTreeKind('师徒')).toBe(true);
    expect(isTreeKind('父子')).toBe(true);
    expect(isTreeKind('亲缘')).toBe(true);
  });
  it('classifies everything else (仇敌/结盟/夫妻) as non-tree (chip)', () => {
    expect(isTreeKind('仇敌')).toBe(false);
    expect(isTreeKind('结盟')).toBe(false);
    expect(isTreeKind('夫妻')).toBe(false);
  });
});

describe('buildGroupedRoster', () => {
  it('groups characters by primaryGroup, ungrouped characters fall into UNGROUPED', () => {
    const characters = [
      char({ name: '张三', groups: [{ name: '青云门', idx: 1 }] }),
      char({ name: '李四', groups: [{ name: '青云门', idx: 1 }] }),
      char({ name: '赵六', groups: [] }),
    ];
    const sections = buildGroupedRoster(characters, []);
    const qyGroup = sections.find((s) => s.group === '青云门')!;
    expect(qyGroup.nodes.map((n) => n.name).sort()).toEqual(['张三', '李四']);
    const ungrouped = sections.find((s) => s.group === UNGROUPED)!;
    expect(ungrouped.nodes.map((n) => n.name)).toEqual(['赵六']);
  });

  it('nests a tree-kind relation within the same group as parent/child indentation', () => {
    const characters = [
      char({ name: '张三', groups: [{ name: '青云门', idx: 1 }] }),
      char({ name: '李四', groups: [{ name: '青云门', idx: 1 }] }),
    ];
    const relations: Relation[] = [{ from: '张三', to: '李四', kind: '师徒', idx: 2 }];
    const sections = buildGroupedRoster(characters, relations);
    const qyGroup = sections.find((s) => s.group === '青云门')!;
    const li = qyGroup.nodes.find((n) => n.name === '李四')!;
    expect(li.depth).toBe(1); // 挂在张三下面
    const zhang = qyGroup.nodes.find((n) => n.name === '张三')!;
    expect(zhang.depth).toBe(0); // 根节点
  });

  it('cross-group or non-tree relations become chips, not tree nesting', () => {
    const characters = [
      char({ name: '张三', groups: [{ name: '青云门', idx: 1 }] }),
      char({ name: '赵六', groups: [{ name: '散修', idx: 1 }] }),
    ];
    const relations: Relation[] = [{ from: '张三', to: '赵六', kind: '仇敌', idx: 2 }];
    const sections = buildGroupedRoster(characters, relations);
    const zhang = sections.find((s) => s.group === '青云门')!.nodes.find((n) => n.name === '张三')!;
    expect(zhang.chips).toContainEqual({ otherName: '赵六', kind: '仇敌' });
  });

  it('cycle/multi-parent defense: a node is nested under only its first-assigned parent, no infinite tree', () => {
    const characters = [
      char({ name: 'A', groups: [{ name: 'G', idx: 1 }] }),
      char({ name: 'B', groups: [{ name: 'G', idx: 1 }] }),
      char({ name: 'C', groups: [{ name: 'G', idx: 1 }] }),
    ];
    // A->B->C->A 是一个环
    const relations: Relation[] = [
      { from: 'A', to: 'B', kind: '师徒', idx: 1 },
      { from: 'B', to: 'C', kind: '师徒', idx: 2 },
      { from: 'C', to: 'A', kind: '师徒', idx: 3 },
    ];
    expect(() => buildGroupedRoster(characters, relations)).not.toThrow();
    const section = buildGroupedRoster(characters, relations).find((s) => s.group === 'G')!;
    expect(section.nodes).toHaveLength(3); // 每个人恰好出现一次，没有因为环而重复或丢失
  });

  it('CRITICAL: contradictory reciprocal tree relations (A,B,师徒) + (B,A,师徒) collapse to exactly one tree edge, with no duplicate chip for the same pair', () => {
    const characters = [
      char({ name: 'A', groups: [{ name: 'G', idx: 1 }] }),
      char({ name: 'B', groups: [{ name: 'G', idx: 1 }] }),
    ];
    const relations: Relation[] = [
      { from: 'A', to: 'B', kind: '师徒', idx: 5 },
      { from: 'B', to: 'A', kind: '师徒', idx: 50 }, // 后期某块把方向判反了
    ];
    const sections = buildGroupedRoster(characters, relations);
    const section = sections.find((s) => s.group === 'G')!;
    // 只应该有一个节点是根（depth 0），另一个是它的子节点（depth 1）——不是两个都互相嵌套。
    const depths = section.nodes.map((n) => n.depth).sort();
    expect(depths).toEqual([0, 1]);
    // 且这一对不应该同时又出现在芯片里（树边与芯片互斥）。
    const allChips = section.nodes.flatMap((n) => n.chips);
    expect(allChips.find((c) => c.otherName === 'A' || c.otherName === 'B')).toBeUndefined();
  });
});

describe('egoNetwork', () => {
  it('places the focal node at the exact center', () => {
    const characters = [char({ name: 'A' }), char({ name: 'B' })];
    const relations: Relation[] = [{ from: 'A', to: 'B', kind: '师徒', idx: 1 }];
    const { nodes } = egoNetwork('A', characters, relations, { width: 200, height: 200 });
    const focal = nodes.find((n) => n.focal)!;
    expect(focal.x).toBe(100);
    expect(focal.y).toBe(100);
    expect(focal.name).toBe('A');
  });

  it('caps direct neighbors at the given cap (default 8), never renders more', () => {
    const characters = [char({ name: 'Focal' }), ...Array.from({ length: 12 }, (_, i) => char({ name: `N${i}` }))];
    const relations: Relation[] = Array.from({ length: 12 }, (_, i) => ({ from: 'Focal', to: `N${i}`, kind: '结盟', idx: i }));
    const { nodes } = egoNetwork('Focal', characters, relations, { width: 300, height: 300 });
    expect(nodes.length).toBeLessThanOrEqual(9); // 焦点 1 + 最多 8 个邻居
  });

  it('deterministic: identical input produces identical output', () => {
    const characters = [char({ name: 'A' }), char({ name: 'B' }), char({ name: 'C' })];
    const relations: Relation[] = [
      { from: 'A', to: 'B', kind: '师徒', idx: 1 },
      { from: 'A', to: 'C', kind: '结盟', idx: 2 },
    ];
    const first = egoNetwork('A', characters, relations, { width: 200, height: 200 });
    const second = egoNetwork('A', characters, relations, { width: 200, height: 200 });
    expect(first).toEqual(second);
  });

  it('edges connect the focal node to each visible neighbor', () => {
    const characters = [char({ name: 'A' }), char({ name: 'B' })];
    const relations: Relation[] = [{ from: 'A', to: 'B', kind: '师徒', idx: 1 }];
    const { edges } = egoNetwork('A', characters, relations, { width: 200, height: 200 });
    expect(edges).toHaveLength(1);
    expect(edges[0].kinds).toEqual(['师徒']);
    expect(edges[0].to).toBe('B');
  });
});

describe('egoNetwork — aggregation and layout (polish)', () => {
  it('merges multiple relations with the same neighbor into one node and one edge', () => {
    const characters = [char({ name: 'A' }), char({ name: 'B' })];
    const relations: Relation[] = [
      { from: 'A', to: 'B', kind: '师徒', idx: 1 },
      { from: 'B', to: 'A', kind: '仇敌', idx: 2 },
      { from: 'A', to: 'B', kind: '师徒', idx: 3 },
    ];
    const { nodes, edges, hiddenCount } = egoNetwork('A', characters, relations, { width: 300, height: 240 });
    expect(nodes.map((n) => n.name)).toEqual(['A', 'B']);
    expect(edges).toHaveLength(1);
    expect(edges[0].kinds).toEqual(['师徒', '仇敌']);
    expect(hiddenCount).toBe(0);
  });

  it('starts at 12 o-clock and keeps every node inside the box with margins', () => {
    const characters = [char({ name: 'A' }), ...Array.from({ length: 6 }, (_, i) => char({ name: `N${i}` }))];
    const relations: Relation[] = Array.from({ length: 6 }, (_, i) => ({ from: 'A', to: `N${i}`, kind: 'k', idx: i }));
    const { nodes } = egoNetwork('A', characters, relations, { width: 320, height: 260 });
    const first = nodes[1];
    expect(first.x).toBeCloseTo(160, 5);
    expect(first.y).toBeLessThan(130);
    for (const n of nodes) {
      expect(n.x).toBeGreaterThanOrEqual(30);
      expect(n.x).toBeLessThanOrEqual(290);
      expect(n.y).toBeGreaterThanOrEqual(10);
      expect(n.y).toBeLessThanOrEqual(260 - 30);
    }
  });

  it('keeps the more important neighbors over the cap and reports hiddenCount', () => {
    const characters = [
      char({ name: 'F' }),
      ...Array.from({ length: 10 }, (_, i) => char({ name: `N${i}` })),
    ];
    const relations: Relation[] = [
      ...Array.from({ length: 10 }, (_, i) => ({ from: 'F', to: `N${i}`, kind: 'k', idx: i })),
      // N9 有很多别的关系 => 更重要
      ...Array.from({ length: 5 }, (_, i) => ({ from: 'N9', to: `N${i}`, kind: 'x', idx: i })),
    ];
    const { nodes, hiddenCount } = egoNetwork('F', characters, relations, { width: 320, height: 280 });
    expect(nodes).toHaveLength(9);
    expect(hiddenCount).toBe(2);
    expect(nodes.some((n) => n.name === 'N9')).toBe(true);
  });

  it('ignores neighbors that are not in the character list', () => {
    const characters = [char({ name: 'A' })];
    const relations: Relation[] = [{ from: 'A', to: '幽灵', kind: 'k', idx: 1 }];
    expect(egoNetwork('A', characters, relations, { width: 200, height: 200 }).nodes).toHaveLength(1);
  });
});

describe('neighborRelations', () => {
  it('aggregates kinds per neighbor, deduped, in first-seen order', () => {
    const characters = [char({ name: 'A' }), char({ name: 'B' }), char({ name: 'C' })];
    const relations: Relation[] = [
      { from: 'A', to: 'B', kind: '师徒', idx: 1 },
      { from: 'C', to: 'A', kind: '结盟', idx: 1 },
      { from: 'B', to: 'A', kind: '仇敌', idx: 1 },
      { from: 'B', to: 'C', kind: '无关', idx: 1 },
    ];
    expect(neighborRelations('A', characters, relations)).toEqual([
      { name: 'B', kinds: ['师徒', '仇敌'], shortKinds: ['师徒', '仇敌'] },
      { name: 'C', kinds: ['结盟'], shortKinds: ['结盟'] },
    ]);
  });
});

describe('buildGroupedRoster — ordering', () => {
  it('sorts larger groups first and UNGROUPED last', () => {
    const characters = [
      char({ name: 'a' }),
      char({ name: 'b', groups: [{ name: '小门', idx: 1 }] }),
      char({ name: 'c', groups: [{ name: '大门', idx: 1 }] }),
      char({ name: 'd', groups: [{ name: '大门', idx: 1 }] }),
      char({ name: 'e' }),
      char({ name: 'f' }),
    ];
    expect(buildGroupedRoster(characters, []).map((s) => s.group)).toEqual(['大门', '小门', UNGROUPED]);
  });

  it('does not duplicate chips when the same relation exists in both directions', () => {
    const characters = [
      char({ name: 'A', groups: [{ name: 'G1', idx: 1 }] }),
      char({ name: 'B', groups: [{ name: 'G2', idx: 1 }] }),
    ];
    const relations: Relation[] = [
      { from: 'A', to: 'B', kind: '仇敌', idx: 1 },
      { from: 'B', to: 'A', kind: '仇敌', idx: 2 },
    ];
    const a = buildGroupedRoster(characters, relations).flatMap((s) => s.nodes).find((n) => n.name === 'A')!;
    expect(a.chips).toHaveLength(1);
  });
});

// v3 词表：kind 是词表里的一个词，说明在 note；旧数据 / 模型把说明写进 kind 时带括注。
describe('v3 关系词表接到界面', () => {
  it('带括注的 kind 也能归类；「亲属」只有上下辈的算树类（复审 S2）', () => {
    expect(baseKind('师徒（记名弟子）')).toBe('师徒');
    expect(baseKind('亲属(父子)')).toBe('亲属');
    expect(isTreeKind('师徒（记名弟子）')).toBe(true);
    expect(isTreeKind('亲属（父子）')).toBe(true);
    expect(isTreeKind('亲属')).toBe(false); // 没说是什么亲：不挂
    expect(isTreeKind('亲属', '父子')).toBe(true);
    for (const note of ['母子', '父女', '母女', '养父子', '祖孙', '叔侄', '舅甥', '姑侄', '婆媳', '翁婿', '父子，亲生']) {
      expect(isTreeKind('亲属', note)).toBe(true);
    }
    for (const note of ['兄妹', '姐弟', '兄弟', '堂兄弟', '表姐妹', '同父异母兄妹', '妯娌', '远亲']) {
      expect(isTreeKind('亲属', note)).toBe(false);
    }
    expect(isTreeKind('亲属（兄妹）')).toBe(false);
    expect(isTreeKind('父子')).toBe(true); // 旧图鉴的自由文本照旧
    expect(isTreeKind('主仆')).toBe(true);
    expect(isTreeKind('不和')).toBe(false);
    expect(isTreeKind('敌对（要害对方）')).toBe(false);
  });

  it('relationLabel / relationShortLabel：有说明带说明，旧数据没有说明照常', () => {
    expect(relationLabel({ kind: '亲属', note: '父子' })).toBe('亲属（父子）');
    expect(relationLabel({ kind: '师徒' })).toBe('师徒');
    expect(relationLabel({ kind: '朋友', note: '朋友' })).toBe('朋友');
    expect(relationShortLabel({ kind: '亲属', note: '父子' })).toBe('父子');
    expect(relationShortLabel({ kind: '师徒', note: '表面师徒，暗中利用' })).toBe('师徒');
    expect(relationShortLabel({ kind: '师徒（记名弟子）' })).toBe('师徒');
    expect(relationShortLabel({ kind: '仇敌' })).toBe('仇敌');
  });

  it('relationShortLabel（S3）：亲属的说明够短就显示原称谓，不把单边称谓的性别抹掉；太长才用亲属词顶上', () => {
    expect(relationShortLabel({ kind: '亲属', note: '生父' })).toBe('生父'); // 父亲和女儿：不该显示「父子」
    expect(relationShortLabel({ kind: '亲属', note: '哥哥' })).toBe('哥哥'); // 哥哥和妹妹：不该显示「兄弟」
    expect(relationShortLabel({ kind: '亲属', note: '姐姐' })).toBe('姐姐');
    expect(relationShortLabel({ kind: '亲属', note: '养父子' })).toBe('养父子');
    expect(relationShortLabel({ kind: '亲属', note: '父子，表面不认亲' })).toBe('父子');
    expect(relationShortLabel({ kind: '亲属', note: '亲生父亲，暗中庇佑' })).toBe('父子');
    expect(relationShortLabel({ kind: '亲属', note: '被保罗一家视为家人' })).toBe('亲属');
    expect(relationShortLabel({ kind: '亲属' })).toBe('亲属');
    expect(relationShortLabel({ kind: '亲属（父子）' })).toBe('亲属');
  });

  it('neighborRelations：连线短写法显示原称谓，去重仍按亲属词（「生父」「父子」只出最早那条）', () => {
    const characters = [char({ name: '菲利普' }), char({ name: '艾莉丝' })];
    const relations: Relation[] = [
      { from: '菲利普', to: '艾莉丝', kind: '亲属', note: '生父', idx: 1 },
      { from: '菲利普', to: '艾莉丝', kind: '亲属', note: '父子', idx: 9 },
      { from: '菲利普', to: '艾莉丝', kind: '亲属', note: '父子，关系疏远', idx: 20 },
      { from: '菲利普', to: '艾莉丝', kind: '亲属', note: '养父子', idx: 30 },
      { from: '菲利普', to: '艾莉丝', kind: '不和', note: '吵过架', idx: 31 },
      { from: '艾莉丝', to: '菲利普', kind: '不和', note: '顶过嘴', idx: 32 },
    ];
    expect(neighborRelations('艾莉丝', characters, relations)[0].shortKinds).toEqual(['生父', '养父子', '不和']);
  });

  it('家谱树：亲属（长→幼）挂成上下级，括注不同的同一对只算一条树边；别的关系进标签并带说明', () => {
    const characters = [
      char({ name: '保罗', groups: [{ name: '格雷拉特家', idx: 1 }] }),
      char({ name: '鲁迪乌斯', groups: [{ name: '格雷拉特家', idx: 1 }] }),
      char({ name: '艾莉丝', groups: [{ name: '格雷拉特家', idx: 1 }] }),
    ];
    const relations: Relation[] = [
      { from: '保罗', to: '鲁迪乌斯', kind: '亲属', note: '父子', idx: 1 },
      { from: '鲁迪乌斯', to: '保罗', kind: '亲属（父子）', idx: 9 }, // 旧写法 + 反向：不该再多一条
      { from: '鲁迪乌斯', to: '艾莉丝', kind: '不和', note: '挨过她的拳头', idx: 3 },
    ];
    const [section] = buildGroupedRoster(characters, relations);
    const node = (name: string) => section.nodes.find((n) => n.name === name)!;
    expect(node('保罗').depth).toBe(0);
    expect(node('鲁迪乌斯').depth).toBe(1);
    expect(node('鲁迪乌斯').chips).toEqual([{ otherName: '艾莉丝', kind: '不和（挨过她的拳头）' }]);
    expect(node('保罗').chips).toEqual([]);
  });

  it('复审 S2：兄妹不挂成父子——保罗是两人的父亲，鲁迪乌斯和诺伦平级，兄妹关系当标签', () => {
    const g = [{ name: '格雷拉特家', idx: 1 }];
    const characters = [char({ name: '保罗', groups: g }), char({ name: '鲁迪乌斯', groups: g }), char({ name: '诺伦', groups: g })];
    const relations: Relation[] = [
      { from: '鲁迪乌斯', to: '诺伦', kind: '亲属', note: '兄妹', idx: 1 },
      { from: '保罗', to: '鲁迪乌斯', kind: '亲属', note: '父子', idx: 2 },
      { from: '保罗', to: '诺伦', kind: '亲属', note: '父女', idx: 3 },
    ];
    const [section] = buildGroupedRoster(characters, relations);
    const node = (name: string) => section.nodes.find((n) => n.name === name)!;
    expect(node('保罗').depth).toBe(0);
    expect(node('鲁迪乌斯').depth).toBe(1);
    expect(node('诺伦').depth).toBe(1);
    expect(node('鲁迪乌斯').chips).toEqual([{ otherName: '诺伦', kind: '亲属（兄妹）' }]);
    expect(node('诺伦').chips).toEqual([{ otherName: '鲁迪乌斯', kind: '亲属（兄妹）' }]);
  });

  it('复审 S2 / B2：同一对人既有「父女」又有「兄妹」，说不准哪条对，都当标签，不挂树', () => {
    const g = [{ name: '伯雷亚斯家', idx: 1 }];
    const characters = [char({ name: '艾伦', groups: g }), char({ name: '艾莉丝', groups: g })];
    const relations: Relation[] = [
      { from: '艾伦', to: '艾莉丝', kind: '亲属', note: '父女', idx: 29 },
      { from: '艾伦', to: '艾莉丝', kind: '亲属', note: '兄妹', idx: 60 },
    ];
    const [section] = buildGroupedRoster(characters, relations);
    const node = (name: string) => section.nodes.find((n) => n.name === name)!;
    expect(node('艾莉丝').depth).toBe(0);
    expect(node('艾伦').chips).toEqual([
      { otherName: '艾莉丝', kind: '亲属（父女）' },
      { otherName: '艾莉丝', kind: '亲属（兄妹）' },
    ]);
  });

  it('人物卡：同一对人、同一个亲属词只出一行（最早那条），亲属词不同的各出一行；连线上写最早那条的原称谓', () => {
    const characters = [char({ name: '艾伦' }), char({ name: '菲利普' })];
    const relations: Relation[] = [
      { from: '菲利普', to: '艾伦', kind: '亲属', note: '生父', idx: 15 },
      { from: '菲利普', to: '艾伦', kind: '亲属', note: '父子', idx: 39 },
      { from: '艾伦', to: '菲利普', kind: '亲属', note: '父子，关系疏远', idx: 119 },
      { from: '艾伦', to: '菲利普', kind: '亲属', note: '养父子', idx: 215 },
      { from: '艾伦', to: '菲利普', kind: '亲属', note: '菲利普为艾伦生父', idx: 295 },
      { from: '艾伦', to: '菲利普', kind: '不和', note: '表面不认亲', idx: 90 },
    ];
    expect(neighborRelations('艾伦', characters, relations)).toEqual([
      {
        name: '菲利普',
        kinds: ['亲属（生父）', '亲属（养父子）', '亲属（菲利普为艾伦生父）', '不和（表面不认亲）'],
        shortKinds: ['生父', '养父子', '亲属', '不和'],
      },
    ]);
    // 关系页的标签同样按亲属词并
    const roster = buildGroupedRoster(characters, relations);
    const chips = roster.flatMap((s) => s.nodes).find((n) => n.name === '艾伦')!.chips;
    expect(chips).toEqual([
      { otherName: '菲利普', kind: '亲属（生父）' },
      { otherName: '菲利普', kind: '亲属（养父子）' },
      { otherName: '菲利普', kind: '亲属（菲利普为艾伦生父）' },
      { otherName: '菲利普', kind: '不和（表面不认亲）' },
    ]);
  });

  it('人物卡：列表用带说明的写法，关系图连线用短写法', () => {
    const characters = [char({ name: 'A' }), char({ name: 'B' })];
    const relations: Relation[] = [
      { from: 'A', to: 'B', kind: '亲属', note: '父子', idx: 1 },
      { from: 'A', to: 'B', kind: '师徒', note: '也教他剑术', idx: 2 },
    ];
    expect(neighborRelations('A', characters, relations)).toEqual([
      { name: 'B', kinds: ['亲属（父子）', '师徒（也教他剑术）'], shortKinds: ['父子', '师徒'] },
    ]);
    const { edges } = egoNetwork('A', characters, relations, { width: 300, height: 300 });
    expect(edges[0].kinds).toEqual(['父子', '师徒']);
  });
});
