import {
  DOSSIER_PROMPT_VERSION, KEEP_UNREFERENCED, annotateTermCounts, assembleDossier, dossierId, dossierMessages, dossierText, isDossierStale, metaOfDossier,
  parseDossierSections, pickDossier, pruneDossiers, sanitizeDossierIndex, sanitizeDossiers, verifyQuotes, type Dossier,
} from '../dossier';
import type { PassageRun } from '../passages';
import { dossierReply } from '../testing/fixtures';

const runs: PassageRun[] = [
  { chapterIdx: 0, startBlock: 1, endBlock: 2, text: '阿岚把刀放下，低声道：“你来做什么？”\n她又说：“别 碰 我。”', score: 3, together: true, first: true, latest: true },
];

function make(at: { chapterIdx: number; blockIdx: number }, over: Partial<Dossier> = {}): Dossier {
  const d = {
    name: '阿岚', focus: '石九', at, sections: { 性情: '要强', 眼下: '在帐中' }, quotes: [], runs, partial: false,
    model: 'm', promptVersion: DOSSIER_PROMPT_VERSION, createdAt: 1, ...over,
  };
  return { ...d, id: over.id ?? dossierId(d) };
}

describe('dossierMessages', () => {
  it('讲清只用读过的原文、身子和情事照原文直白地记、和对方的关系要写足', () => {
    const [system, user] = dossierMessages({ bookTitle: '测试小说', name: '阿岚', focusName: '石九', excerptText: '〔第一章〕\n原文', codexNotes: '是个校尉' });
    expect(system.content).toContain('《测试小说》');
    expect(system.content).toContain('材料结束之后的情节你不知道');
    expect(system.content).toContain('不换成含蓄的说法，不略过');
    expect(system.content).toContain('其中和「石九」的要写足');
    expect(user.content).toContain('【读书笔记里记的阿岚】\n是个校尉');
    expect(user.content).toContain('【原文里写到阿岚的段落】\n〔第一章〕\n原文');
  });

  it('分清人物自己知道的和只有叙述交代的', () => {
    const [system] = dossierMessages({ bookTitle: '书', name: '阿岚', focusName: '石九', excerptText: 'x' });
    expect(system.content).toContain('注明阿岚并不知道');
  });

  it('说话、称呼分清常用和只出现过一两回；同一件事只完整讲一遍；写成定稿', () => {
    const [system] = dossierMessages({ bookTitle: '书', name: '阿岚', focusName: '石九', excerptText: 'x' });
    expect(system.content).toContain('只出现过一两回');
    expect(system.content).toContain('同一件事整份小传里只完整讲一遍');
    expect(system.content).toContain('照原文里是谁说出口的来记');
    expect(system.content).toContain('拿不准的直接写拿不准');
    // 称呼只在一处写、写明出现过几回（免得〔说话〕把偶尔一回写成口头禅）；不用原文里没有的现代说法
    expect(system.content).toContain('怎么叫人、怎么自称不在这一节写，只写在【称呼】里');
    expect(system.content).toContain('原文里出现过几回');
    // 口头上换着用的自称（只用过一回的）也列出来，代码才数得到、对话才管得住
    expect(system.content).toContain('口头上换着用的自称都算，只用过一回的也写上');
    expect(DOSSIER_PROMPT_VERSION).toBe('rp-d7');
    // rp-d7（12-28 用户「不要 overfit」）：替模型列好的答案撤掉——凭什么立足、最怕丢什么、败露了会怎样、被冒犯怎么应、分开写的清单
    for (const gone of ['凭什么立足', '最怕丢', '败露', '被人冒犯', '对上头的人和对手下的人', '使唤得动的人']) {
      expect(system.content).not.toContain(gone);
    }
    expect(system.content).toContain('【身份与处境】阿岚是谁，在这个世界里站在什么位置，听谁的、管着谁，日子是怎么过的。\n');
    // 原文没写的那几面照身份推，不拿「原文未写」挡；在某几个人跟前的样子不当成对谁都这样
    expect(system.content).toContain('照阿岚的身份、出身、处境自然推得出来的，就推出来写，这不算替作者补；原文没写、也推不出来的，才写原文未写');
    expect(system.content).not.toContain('原文没写到的相貌、往事、心思');
    expect(system.content).toContain('原文没有材料、也推不出来的那一节，只写「原文未写」');
    expect(system.content).toContain('不当成阿岚对谁都这样；在别人跟前是什么样，照阿岚的身份、出身和处境推出来写');
    expect(system.content).toContain('原文里没有的现代说法不拿来概括');
    // 情色护栏不动
    expect(system.content).toContain('不换成含蓄的说法，不略过');
  });

  it('没有特定对象时不提那个人', () => {
    const [system, user] = dossierMessages({ bookTitle: '书', name: '阿岚', excerptText: 'x' });
    expect(system.content).not.toContain('要写足：两人之间');
    expect(user.content.startsWith('【原文里写到阿岚的段落】')).toBe(true);
  });
});

