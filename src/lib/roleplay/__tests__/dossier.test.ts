import {
  DOSSIER_PROMPT_VERSION, annotateTermCounts, assembleDossier, dossierMessages, dossierText, isDossierStale, parseDossierSections, pickDossier, sanitizeDossiers,
  upsertDossier, verifyQuotes, type Dossier,
} from '../dossier';
import type { PassageRun } from '../passages';
import { dossierReply } from '../testing/fixtures';

const runs: PassageRun[] = [
  { chapterIdx: 0, startBlock: 1, endBlock: 2, text: '阿岚把刀放下，低声道：“你来做什么？”\n她又说：“别 碰 我。”', score: 3, together: true, first: true, latest: true },
];

function make(at: { chapterIdx: number; blockIdx: number }, over: Partial<Dossier> = {}): Dossier {
  return {
    name: '阿岚', focus: '石九', at, sections: { 性情: '要强', 眼下: '在帐中' }, quotes: [], runs, partial: false,
    model: 'm', promptVersion: DOSSIER_PROMPT_VERSION, createdAt: 1, ...over,
  };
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

describe('isDossierStale / upsertDossier', () => {
  it('之后没读到她的新内容：不用重立；读了一大段或隔了两章：重立', () => {
    const d = make({ chapterIdx: 1, blockIdx: 4 });
    expect(isDossierStale(d, { chapterIdx: 9, blockIdx: 0 }, [])).toBe(false);
    const small: PassageRun = { ...runs[0], text: '短' };
    expect(isDossierStale(d, { chapterIdx: 1, blockIdx: 9 }, [small])).toBe(false);
    expect(isDossierStale(d, { chapterIdx: 3, blockIdx: 0 }, [small])).toBe(true);
    expect(isDossierStale(d, { chapterIdx: 1, blockIdx: 9 }, [{ ...runs[0], text: '长'.repeat(2400) }])).toBe(true);
  });

  it('读者回翻：新立的那一版比旧版都早，也一定留得下来（不然每一轮都要重立）', () => {
    let list: Dossier[] = [];
    for (const c of [4, 7, 10]) list = upsertDossier(list, make({ chapterIdx: c, blockIdx: 0 }));
    list = upsertDossier(list, make({ chapterIdx: 2, blockIdx: 0 }));
    expect(list.map((d) => d.at.chapterIdx)).toEqual([2, 7, 10]);
    expect(pickDossier(list, '阿岚', '石九', { chapterIdx: 2, blockIdx: 0 })?.at.chapterIdx).toBe(2);
  });

  it('同一个人同一侧重最多留最近三版；同一位置的旧版被替换；别人的不动', () => {
    let list: Dossier[] = [make({ chapterIdx: 0, blockIdx: 0 }, { name: '石九', focus: '阿岚' })];
    for (const c of [1, 2, 3, 4]) list = upsertDossier(list, make({ chapterIdx: c, blockIdx: 0 }));
    list = upsertDossier(list, make({ chapterIdx: 4, blockIdx: 0 }, { createdAt: 99 }));
    const mine = list.filter((d) => d.name === '阿岚');
    expect(mine.map((d) => d.at.chapterIdx)).toEqual([2, 3, 4]);
    expect(mine[2].createdAt).toBe(99);
    expect(list.filter((d) => d.name === '石九')).toHaveLength(1);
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
});
