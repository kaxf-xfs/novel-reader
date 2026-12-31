import type { ChatMessage, ChatResult } from '../client';
import { RELATION_KINDS } from '../codex';
import { extractCodex, normalizeRelationKind, type CodexBlock, type RosterEntry } from '../codexExtract';

function block(items: { idx: number; summary: string }[]): CodexBlock {
  return { items };
}

describe('extractCodex', () => {
  it('stamps every idx to the block maxIdx, ignoring any self-reported idx in the LLM JSON', async () => {
    const chat = jest.fn(
      async (): Promise<ChatResult> => ({
        content: JSON.stringify({
          characters: [{ name: '张三', idx: 9999, aliases: [], identity: ['少年侠客'], groups: ['无名派'] }],
          terms: [{ name: '无名剑', category: '物品', def: '一把普通铁剑', idx: 9999 }],
          relations: [{ from: '张三', to: '李四', kind: '同门' }],
        }),
        finishReason: 'stop',
      }),
    );
    const blocks = [block([{ idx: 3, summary: 's3' }, { idx: 5, summary: 's5' }])];
    const [result] = await extractCodex({ chat }, { blocks, roster: [] });
    expect(result.maxIdx).toBe(5);
    expect(result.partial.characters?.[0]).toMatchObject({ name: '张三', firstChapterIdx: 5 });
    expect(result.partial.characters?.[0].identity).toEqual([{ text: '少年侠客', idx: 5 }]);
    expect(result.partial.terms?.[0].def).toEqual([{ text: '一把普通铁剑', idx: 5 }]);
    expect(result.partial.relations?.[0]).toEqual({ from: '张三', to: '李四', kind: '同门', idx: 5 });
  });

  it('a whole block with unparseable JSON degrades to empty, never throws', async () => {
    const chat = jest.fn(async (): Promise<ChatResult> => ({ content: '不是 JSON，抱歉', finishReason: 'stop' }));
    const blocks = [block([{ idx: 1, summary: 's1' }])];
    const [result] = await extractCodex({ chat }, { blocks, roster: [] });
    expect(result.partial).toEqual({ characters: [], terms: [], relations: [] });
  });

  it('drops a single bad entity (missing name) but keeps the rest of the same block', async () => {
    const chat = jest.fn(
      async (): Promise<ChatResult> => ({
        content: JSON.stringify({
          characters: [{ aliases: [] }, { name: '王五', identity: ['配角'] }],
          terms: [],
          relations: [],
        }),
        finishReason: 'stop',
      }),
    );
    const blocks = [block([{ idx: 2, summary: 's2' }])];
    const [result] = await extractCodex({ chat }, { blocks, roster: [] });
    expect(result.partial.characters?.map((c) => c.name)).toEqual(['王五']);
  });

  it('bisects a truncated block into two sub-blocks with their own recomputed maxIdx', async () => {
    const calls: number[] = [];
    const chat = jest.fn(async (messages: ChatMessage[]): Promise<ChatResult> => {
      const userText = messages[1].content;
      calls.push(userText.split('\n').length); // 记录每次调用喂了几条摘要
      if (userText.includes('[2]')) {
        // 父块（两条摘要）永远截断，逼迫二分
        return { content: 'x', finishReason: 'length' };
      }
      return { content: JSON.stringify({ characters: [{ name: 'X' }], terms: [], relations: [] }), finishReason: 'stop' };
    });
    const blocks = [block([{ idx: 3, summary: 's3' }, { idx: 7, summary: 's7' }])];
    const [result] = await extractCodex({ chat }, { blocks, roster: [] });
    expect(calls.length).toBe(3); // 1 次父块（截断）+ 2 次子块
    expect(result.maxIdx).toBe(7); // 顶层结果的 maxIdx 仍是整块的 maxIdx
    expect(result.partial.characters?.length).toBe(2); // 两个子块各贡献一个 X
  });

  it('caps bisection recursion depth so an always-truncated block terminates', async () => {
    const chat = jest.fn(async (): Promise<ChatResult> => ({ content: 'never valid', finishReason: 'length' }));
    const items = Array.from({ length: 20 }, (_, i) => ({ idx: i, summary: `s${i}` }));
    const blocks = [block(items)];
    await expect(extractCodex({ chat }, { blocks, roster: [] })).resolves.toBeDefined();
    // 20 条摘要每次对半分：20→10→5→3→2(depth4 停止细分，直接按当前子块尝试解析)
    // 深度封顶保证了这里不会无限递归/调用数不会失控增长。
    expect(chat.mock.calls.length).toBeLessThan(50);
  });

  it('injects the roster into the prompt when provided, and a fallback note when empty', async () => {
    const chat = jest.fn(async (_messages: ChatMessage[]): Promise<ChatResult> => ({ content: '{}', finishReason: 'stop' }));
    const roster: RosterEntry[] = [{ name: '张三', aliases: ['三公子'] }];
    const blocks = [block([{ idx: 0, summary: 's0' }])];

    await extractCodex({ chat }, { blocks, roster });
    const withRoster = (chat.mock.calls[0][0] as ChatMessage[])[0].content;
    expect(withRoster).toContain('张三');
    expect(withRoster).toContain('三公子');

    await extractCodex({ chat }, { blocks, roster: [] });
    const withoutRoster = (chat.mock.calls[1][0] as ChatMessage[])[0].content;
    expect(withoutRoster).toContain('暂无已知人物名册');
  });
});