describe('parseDossierSections', () => {
  it('按【小标题】切节；「原文未写」的节不留；认不出的标题丢掉', () => {
    const s = parseDossierSections('前言\n【性情】要强。\n嘴硬。\n**【说话】** 短句多\n【身子与情事】原文未写\n【乱七八糟】x\n### 【眼下】：在帐中');
    expect(s['性情']).toBe('要强。\n嘴硬。');
    expect(s['说话']).toBe('短句多');
    expect(s['身子与情事']).toBeUndefined();
    expect(s['眼下']).toBe('在帐中');
    expect(Object.keys(s)).toHaveLength(3);
  });

  it('一节都没有：空对象', () => {
    expect(parseDossierSections('模型拒绝了。')).toEqual({});
  });
});

describe('verifyQuotes（原话逐句核对）', () => {
  it('只留在原文里原样出现过的；空白差异不算；编出来的丢掉', () => {
    const src = runs[0].text;
    expect(verifyQuotes('“你来做什么？”\n- 「别碰我。」\n“这句话书里没有。”\n“你来做什么？”\n啊', src)).toEqual(['你来做什么？', '别碰我。']);
    expect(verifyQuotes(undefined, src)).toEqual([]);
  });

  it('一段一段地比，不跨段拼；太短的不算', () => {
    const src = '他转身走了。\n“你来做什么？”她问。\n“嗯。”';
    expect(verifyQuotes('走了。“你来做什么？\n嗯。\n你来做什么？', src)).toEqual(['你来做什么？']);
  });
});

describe('assembleDossier', () => {
  it('位置戳用代码给的；原话换成核对过的；「原话」不留在节里', () => {
    const d = assembleDossier({ raw: dossierReply('阿岚'), name: '阿岚', focus: '石九', at: { chapterIdx: 1, blockIdx: 4 }, runs, partial: true, model: 'm', now: 7 });
    expect(d).not.toBeNull();
    expect(d?.at).toEqual({ chapterIdx: 1, blockIdx: 4 });
    expect(d?.quotes).toEqual(['你来做什么？']);
    expect(d?.sections['原话']).toBeUndefined();
    expect(d?.sections['身子与情事']).toBeUndefined();
    expect(d?.partial).toBe(true);
    expect(d?.promptVersion).toBe(DOSSIER_PROMPT_VERSION);
  });

  it('立不住两节：当作没写成', () => {
    expect(assembleDossier({ raw: '【性情】要强', name: '阿岚', focus: '', at: { chapterIdx: 0, blockIdx: 0 }, runs, partial: false, model: 'm', now: 1 })).toBeNull();
  });
});

describe('annotateTermCounts（说话、称呼里的叫法按原文数一遍）', () => {
  const src = '“小妹的屁股可娇嫩的紧呢！”\n“哥，太美了。”\n“哥，好痒。”\n傻丫头，你身上哪里有脏的地方';
  it('引号里的短说法标上原文里出现几回；没有的标原文里没有；同一个只标第一次', () => {
    expect(annotateTermCounts('口头话是“哥”和“小妹”，叫她「傻丫头」，自称“老子”。又说“小妹”。', src)).toBe(
      '口头话是“哥”和“小妹”（原文 1 回），叫她「傻丫头」（原文 1 回），自称“老子”（原文里没有）。又说“小妹”。',
    );
  });
  it('整句引语不标；已经标过的不重复标', () => {
    expect(annotateTermCounts('说过“哥，太美了”。', src)).toBe('说过“哥，太美了”。');
    const once = annotateTermCounts('「小妹」', src);
    expect(annotateTermCounts(once, src)).toBe(once);
  });
  it('assembleDossier 会给〔称呼〕标上数', () => {
    const raw = '【性情】要强\n【称呼】阿岚自称“阿岚”，叫人“喂喂”。';
    const d = assembleDossier({ raw, name: '阿岚', focus: '', at: { chapterIdx: 0, blockIdx: 1 }, runs, partial: false, model: 'm', now: 1 });
    expect(d?.sections['称呼']).toBe('阿岚自称“阿岚”（原文 1 回），叫人“喂喂”（原文里没有）。');
  });
});

describe('pickDossier（小传的防剧透门）', () => {
  const list = [make({ chapterIdx: 1, blockIdx: 4 }), make({ chapterIdx: 5, blockIdx: 0 }), make({ chapterIdx: 3, blockIdx: 2 })];

  it('取立传位置不晚于读者当前位置的最新一版', () => {
    expect(pickDossier(list, '阿岚', '石九', { chapterIdx: 4, blockIdx: 0 })?.at).toEqual({ chapterIdx: 3, blockIdx: 2 });
    expect(pickDossier(list, '阿岚', '石九', { chapterIdx: 9, blockIdx: 0 })?.at).toEqual({ chapterIdx: 5, blockIdx: 0 });
  });

  it('读者往回翻到所有版本之前：一版都不能用', () => {
    expect(pickDossier(list, '阿岚', '石九', { chapterIdx: 1, blockIdx: 3 })).toBeNull();
  });

  it('换了人、换了侧重对象、提示词版本旧了：都不算', () => {
    expect(pickDossier(list, '石九', '阿岚', { chapterIdx: 9, blockIdx: 0 })).toBeNull();
    expect(pickDossier(list, '阿岚', '', { chapterIdx: 9, blockIdx: 0 })).toBeNull();
    expect(pickDossier([make({ chapterIdx: 0, blockIdx: 0 }, { promptVersion: 'old' })], '阿岚', '石九', { chapterIdx: 9, blockIdx: 0 })).toBeNull();
  });
});

describe('isDossierStale', () => {
  it('之后没读到她的新内容：不用重立；读了一大段或隔了两章：重立', () => {
    const d = make({ chapterIdx: 1, blockIdx: 4 });
    expect(isDossierStale(d, { chapterIdx: 9, blockIdx: 0 }, [])).toBe(false);
    const small: PassageRun = { ...runs[0], text: '短' };
    expect(isDossierStale(d, { chapterIdx: 1, blockIdx: 9 }, [small])).toBe(false);
    expect(isDossierStale(d, { chapterIdx: 3, blockIdx: 0 }, [small])).toBe(true);
    expect(isDossierStale(d, { chapterIdx: 1, blockIdx: 9 }, [{ ...runs[0], text: '长'.repeat(2400) }])).toBe(true);
  });
});

describe('pickDossier', () => {
  it('取不晚于时间点、位置最靠后的；同一个位置有两份取新立的；只看索引行也能挑', () => {
    const list = [
      make({ chapterIdx: 2, blockIdx: 8 }, { createdAt: 10 }),
      make({ chapterIdx: 30, blockIdx: 0 }, { createdAt: 20 }),
      make({ chapterIdx: 30, blockIdx: 0 }, { createdAt: 25 }),
      make({ chapterIdx: 100, blockIdx: 5 }, { createdAt: 30 }),
    ].map(metaOfDossier);
    expect(pickDossier(list, '阿岚', '石九', { chapterIdx: 50, blockIdx: 0 })?.createdAt).toBe(25);
    expect(pickDossier(list, '阿岚', '石九', { chapterIdx: 2, blockIdx: 8 })?.createdAt).toBe(10);
    // 从目录跳回第 2 章落在第 0 段，比当初立传的位置早：那份不能用
    expect(pickDossier(list, '阿岚', '石九', { chapterIdx: 2, blockIdx: 0 })).toBeNull();
    expect(pickDossier(list, '阿岚', '', { chapterIdx: 50, blockIdx: 0 })).toBeNull();
  });
});