// v3（审计第一轮）：提示词约束 + 进合并前的机械清洗 + 截断不许悄悄丢。
describe('extractCodex — v3 关系写法规矩与机械清洗', () => {
  const reply = (o: unknown): ChatResult => ({ content: JSON.stringify(o), finishReason: 'stop' });

  it('提示词里有固定词表（含轻于敌对的「不和」）、说明、方向约定、只记持续关系、别名只收专名', async () => {
    const chat = jest.fn(async (_m: ChatMessage[]): Promise<ChatResult> => reply({}));
    await extractCodex({ chat }, { blocks: [block([{ idx: 0, summary: 's' }])], roster: [] });
    const sys = chat.mock.calls[0][0][0].content;
    for (const kind of RELATION_KINDS) expect(sys).toContain(kind);
    expect(RELATION_KINDS).toContain('不和');
    expect(sys).toContain('"note"');
    expect(sys).toContain('师徒是师→徒');
    expect(sys).toContain('不记一次性的举动');
    expect(sys).toContain('只写最后的样子');
    expect(sys).toContain('aliases 只收这个人专有的叫法');
  });

  it('别名：这里只拦泛称和自己的名字；撞到名册里别人、同批别人的原样交给合并去判（复审 B1）', async () => {
    const roster: RosterEntry[] = [
      { name: '希露菲', aliases: ['希露弗'] },
      { name: '鲁迪乌斯', aliases: ['鲁迪'] },
    ];
    const chat = jest.fn(async (): Promise<ChatResult> =>
      reply({
        characters: [
          { name: '鲁迪', aliases: ['希露弗', '哥哥', '主角', '鲁迪乌斯', '泥沼', '艾莉丝', '我'] },
          { name: '艾莉丝', aliases: ['红发狂犬', '大小姐', '鲁迪'] },
        ],
      }),
    );
    const [r] = await extractCodex({ chat }, { blocks: [block([{ idx: 4, summary: 's' }])], roster });
    const aliases = (name: string) => r.partial.characters?.find((c) => c.name === name)?.aliases.map((a) => a.text);
    // 「希露弗」是名册里希露菲的别名、「艾莉丝」是同批另一个人：以前在这里删，结果合并靠别名认人的规则
    // 全用不上。现在留着，收不收由 mergeCodex 的 acceptAliases 定（见 codexPipeline.test.ts）。
    expect(aliases('鲁迪')).toEqual(['希露弗', '鲁迪乌斯', '泥沼', '艾莉丝']);
    expect(aliases('艾莉丝')).toEqual(['红发狂犬', '鲁迪']);
  });

  it('别名：和自己名字一样的、重复的不要', async () => {
    const chat = jest.fn(async (): Promise<ChatResult> =>
      reply({ characters: [{ name: '韩立', aliases: ['韩立', '厉飞雨', '厉飞雨', '二愣子'] }] }),
    );
    const [r] = await extractCodex({ chat }, { blocks: [block([{ idx: 4, summary: 's' }])], roster: [] });
    expect(r.partial.characters?.[0].aliases.map((a) => a.text)).toEqual(['厉飞雨', '二愣子']);
  });

  it('亲属词（复审 S6）：堂表、舅甥、婆媳这类也收；带括注 / 另有说明时「父子」这层意思不丢', () => {
    expect(normalizeRelationKind('父子（亲生）')).toEqual({ kind: '亲属', note: '父子，亲生' });
    expect(normalizeRelationKind('父子', '亲生')).toEqual({ kind: '亲属', note: '父子，亲生' });
    expect(normalizeRelationKind('父子', '表面父子，实为仇人')).toEqual({ kind: '亲属', note: '表面父子，实为仇人' });
    expect(normalizeRelationKind('父子', '父子')).toEqual({ kind: '亲属', note: '父子' });
    expect(normalizeRelationKind('亲属（父子）')).toEqual({ kind: '亲属', note: '父子' });
    for (const w of ['堂兄弟', '表姐妹', '舅甥', '姑侄', '婆媳', '翁婿', '父母', '养父女', '姐弟']) {
      expect(normalizeRelationKind(w)).toEqual({ kind: '亲属', note: w });
    }
    expect(normalizeRelationKind('家族')).toEqual({ kind: '亲属', note: '家族' });
    expect(normalizeRelationKind('家族', '叔侄')).toEqual({ kind: '亲属', note: '叔侄' });
    expect(normalizeRelationKind('师徒（记名弟子）')).toEqual({ kind: '师徒', note: '记名弟子' });
  });

  it('「师父 / 师傅 / 徒弟」不收（复审 S6）：`A → B：师父` 看不出谁是师父，收了师徒树有一半会挂反', () => {
    expect(normalizeRelationKind('师父')).toBeNull();
    expect(normalizeRelationKind('师傅')).toBeNull();
    expect(normalizeRelationKind('徒弟')).toBeNull();
    expect(normalizeRelationKind('师生')).toEqual({ kind: '师徒' }); // 词序就是方向，照收
  });

  it('同一块里同一对人的两条「亲属」说明不同：都留下（和合并的去重键一致）；别的关系同一对只留一条', async () => {
    const chat = jest.fn(async (): Promise<ChatResult> =>
      reply({
        characters: [{ name: '艾伦' }, { name: '艾莉丝' }],
        relations: [
          { from: '艾伦', to: '艾莉丝', kind: '亲属', note: '父女', evidence: '艾伦是艾莉丝的父亲' },
          { from: '艾伦', to: '艾莉丝', kind: '亲属', note: '兄妹', evidence: '艾伦和艾莉丝其实是兄妹' },
          { from: '艾伦', to: '艾莉丝', kind: '亲属', note: '兄妹', evidence: '艾伦和艾莉丝其实是兄妹' },
          { from: '艾伦', to: '艾莉丝', kind: '朋友', note: '青梅竹马' },
          { from: '艾伦', to: '艾莉丝', kind: '朋友', note: '同窗' },
        ],
      }),
    );
    const summary = ['- 旁人以为艾伦是艾莉丝的父亲。', '- 艾伦和艾莉丝其实是兄妹。'].join('\n');
    const [r] = await extractCodex({ chat }, { blocks: [block([{ idx: 7, summary }])], roster: [] });
    expect(r.partial.relations).toEqual([
      { from: '艾伦', to: '艾莉丝', kind: '亲属', note: '父女', idx: 7 },
      { from: '艾伦', to: '艾莉丝', kind: '亲属', note: '兄妹', idx: 7 },
      { from: '艾伦', to: '艾莉丝', kind: '朋友', note: '青梅竹马', idx: 7 },
    ]);
  });

  it('关系：词表外的、自己对自己的不要；说明留在 note；括注和常见旧写法收进词表', async () => {
    const chat = jest.fn(async (): Promise<ChatResult> =>
      reply({
        characters: [{ name: '墨大夫' }, { name: '韩立' }, { name: '张铁' }],
        relations: [
          { from: '墨大夫', to: '韩立', kind: '师徒', note: '表面师徒，暗中利用' },
          { from: '韩立', to: '张铁', kind: '举起其手摆胜利姿态' },
          { from: '韩立', to: '韩立', kind: '朋友' },
          { from: '墨大夫', to: '张铁', kind: '师徒（记名弟子）' },
          { from: '韩立', to: '张铁', kind: '父子', evidence: '韩立与张铁是父子' },
          { from: '张铁', to: '韩立', kind: '不和', note: '不和' },
          { from: '张铁', to: '墨大夫', kind: '仇敌' },
        ],
      }),
    );
    const [r] = await extractCodex({ chat }, { blocks: [block([{ idx: 7, summary: '- 韩立与张铁是父子。' }])], roster: [] });
    expect(r.partial.relations).toEqual([
      { from: '墨大夫', to: '韩立', kind: '师徒', note: '表面师徒，暗中利用', idx: 7 },
      { from: '墨大夫', to: '张铁', kind: '师徒', note: '记名弟子', idx: 7 },
      { from: '韩立', to: '张铁', kind: '亲属', note: '父子', idx: 7 },
      { from: '张铁', to: '韩立', kind: '不和', idx: 7 },
      { from: '张铁', to: '墨大夫', kind: '敌对', idx: 7 },
    ]);
    expect(r.missedIdx).toBeUndefined();
  });

  it('v4 提示词：亲属只收明写的、单边称谓、要带 evidence；方向放开只对亲属；名册不带势力', async () => {
    const chat = jest.fn(async (_m: ChatMessage[]): Promise<ChatResult> => reply({}));
    const roster: RosterEntry[] = [{ name: '孙师兄', aliases: ['孙二狗'] }, { name: '柳鸣', aliases: [] }];
    await extractCodex({ chat }, { blocks: [block([{ idx: 0, summary: 's' }])], roster });
    const sys = chat.mock.calls[0][0][0].content;
    expect(sys).toContain('只在小结里明写了这层关系时才记');
    expect(sys).toContain('称呼（叔父、父亲大人、哥哥、师兄）');
    expect(sys).toContain('「from 是 to 的什么人」');
    expect(sys).toContain('"evidence"');
    expect(sys).not.toContain('亲属是长→幼'); // 方向不再靠模型守约定
    // 第二轮第 2 步：师徒 / 主仆 / 上下级的方向不许被第 7 条带歪
    expect(sys).toContain('方向：师徒是师→徒，主仆是主→仆，上下级是上→下，其余随意（亲属见第 7 条）');
    expect(sys).toContain('7. 这一条只对亲属；师徒、主仆、上下级照第 4 条，师父、主人、上级写在 from。');
    expect(sys).toContain('亲属谁写在 from 都可以');
    expect(sys).toContain('如「门主与弟子」');
    expect(sys).not.toContain('同门师兄弟'); // note 的举例不用亲属词
    // F10 拿掉：名册不带势力，提示词里也不提方括号
    expect(sys).toContain('\n- 孙师兄（别名：孙二狗）');
    expect(sys).toContain('\n- 柳鸣');
    expect(sys).not.toContain('［');
    expect(sys).not.toContain('方括号');
  });

  it('亲属说明是晚辈一头的称谓：两头对调，存成长 → 幼；长辈一头的称谓不动', async () => {
    const summary = ['- 艾伦是希尔达的儿子，希尔达是他生母。', '- 菲利普是艾伦的父亲。', '- 艾莉丝是艾伦的亲妹妹。'].join('\n');
    const chat = jest.fn(async (): Promise<ChatResult> =>
      reply({
        characters: [{ name: '艾伦' }, { name: '希尔达' }, { name: '菲利普' }, { name: '艾莉丝' }],
        relations: [
          { from: '艾伦', to: '希尔达', kind: '亲属', note: '儿子', evidence: '艾伦是希尔达的儿子，希尔达是他生母' },
          { from: '菲利普', to: '艾伦', kind: '亲属', note: '父亲', evidence: '菲利普是艾伦的父亲' },
          { from: '艾莉丝', to: '艾伦', kind: '亲属', note: '妹妹', evidence: '艾莉丝是艾伦的亲妹妹' },
        ],
      }),
    );
    const [r] = await extractCodex({ chat }, { blocks: [block([{ idx: 7, summary }])], roster: [] });
    expect(r.partial.relations).toEqual([
      { from: '希尔达', to: '艾伦', kind: '亲属', note: '母亲', idx: 7 },
      { from: '菲利普', to: '艾伦', kind: '亲属', note: '父亲', idx: 7 },
      { from: '艾伦', to: '艾莉丝', kind: '亲属', note: '兄姐', idx: 7 }, // 出处里看不出是哥哥还是姐姐，不猜
    ]);
    expect(r.rejected).toBeUndefined();
    // 出处只用来核对，不进图鉴
    expect(JSON.stringify(r.partial)).not.toContain('evidence');
  });

  it('亲属 / 夫妻 / 恋人没有出处、出处不是小结原文、出处对不上：不收，记在 rejected 里；别的关系不用出处', async () => {
    const summary = ['- 出场人物：艾伦（菲利普长子）、保罗（艾伦称“叔父”）、鲁迪乌斯。', '- 保罗与塞妮丝是夫妻。'].join('\n');
    const chat = jest.fn(async (): Promise<ChatResult> =>
      reply({
        characters: [{ name: '艾伦' }, { name: '保罗' }, { name: '塞妮丝' }, { name: '鲁迪乌斯' }],
        relations: [
          { from: '保罗', to: '艾伦', kind: '亲属', note: '父亲', evidence: '保罗（艾伦称“叔父”）' },
          { from: '塞妮丝', to: '艾伦', kind: '亲属', note: '母亲' },
          { from: '艾伦', to: '鲁迪乌斯', kind: '亲属', note: '哥哥', evidence: '艾伦是鲁迪乌斯的哥哥' },
          { from: '保罗', to: '塞妮丝', kind: '夫妻', evidence: '保罗与塞妮丝是夫妻' },
          { from: '艾伦', to: '鲁迪乌斯', kind: '同伴', note: '一起练剑' },
        ],
      }),
    );
    const [r] = await extractCodex({ chat }, { blocks: [block([{ idx: 71, summary }])], roster: [] });
    expect(r.partial.relations).toEqual([
      { from: '保罗', to: '塞妮丝', kind: '夫妻', idx: 71 },
      { from: '艾伦', to: '鲁迪乌斯', kind: '同伴', note: '一起练剑', idx: 71 },
    ]);
    expect(r.rejected?.map((x) => `${x.from}→${x.to}:${x.reason}`)).toEqual(['保罗→艾伦:no-cue', '塞妮丝→艾伦:no-evidence', '艾伦→鲁迪乌斯:not-in-summary']);
  });

  it('出处里的人可以用名册里的别名写（小结写「鲁迪」，名册是鲁迪乌斯）', async () => {
    const roster: RosterEntry[] = [{ name: '鲁迪乌斯', aliases: ['鲁迪'] }, { name: '保罗', aliases: [] }];
    const chat = jest.fn(async (): Promise<ChatResult> =>
      reply({ characters: [], relations: [{ from: '保罗', to: '鲁迪乌斯', kind: '亲属', note: '父亲', evidence: '保罗是鲁迪的父亲' }] }),
    );
    const [r] = await extractCodex({ chat }, { blocks: [block([{ idx: 3, summary: '- 保罗是鲁迪的父亲。' }])], roster });
    expect(r.partial.relations).toEqual([{ from: '保罗', to: '鲁迪乌斯', kind: '亲属', note: '父亲', idx: 3 }]);
  });

  it('身份里没有出处的亲属说法去掉，别的身份留着', async () => {
    const summary = '- 出场人物：艾伦（菲利普长子）、保罗（艾伦称“叔父”，下级骑士）。';
    const chat = jest.fn(async (): Promise<ChatResult> =>
      reply({
        characters: [
          { name: '保罗', identity: ['艾伦之父', '下级骑士'] },
          { name: '艾伦', identity: ['菲利普长子'] },
          { name: '菲利普', identity: ['罗亚市市长'] },
        ],
      }),
    );
    const [r] = await extractCodex({ chat }, { blocks: [block([{ idx: 71, summary }])], roster: [] });
    const identity = (name: string) => r.partial.characters?.find((c) => c.name === name)?.identity.map((x) => x.text);
    expect(identity('保罗')).toEqual(['下级骑士']);
    expect(identity('艾伦')).toEqual(['菲利普长子']);
    expect(r.identityCut).toEqual([{ name: '保罗', before: '艾伦之父', after: '' }]);
  });

  it('名册里是同一个人的两个叫法之间的关系算自己对自己，不要', async () => {
    const chat = jest.fn(async (): Promise<ChatResult> =>
      reply({ characters: [], relations: [{ from: '鲁迪', to: '鲁迪乌斯', kind: '朋友' }] }),
    );
    const roster: RosterEntry[] = [{ name: '鲁迪乌斯', aliases: ['鲁迪'] }];
    const [r] = await extractCodex({ chat }, { blocks: [block([{ idx: 1, summary: 's' }])], roster });
    expect(r.partial.relations).toEqual([]);
  });
});