describe('dossierId', () => {
  it('只含能当文件名的字符；同一份东西每次算出来一样，位置 / 版本 / 时间不同就不同', () => {
    const a = make({ chapterIdx: 2, blockIdx: 8 });
    expect(a.id).toMatch(/^[A-Za-z0-9_-]{4,40}$/);
    expect(dossierId(a)).toBe(a.id);
    const ids = new Set([
      a.id,
      make({ chapterIdx: 2, blockIdx: 9 }).id,
      make({ chapterIdx: 2, blockIdx: 8 }, { createdAt: 2 }).id,
      make({ chapterIdx: 2, blockIdx: 8 }, { promptVersion: 'rp-d1' }).id,
      make({ chapterIdx: 2, blockIdx: 8 }, { focus: '' }).id,
      make({ chapterIdx: 2, blockIdx: 8 }, { name: '石九', focus: '阿岚' }).id,
    ]);
    expect(ids.size).toBe(6);
    // 立传时间是坏的也不抛
    expect(dossierId({ ...a, createdAt: Number.NaN })).toMatch(/^d0-/);
  });
});

describe('pruneDossiers（放进一份新的之后，哪些留、哪些丢）', () => {
  const metas = (list: Dossier[]) => list.map(metaOfDossier);
  const chaptersOf = (list: { at: { chapterIdx: number } }[]) => list.map((d) => d.at.chapterIdx).sort((x, y) => x - y);

  it('不再只留三版：在很多位置立过，回到最早的位置那一份还在', () => {
    let list = metas([]);
    for (const c of [2, 30, 45, 60, 80, 100]) list = pruneDossiers(list, metaOfDossier(make({ chapterIdx: c, blockIdx: 0 }, { createdAt: c })), new Set()).keep;
    expect(chaptersOf(list)).toEqual([2, 30, 45, 60, 80, 100]);
    expect(pickDossier(list, '阿岚', '石九', { chapterIdx: 2, blockIdx: 3 })?.at.chapterIdx).toBe(2);
  });

  it('旧版提示词立的废档不占名额：没有存档在用就丢，有存档在用的留着', () => {
    const oldLoose = make({ chapterIdx: 5, blockIdx: 0 }, { promptVersion: 'rp-d1', createdAt: 1 });
    const oldPinned = make({ chapterIdx: 6, blockIdx: 0 }, { promptVersion: 'rp-d1', createdAt: 2 });
    const cur = make({ chapterIdx: 7, blockIdx: 0 }, { createdAt: 3 });
    const added = make({ chapterIdx: 9, blockIdx: 0 }, { createdAt: 4 });
    const { keep, drop } = pruneDossiers(metas([oldLoose, oldPinned, cur]), metaOfDossier(added), new Set([oldPinned.id]));
    expect(drop.map((d) => d.id)).toEqual([oldLoose.id]);
    expect(keep.map((d) => d.id).sort()).toEqual([oldPinned.id, cur.id, added.id].sort());
  });

  it('同一个位置重立：旧的那份没人用就换掉，有存档钉着就两份都留', () => {
    const first = make({ chapterIdx: 4, blockIdx: 2 }, { createdAt: 10 });
    const again = make({ chapterIdx: 4, blockIdx: 2 }, { createdAt: 99 });
    expect(pruneDossiers(metas([first]), metaOfDossier(again), new Set()).keep.map((d) => d.id)).toEqual([again.id]);
    const both = pruneDossiers(metas([first]), metaOfDossier(again), new Set([first.id]));
    expect(both.keep.map((d) => d.id).sort()).toEqual([first.id, again.id].sort());
    expect(both.drop).toEqual([]);
    // 两份都在时，新开的戏取新立的那一份
    expect(pickDossier(both.keep, '阿岚', '石九', { chapterIdx: 4, blockIdx: 2 })?.id).toBe(again.id);
  });

  it('同一份再放一次（编号相同）不会变成两行', () => {
    const d = make({ chapterIdx: 4, blockIdx: 2 });
    expect(pruneDossiers(metas([d]), metaOfDossier(d), new Set()).keep).toHaveLength(1);
  });

  it('没人用的超过上限才丢最早立的；刚放进来的、存档钉着的、别人的都不丢', () => {
    const others = [make({ chapterIdx: 0, blockIdx: 0 }, { name: '石九', focus: '阿岚', createdAt: 0 })];
    const pinned = make({ chapterIdx: 1, blockIdx: 0 }, { createdAt: 1 });
    const loose = Array.from({ length: KEEP_UNREFERENCED }, (_, i) => make({ chapterIdx: 10 + i, blockIdx: 0 }, { createdAt: 100 + i }));
    // 回翻到很前面立的：位置最早、但是刚立的，不能被当场裁掉
    const added = make({ chapterIdx: 2, blockIdx: 0 }, { createdAt: 999 });
    const { keep, drop } = pruneDossiers(metas([...others, pinned, ...loose]), metaOfDossier(added), new Set([pinned.id]));
    expect(drop.map((d) => d.id)).toEqual([loose[0].id]);
    expect(keep.some((d) => d.id === added.id)).toBe(true);
    expect(keep.some((d) => d.id === pinned.id)).toBe(true);
    expect(keep.filter((d) => d.name === '石九')).toHaveLength(1);
    expect(keep.filter((d) => d.name === '阿岚')).toHaveLength(KEEP_UNREFERENCED + 1);
  });

  it('这次不知道哪些存档在用（存档列表没读成）：只加不丢', () => {
    const old = make({ chapterIdx: 5, blockIdx: 0 }, { promptVersion: 'rp-d1' });
    const { keep, drop } = pruneDossiers(metas([old]), metaOfDossier(make({ chapterIdx: 9, blockIdx: 0 })), null);
    expect(keep).toHaveLength(2);
    expect(drop).toEqual([]);
  });
});