describe('extractCodex — 截断 / 坏 JSON 不悄悄丢', () => {
  const TRUNCATED =
    '{"characters":[{"name":"詹姆士","identity":["伯雷亚斯家当主"],"events":["被艾伦斩首"]},{"name":"艾伦","identity":["长子"]},{"name":"半截人物","iden';

  it('单章仍截断：重试一次；还截断就留下已经写完整的条目，并把这一章记进 missedIdx', async () => {
    const chat = jest.fn(async (): Promise<ChatResult> => ({ content: TRUNCATED, finishReason: 'length' }));
    const [r] = await extractCodex({ chat }, { blocks: [block([{ idx: 303, summary: 's' }])], roster: [] });
    expect(chat).toHaveBeenCalledTimes(2);
    expect(r.partial.characters?.map((c) => c.name)).toEqual(['詹姆士', '艾伦']); // 写到一半的那个不要
    expect(r.partial.characters?.[0].events).toEqual([{ text: '被艾伦斩首', idx: 303 }]);
    expect(r.missedIdx).toEqual([303]);
  });

  it('重试成功：用完整的那次，不记漏章', async () => {
    let n = 0;
    const chat = jest.fn(async (): Promise<ChatResult> => {
      n += 1;
      return n === 1
        ? { content: TRUNCATED, finishReason: 'length' }
        : { content: JSON.stringify({ characters: [{ name: '詹姆士' }, { name: '艾伦' }, { name: '希尔达' }] }), finishReason: 'stop' };
    });
    const [r] = await extractCodex({ chat }, { blocks: [block([{ idx: 9, summary: 's' }])], roster: [] });
    expect(r.partial.characters?.map((c) => c.name)).toEqual(['詹姆士', '艾伦', '希尔达']);
    expect(r.missedIdx).toBeUndefined();
  });

  it('两次截断取抢救出条目更多的那次；terms / relations 写完的也留下', async () => {
    let n = 0;
    const chat = jest.fn(async (): Promise<ChatResult> => {
      n += 1;
      return n === 1
        ? { content: '{"characters":[{"name":"甲"}', finishReason: 'length' }
        : {
            content: '{"characters":[{"name":"甲"},{"name":"乙"}],"terms":[{"name":"水神流","category":"功法","def":"剑术流派"}],"relations":[{"from":"甲","to":"乙","kind":"朋友"},{"from":"乙","to"',
            finishReason: 'length',
          };
    });
    const [r] = await extractCodex({ chat }, { blocks: [block([{ idx: 2, summary: 's' }])], roster: [] });
    expect(r.partial.characters?.map((c) => c.name)).toEqual(['甲', '乙']);
    expect(r.partial.terms?.map((t) => t.name)).toEqual(['水神流']);
    expect(r.partial.relations).toEqual([{ from: '甲', to: '乙', kind: '朋友', idx: 2 }]);
    expect(r.missedIdx).toEqual([2]);
  });

  it('坏 JSON（没截断）：重试一次，还不行就记下这一块的所有章', async () => {
    const chat = jest.fn(async (): Promise<ChatResult> => ({ content: '不是 JSON，抱歉', finishReason: 'stop' }));
    const [r] = await extractCodex({ chat }, { blocks: [block([{ idx: 5, summary: 'a' }, { idx: 6, summary: 'b' }])], roster: [] });
    expect(chat).toHaveBeenCalledTimes(2);
    expect(r.partial).toEqual({ characters: [], terms: [], relations: [] });
    expect(r.missedIdx).toEqual([5, 6]);
  });

  it('字符串里的括号和转义引号不会把抢救切错位置', async () => {
    const content = '{"characters":[{"name":"甲","identity":["自称\\"天下第一}]\\"的人"]},{"name":"乙","identity":["半';
    const chat = jest.fn(async (): Promise<ChatResult> => ({ content, finishReason: 'length' }));
    const [r] = await extractCodex({ chat }, { blocks: [block([{ idx: 1, summary: 's' }])], roster: [] });
    expect(r.partial.characters?.map((c) => c.name)).toEqual(['甲']);
    expect(r.partial.characters?.[0].identity[0].text).toBe('自称"天下第一}]"的人');
  });
});

describe('extractCodex — 代码判方向（上下级 / 主仆 / 师徒）', () => {
  const reply = (o: unknown): ChatResult => ({ content: JSON.stringify(o), finishReason: 'stop' });

  it('说明写明 from 在下的对调，记进 directionFixed；写法拿不准的原样', async () => {
    const chat = jest.fn(async (): Promise<ChatResult> =>
      reply({
        characters: [{ name: '叶老' }, { name: '钟灵道' }, { name: '周平' }, { name: '吴安' }, { name: '燕歌' }],
        relations: [
          { from: '叶老', to: '钟灵道', kind: '上下级', note: '管事与掌门' },
          { from: '周平', to: '吴安', kind: '上下级', note: '周平受雇于吴安' },
          { from: '吴安', to: '燕歌', kind: '师徒', note: '大弟子' },
          { from: '燕歌', to: '周平', kind: '上下级', note: '麾下' },
        ],
      }),
    );
    const [r] = await extractCodex({ chat }, { blocks: [block([{ idx: 4, summary: 's' }])], roster: [] });
    expect(r.partial.relations).toEqual([
      { from: '钟灵道', to: '叶老', kind: '上下级', note: '管事与掌门', idx: 4 },
      { from: '吴安', to: '周平', kind: '上下级', note: '周平受雇于吴安', idx: 4 },
      { from: '吴安', to: '燕歌', kind: '师徒', note: '大弟子', idx: 4 },
      { from: '周平', to: '燕歌', kind: '上下级', note: '麾下', idx: 4 },
    ]);
    expect(r.directionFixed?.map((d) => `${d.from}>${d.to}:${d.rule}`)).toEqual(['钟灵道>叶老:A', '吴安>周平:B', '周平>燕歌:C']);
  });

  it('名册里的别名也认（说明里写的是别名）', async () => {
    const chat = jest.fn(async (): Promise<ChatResult> =>
      reply({ characters: [{ name: '白羽笙' }], relations: [{ from: '白羽笙', to: '帝夕颜', kind: '上下级', note: '女帝最信任的将领' }] }),
    );
    const roster: RosterEntry[] = [{ name: '帝夕颜', aliases: ['女帝'] }];
    const [r] = await extractCodex({ chat }, { blocks: [block([{ idx: 4, summary: 's' }])], roster });
    expect(r.partial.relations).toEqual([{ from: '帝夕颜', to: '白羽笙', kind: '上下级', note: '女帝最信任的将领', idx: 4 }]);
  });

  it('同一块里同一对人、同一类关系两个方向都有：只留先写的那条（对调之后再比）', async () => {
    const chat = jest.fn(async (): Promise<ChatResult> =>
      reply({
        characters: [{ name: '魏虎' }, { name: '吕坤平' }, { name: '甲' }, { name: '乙' }],
        relations: [
          { from: '魏虎', to: '吕坤平', kind: '上下级', note: '头领与部将' },
          { from: '吕坤平', to: '魏虎', kind: '上下级', note: '听他调度' },
          { from: '甲', to: '乙', kind: '上下级', note: '管事与掌门' }, // 对调成 乙 → 甲
          { from: '乙', to: '甲', kind: '上下级', note: '掌门与管事' }, // 和上面那条重复
          { from: '甲', to: '乙', kind: '主仆', note: '另一类关系，照留' },
          { from: '乙', to: '甲', kind: '朋友' },
          { from: '甲', to: '乙', kind: '朋友' }, // 别的关系不在这条规矩里
        ],
      }),
    );
    const [r] = await extractCodex({ chat }, { blocks: [block([{ idx: 4, summary: 's' }])], roster: [] });
    expect(r.partial.relations?.map((x) => `${x.from}>${x.to}:${x.kind}`)).toEqual([
      '魏虎>吕坤平:上下级', '乙>甲:上下级', '甲>乙:主仆', '乙>甲:朋友', '甲>乙:朋友',
    ]);
  });

  it('亲属和负面类不归这条规则管：说明再像也不动、条数不变', async () => {
    const relations = [
      { from: '周平', to: '吴安', kind: '敌对', note: '管事与掌门' },
      { from: '周平', to: '吴安', kind: '不和', note: '麾下' },
      { from: '周平', to: '吴安', kind: '竞争', note: '周平受雇于吴安' },
      { from: '周平', to: '吴安', kind: '同门', note: '弟子与掌门' },
      { from: '吴安', to: '周平', kind: '敌对', note: '掌门与管事' },
      { from: '周平', to: '吴安', kind: '亲属', note: '父亲', evidence: '周平是吴安的父亲' },
    ];
    const chat = jest.fn(async (): Promise<ChatResult> => reply({ characters: [{ name: '周平' }, { name: '吴安' }], relations }));
    const blocks = [block([{ idx: 4, summary: '- 周平是吴安的父亲。' }])];
    const [on] = await extractCodex({ chat }, { blocks, roster: [] });
    const [off] = await extractCodex({ chat }, { blocks, roster: [], direction: { off: true } });
    expect(on.partial.relations).toEqual(off.partial.relations);
    expect(on.partial.relations).toHaveLength(6);
    expect(on.directionFixed).toBeUndefined();
  });

  it('开关：off 整个不判；第 5 条（nameHint）默认关', async () => {
    const chat = jest.fn(async (): Promise<ChatResult> =>
      reply({
        characters: [{ name: '胖子' }, { name: '王门主' }, { name: '叶老' }, { name: '钟灵道' }],
        relations: [
          { from: '胖子', to: '王门主', kind: '上下级', note: '门主与贴身亲信' },
          { from: '叶老', to: '钟灵道', kind: '上下级', note: '管事与掌门' },
        ],
      }),
    );
    const blocks = [block([{ idx: 4, summary: 's' }])];
    const pairs = (r: { partial: { relations?: { from: string; to: string }[] } }) => r.partial.relations?.map((x) => `${x.from}>${x.to}`);
    expect(pairs((await extractCodex({ chat }, { blocks, roster: [] }))[0])).toEqual(['胖子>王门主', '钟灵道>叶老']);
    expect(pairs((await extractCodex({ chat }, { blocks, roster: [], direction: { off: true } }))[0])).toEqual(['胖子>王门主', '叶老>钟灵道']);
    expect(pairs((await extractCodex({ chat }, { blocks, roster: [], direction: { nameHint: true } }))[0])).toEqual(['王门主>胖子', '钟灵道>叶老']);
  });
});