describe('dossierText / sanitizeDossiers', () => {
  it('小传正文按固定顺序拼；简版不带身子与情事', () => {
    const d = make({ chapterIdx: 0, blockIdx: 0 }, { sections: { 眼下: '在帐中', 性情: '要强', 身子与情事: '怕痒' } });
    expect(dossierText(d)).toBe('〔性情〕要强\n〔身子与情事〕怕痒\n〔眼下〕在帐中');
    expect(dossierText(d, { brief: true })).toBe('〔性情〕要强\n〔眼下〕在帐中');
  });

  it('磁盘上的坏数据不抛：没有位置戳、没有任何一节的丢掉', () => {
    const good = make({ chapterIdx: 2, blockIdx: 1 });
    const out = sanitizeDossiers([good, { ...good, at: null }, { ...good, sections: {} }, 'x', null]);
    expect(out).toHaveLength(1);
    expect(out[0].at).toEqual({ chapterIdx: 2, blockIdx: 1 });
    expect(sanitizeDossiers({})).toEqual([]);
  });

  it('老版本存的小传没有编号：读回来补一个，每次补出来的都一样；带着的编号不合法也重算', () => {
    const { id: _id, ...legacy } = make({ chapterIdx: 2, blockIdx: 1 });
    const a = sanitizeDossiers([legacy])[0];
    const b = sanitizeDossiers([legacy])[0];
    expect(a.id).toBe(b.id);
    expect(a.id).toBe(dossierId(a));
    expect(sanitizeDossiers([{ ...legacy, id: '../x' }])[0].id).toBe(a.id);
    expect(sanitizeDossiers([{ ...legacy, id: 'keep-me' }])[0].id).toBe('keep-me');
  });

  it('索引里的坏行、重复行丢掉，不抛', () => {
    const good = metaOfDossier(make({ chapterIdx: 2, blockIdx: 1 }));
    const out = sanitizeDossierIndex([good, good, { ...good, id: 'a b' }, { ...good, id: 'x', at: null }, { ...good, id: 'y', name: ' ' }, null, 3]);
    expect(out).toEqual([good]);
    expect(sanitizeDossierIndex('nope')).toEqual([]);
  });
});
