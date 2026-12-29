import { DOSSIER_PROMPT_VERSION, type Dossier } from '../dossier';
import {
  CHAT_HISTORY_BUDGET, cardToStep, cardsMessages, chatMessages, chatNudge, chatSystem, parseCards, parseIdeas, premiseIdeasMessages,
  rareSelfTerms, scrubSelfTerms, storyMessages, storyNudge, storySystem, type PromptContext,
} from '../prompts';
import type { RoleplayTurn } from '../types';
import { seedBook } from '../testing/fixtures';

const b = seedBook([{ title: '第一章 初见', blocks: ['阿岚掀开帐帘。', '石九抬头。'] }]);

function dossier(name: string, focus: string, text: string): Dossier {
  return {
    name, focus, at: { chapterIdx: 0, blockIdx: 2 },
    sections: { 性情: `${name}要强`, 身子与情事: `${name}怕痒`, 眼下: '在帐中' },
    quotes: name === '阿岚' ? ['你来做什么？'] : [],
    runs: [{ chapterIdx: 0, startBlock: 1, endBlock: 1, text, score: 1, together: true, first: true, latest: true }],
    partial: false, model: 'm', promptVersion: DOSSIER_PROMPT_VERSION, createdAt: 1,
  };
}

const ctx: PromptContext = {
  bookTitle: '测试小说',
  chapters: b.chapters,
  target: dossier('阿岚', '石九', '阿岚掀开帐帘。'),
  persona: { kind: 'book', name: '石九' },
  personaDossier: dossier('石九', '阿岚', '石九抬头。'),
  recent: '〔第一章 初见〕\n石九抬头。',
};

let n = 0;
function turn(role: 'user' | 'assistant', text: string, over: Partial<RoleplayTurn> = {}): RoleplayTurn {
  n += 1;
  return {
    id: `t${n}`, role, kind: role === 'user' ? 'say' : 'reply', text, status: 'done', createdAt: n, pos: { chapterIdx: 0, blockIdx: 2 }, ...over,
  };
}

describe('chatSystem', () => {
  const sys = chatSystem(ctx);

  it('带上小传、原文、原话、对方的小传和读到的位置', () => {
    expect(sys).toContain('【阿岚】\n〔性情〕阿岚要强\n〔身子与情事〕阿岚怕痒');
    expect(sys).toContain('【书里的阿岚（原文）】');
    expect(sys).toContain('〔第一章 初见〕\n阿岚掀开帐帘。');
    expect(sys).toContain('「你来做什么？」');
    expect(sys).toContain('【石九】\n〔性情〕石九要强');
    expect(sys).toContain('【读者读到这里】');
    expect(sys).toContain('读者没有另外交代');
  });

  it('读者代入的人的小传是简版（不带身子与情事）', () => {
    expect(sys).not.toContain('石九怕痒');
  });

  it('两条硬线都在：读到的位置之后不写；情色不许淡化', () => {
    expect(sys).toContain('那之后的情节还没有发生');
    expect(sys).toContain('严禁以任何理由淡化、略写、一笔带过');
    expect(sys).toContain('书里还没成年的人物，不写进任何情事里');
    expect(sys).toContain('你不替石九开口、不替石九动手、不替石九拿主意');
  });

  it('本名不在「不重复」之列；书里说过的词嘴上照说，羞写在语气上', () => {
    expect(sys).toContain('身子和动作的本名不在此列');
    expect(sys).toContain('阿岚在书里亲口说过的那类词，现在就说得出口');
    expect(sys).toContain('羞写在语气、停顿和神情上');
    expect(chatNudge(ctx)).toContain('提到几回叫几回');
  });

  it('人物只知道自己在场的和被告诉过的', () => {
    expect(sys).toContain('不在场、也没人告诉过的事');
    expect(sys).not.toContain('全都亲身经历过');
  });

  it('闲话也带色；腔调以原文为准，偶尔出现的说法不当口头禅', () => {
    expect(sys).toContain('闲话就短，可也不是素的');
    expect(sys).toContain('两边对不上时信原文');
    expect(sys).toContain('只出现过一两回的');
    expect(sys).toContain('一场里至多带出一回');
    expect(chatNudge(ctx)).toContain('叫人和自称照原文里的分量');
  });

  it('读者的话多是语音转写：照意思懂、不纠正；叙述不用「你」；时间地点照情境；要做的事真做起来', () => {
    expect(sys).toContain('同音错字');
    expect(sys).toContain('不挑字眼、不纠正，也不因此答偏');
    expect(sys).toContain('「你」只出现在引号里的话中');
    expect(sys).toContain('离书里那些事过去了多久');
    expect(chatNudge(ctx)).toContain('篇幅大半花在做的过程和阿岚的滋味上');
    expect(chatNudge(ctx)).toContain('写长写足');
    expect(chatNudge(ctx)).toContain('不照前几回的长短');
  });

  it('原文只出现一两回的叫法：这一场说过一回以后，落笔提醒点名不再说；没说过不点名', () => {
    const rareCtx: PromptContext = {
      ...ctx,
      target: { ...ctx.target, sections: { ...ctx.target.sections, 称呼: '叫石九“呆子”（原文 1 回），自称“我”（原文 30 回）。' } },
    };
    const turns = [turn('user', '你好'), turn('assistant', '“呆子，”阿岚笑道，“我在这。”'), turn('user', '再说一遍')];
    const nudge = chatMessages(rareCtx, turns).at(-1)!.content;
    expect(nudge).toContain('「呆子」在原文里只出现过一两回，这一场阿岚已经说过了，这一回阿岚嘴里不再出现，自称和叫人换回原文里常用的');
    expect(nudge).not.toContain('「我」');
    expect(chatMessages(rareCtx, [turn('user', '你好')]).at(-1)!.content).not.toContain('呆子');
  });

  it('代词不写死：对方、读者代入的人都用名字叫（换成男对方、女读者也成立）', () => {
    for (const text of [sys, chatNudge(ctx), storySystem(ctx), storyNudge(ctx)]) expect(text).not.toMatch(/[她他]/);
    const turns = [turn('user', '夜里，帐中', { kind: 'premise' }), turn('assistant', '刚写完的正文', { kind: 'prose' })];
    for (const m of [...cardsMessages(ctx, turns), ...premiseIdeasMessages(ctx)]) {
      if (m.role === 'system') expect(m.content).not.toMatch(/[她他]/);
    }
    const custom = chatSystem({ ...ctx, persona: { kind: 'custom', name: '老马', note: '伙房的伙夫' }, personaDossier: null });
    expect(custom).not.toMatch(/[她他]/);
  });

  it('不给编号清单和可选模板（模型会照抄）', () => {
    expect(sys).not.toMatch(/(^|\n)\s*(\d+[.、)]|[-*•])\s/);
    expect(sys).not.toContain('例如');
    expect(sys).not.toContain('比如');
  });

  it('读者交代了情境就用读者的', () => {
    expect(chatSystem(ctx, '傍晚，河边')).toContain('读者交代的情境：傍晚，河边');
  });

  it('读者自己设的人：用读者的设定，不编小传', () => {
    const custom = chatSystem({ ...ctx, persona: { kind: 'custom', name: '老马', note: '伙房的伙夫' }, personaDossier: null });
    expect(custom).toContain('老马不是书里原有的人物');
    expect(custom).toContain('读者的设定：伙房的伙夫');
    expect(custom).not.toContain('石九要强');
  });
});

describe('chatMessages', () => {
  it('system + 历史 + 读者刚说的话 + 落笔处的提醒', () => {
    const msgs = chatMessages(ctx, [turn('user', '在吗'), turn('assistant', '在。'), turn('user', '过来')]);
    expect(msgs.map((m) => m.role)).toEqual(['system', 'user', 'assistant', 'user', 'system']);
    expect(msgs[3].content).toBe('过来');
    expect(msgs[4].content).toBe(chatNudge(ctx));
  });

  it('没写成的回应不带；因此连着的两句读者的话并成一条', () => {
    const msgs = chatMessages(ctx, [turn('user', '一'), turn('assistant', '半截', { status: 'stopped' }), turn('user', '二')]);
    expect(msgs.map((m) => m.role)).toEqual(['system', 'user', 'system']);
    expect(msgs[1].content).toBe('一\n二');
  });

  it('请对方先开口：给一句说明，不是空消息', () => {
    const msgs = chatMessages(ctx, [turn('user', '', { kind: 'open' })]);
    expect(msgs[1].content).toContain('由阿岚先起头');
  });

  it('历史超出预算：丢最久远的，最近的一定在', () => {
    const big = '长'.repeat(CHAT_HISTORY_BUDGET / 2);
    const msgs = chatMessages(ctx, [turn('user', '最早'), turn('assistant', big), turn('user', '中间'), turn('assistant', big), turn('user', '最新')]);
    const body = msgs.slice(1, -1);
    expect(body[body.length - 1].content).toBe('最新');
    expect(body.some((m) => m.content === '最早')).toBe(false);
    expect(body[0].role).toBe('user');
  });
});

describe('storyMessages', () => {
  it('第一段：只有由头', () => {
    const msgs = storyMessages(ctx, [turn('user', '夜里，帐中', { kind: 'premise' })]);
    expect(msgs.map((m) => m.role)).toEqual(['system', 'user', 'system']);
    expect(msgs[1].content).toBe('由头：夜里，帐中');
    expect(msgs[2].content).toBe(storyNudge(ctx));
  });

  it('后面的段：上一段带全文，更早的只带梗概', () => {
    const turns = [
      turn('user', '夜里，帐中', { kind: 'premise' }),
      turn('assistant', '第一段正文'.repeat(50), { kind: 'prose', summary: '第一段的梗概' }),
      turn('user', '换到河边', { kind: 'card' }),
      turn('assistant', '第二段正文', { kind: 'prose', summary: '第二段的梗概' }),
      turn('user', '天亮了', { kind: 'custom' }),
    ];
    const msgs = storyMessages(ctx, turns);
    expect(msgs.map((m) => m.role)).toEqual(['system', 'user', 'assistant', 'user', 'system']);
    expect(msgs[1].content).toBe('【这篇番外前面的经过】\n由头：夜里，帐中\n写成的那一段：第一段的梗概\n\n下一步：换到河边');
    expect(msgs[1].content).not.toContain('第一段正文');
    expect(msgs[2].content).toBe('第二段正文');
    expect(msgs[3].content).toBe('下一步：天亮了');
  });

  it('第二段：由头只出现一次（它是上一段的那句话，不再算进「前面的经过」）', () => {
    const msgs = storyMessages(ctx, [
      turn('user', '夜里，帐中', { kind: 'premise' }),
      turn('assistant', '第一段正文', { kind: 'prose', summary: '梗概' }),
      turn('user', '换到河边', { kind: 'card' }),
    ]);
    expect(msgs[1].content).toBe('由头：夜里，帐中');
    expect(msgs[2].content).toBe('第一段正文');
  });

  it('上一段没写成（被停下）：不带那半截，接着更早的那一段写', () => {
    const msgs = storyMessages(ctx, [
      turn('user', '夜里，帐中', { kind: 'premise' }),
      turn('assistant', '第一段正文', { kind: 'prose' }),
      turn('user', '换到河边', { kind: 'card' }),
      turn('assistant', '半截', { kind: 'prose', status: 'stopped' }),
      turn('user', '还是回帐里', { kind: 'custom' }),
    ]);
    expect(msgs.map((m) => m.role)).toEqual(['system', 'user', 'assistant', 'user', 'system']);
    expect(msgs[2].content).toBe('第一段正文');
    expect(msgs.map((m) => m.content).join('\n')).not.toContain('半截');
    expect(msgs[3].content).toBe('下一步：还是回帐里');
  });

  it('storySystem：两条硬线 + 不替读者收场', () => {
    const sys = storySystem(ctx);
    expect(sys).toContain('那之后的情节还没有发生');
    expect(sys).toContain('严禁以任何理由淡化、略写、暗场带过或提前收场');
    expect(sys).toContain('不替读者收场');
    expect(sys).toContain('读者代入的是石九');
    expect(sys).toContain('严禁以任何理由淡化');
    expect(sys).toContain('不在场的事');
    expect(sys).not.toMatch(/(^|\n)\s*(\d+[.、)]|[-*•])\s/);
  });

  it('番外不越过读者那一步：推到哪由读者定，转折留给读者；情色护栏不动', () => {
    const sys = storySystem(ctx);
    expect(sys).toContain('这一段往前推到哪、推向哪，由读者这一句定');
    expect(sys).toContain('谁对谁用强、两人的关系怎么翻过去，都留给读者定');
    expect(sys).toContain('再上头也还是这个人会做的事');
    expect(storyNudge(ctx)).toContain('石九不追、不加码、不动粗、不再开口磨，两人的关系怎么翻也不写——那都是读者的下一步，写到跟前就停');
    expect(storyNudge(ctx)).toContain('替读者接着走，等于抢了读者的棋');
    expect(storyNudge(ctx)).toContain('叙述里身子和动作都叫这本书里的本名');
    // 改的是「别越过读者」，不是「写轻点」
    expect(sys).toContain('严禁以任何理由淡化、略写、暗场带过或提前收场');
    expect(sys).toContain('上了头要激烈');
  });

  it('番外里对方有主观能动性：读者的话是打算不是结果，不预设松口，也不逢事就拧；护栏不动', () => {
    const sys = storySystem(ctx);
    expect(sys).toContain('不是阿岚的回应');
    expect(sys).toContain('不预设阿岚最后一定松口');
    expect(sys).toContain('这条路断在这里也照写');
    expect(sys).toContain('顺理成章该成的照常成');
    expect(sys).toContain('不是逢事就拧');
    expect(sys).toContain('不硬往床上拐');
    expect(sys).toContain('手上没有情事可写的时候也一样');
    expect(sys).toContain('同音错字');
    expect(storyNudge(ctx)).toContain('不预设最后一定从，也不逢事就拧');
    expect(storyNudge(ctx)).toContain('镜头一直贴着石九');
    expect(storyNudge(ctx)).toContain('阿岚怎么接，由你替阿岚做主，事先没有定数');
    expect(storyNudge(ctx)).toContain('照这个人的性子头一个冒出来的是什么，就写什么');
    expect(storyNudge(ctx)).toContain('身子的反应也照这本书的说法');
    // 第六轮：对面是个活人——有自己的日子、看人下菜、有自己要的；读者这边不添筹码
    expect(sys).toContain('读者就成了自己跟自己下棋');
    expect(sys).toContain('是石九撞进了阿岚的日子里，不是阿岚等在那里给石九配戏');
    expect(sys).toContain('是给那个人的，不是给所有人的');
    expect(sys).toContain('不从这一段要成什么事里倒推');
    expect(sys).toContain('阿岚肯了，也是阿岚这个人的肯法');
    expect(sys).toContain('阿岚的本事、力气和胆色前后是同一个人的');
    expect(sys).toContain('阿岚在这一场里也有自己要的');
    expect(sys).toContain('读者没给的把柄、后手和急智，不替石九添');
    expect(storyNudge(ctx)).toContain('读者没写的人证、同伙、记号和后手，石九嘴里也不出现，拿来吓唬也不行');
    // 改的是「接不接」，不是「写轻点」
    expect(sys).toContain('严禁以任何理由淡化、略写、暗场带过或提前收场');
    expect(sys).toContain('上了头要激烈');
    expect(sys).toContain('动起手来就正面写、写具体、写长');
    expect(sys).not.toMatch(/(^|\n)\s*(\d+[.、)]|[-*•])\s/);
  });

  it('松口别太容易：看的是怎么发生不是一定发生；还有路就照那条路走，读者那边怎么还手留给读者；护栏不动', () => {
    const sys = storySystem(ctx);
    expect(sys).toContain('读者想看的是这件事怎么发生，不是它一定发生');
    // 第六轮：肯不肯这一关就是这一回合的戏；对方答复落定就停，字数不到也停
    expect(storyNudge(ctx)).toContain('两个人怎么磨就是这一回合的戏，色一路在场，把它写足');
    expect(storyNudge(ctx)).toContain('这一回合只有两手：石九走读者说的这一步，阿岚接这一步');
    expect(storyNudge(ctx)).toContain('就轮到读者，停在阿岚这一下上，字数不到也停');
    expect(storyNudge(ctx)).toContain('就真做起来，一层一层往深里做，篇幅大半花在做上');
    expect(storyNudge(ctx)).toContain('泄身、出精都可以有，过后劲头还在');
    expect(sys).toContain('番外里绕开不提，交代前情时也不碰');
    expect(sys).toContain('顺理成章该成的照常成');
    expect(sys).toContain('严禁以任何理由淡化、略写、暗场带过或提前收场');
  });

  it('不带色的一句：色当看点真在场（对方的样子、自己身子的反应），回绝走开的停在对方这一下', () => {
    const sys = storySystem(ctx);
    expect(sys).toContain('阿岚的样子和身子，挨近时的触感和气味');
    expect(sys).toContain('自己身子起的反应');
    expect(sys).toContain('不硬往床上拐');
    expect(storyNudge(ctx)).toContain('这一步不带情事的，色只当看点穿插在里面，不往交欢上走');
    expect(storyNudge(ctx)).toContain('没有谁回绝谁的场面，不拿告别、约下回、把人支开或叫走来收尾');
  });

  it('番外里读者代入的人带全版小传（含身子与情事：动手的一方怎么哄、怎么弄）', () => {
    expect(storySystem(ctx)).toContain('【石九】\n〔性情〕石九要强\n〔身子与情事〕石九怕痒');
  });
});

describe('行动卡', () => {
  it('cardsMessages：带小传和刚写完的那一段，不带原文摘录', () => {
    const turns = [turn('user', '夜里，帐中', { kind: 'premise' }), turn('assistant', '刚写完的正文', { kind: 'prose' })];
    const [system, user] = cardsMessages(ctx, turns);
    expect(system.content).toContain('"cards"');
    expect(system.content).toContain('读者没读到的情节不许出现');
    expect(user.content).toContain('【刚写完的这一段】\n刚写完的正文');
    expect(user.content).toContain('由头：夜里，帐中');
    expect(user.content).not.toContain('【书里的阿岚（原文）】');
  });

  it('cardsMessages：路子要在局面里立得住，不从「一定会从」倒推；被拒后另想路子；不必张张直奔床上', () => {
    const turns = [turn('user', '夜里，帐中', { kind: 'premise' }), turn('assistant', '刚写完的正文', { kind: 'prose' })];
    const [system] = cardsMessages(ctx, turns);
    expect(system.content).toContain('每一个下一步都得在这个局面里立得住');
    expect(system.content).toContain('不从「阿岚最后一定会从」倒推');
    expect(system.content).toContain('阿岚要是没答应、翻了脸');
    expect(system.content).toContain('不必每一个都直奔床上');
    expect(system.content).toContain('大半的走向要让接下来更色、更出格、更有看头');
  });

  it('cardsMessages：想好对方会怎么挡、什么能让对方松口；卡里不写死对方的反应；悬着的事不编下文', () => {
    const turns = [turn('user', '夜里，帐中', { kind: 'premise' }), turn('assistant', '刚写完的正文', { kind: 'prose' })];
    const [system] = cardsMessages(ctx, turns);
    expect(system.content).toContain('手里握着什么、会怎么挡');
    expect(system.content).toContain('什么才真能让阿岚松口');
    // 第六轮：说明写的是读者代入的人这一步的打算（图什么、凭什么），不是已经发生的事；标题不拿对方怎么做来起头
    expect(system.content).toContain('写的是石九走这一步的打算');
    expect(system.content).toContain('这是石九心里的盘算，还没有发生，石九也可能算错');
    expect(system.content).toContain('不拿阿岚这一下怎么做来当标题');
    expect(system.content).toContain('"desc":"这一步的打算，一两句"');
    expect(system.content).toContain('阿岚实际跟着怎么应——动作、神情、心思、肯不肯、成没成——标题和说明里都不写');
    expect(system.content).toContain('读者一看就知道它接的是哪一处');
    // 第六轮挑刺后：不凭空添把柄；外头来人至多一张；先对一遍实情；要对方点头时不能张张动粗
    expect(system.content).toContain('不给石九添前文里没有的把柄、人证和家伙');
    expect(system.content).toContain('外头来了人、出了事的，4个里至多一个');
    expect(system.content).toContain('要紧的东西眼下在谁手里');
    expect(system.content).toContain('4个里不能个个是动粗');
    expect(storySystem(ctx)).toContain('要紧的东西在谁手里，前后接得上');
    expect(system.content).toContain('小传里正悬着、还没有下文的事也不替它编下文');
    expect(premiseIdeasMessages(ctx)[0].content).toContain('小传里正悬着、还没有下文的事也不替它编下文');
  });

  it('parseCards：认代码围栏和前后的闲话；坏的卡跳过；整个坏了返回空', () => {
    const raw = '好的：\n```json\n{"summary":"梗概","cards":[{"title":"【甲】","desc":"说明"},{"title":""},{"title":"甲"},{"title":"乙","description":"另一种字段名"}]}\n```';
    expect(parseCards(raw)).toEqual({ summary: '梗概', cards: [{ title: '甲', desc: '说明' }, { title: '乙', desc: '另一种字段名' }] });
    expect(parseCards('不是 JSON')).toEqual({ cards: [], summary: '' });
    expect(parseCards('{"cards":"x"}')).toEqual({ cards: [], summary: '' });
  });

  it('parseCards：字符串里夹了没转义的引号（不是合法 JSON）也能把卡取出来', () => {
    const raw =
      '{\n  "summary": "她叫了一声"哥"，停在榻边。",\n  "cards": [\n    {"title": "阿岚说"过来"", "desc": "她招了招手。\\n火还没灭。"},\n    {"title": "石九添柴", "description": "夜还长"}\n  ]\n}';
    expect(() => JSON.parse(raw)).toThrow();
    expect(parseCards(raw)).toEqual({
      summary: '她叫了一声"哥"，停在榻边。',
      cards: [
        { title: '阿岚说"过来"', desc: '她招了招手。 火还没灭。' },
        { title: '石九添柴', desc: '夜还长' },
      ],
    });
  });

  it('cardToStep：标题 + 说明拼成一句下一步', () => {
    expect(cardToStep({ title: '阿岚去了河边。', desc: '天刚亮。' })).toBe('阿岚去了河边。天刚亮。');
    expect(cardToStep({ title: '阿岚去了河边', desc: '' })).toBe('阿岚去了河边');
  });

  it('由头灵感：解析成去重的字符串数组', () => {
    expect(premiseIdeasMessages(ctx)[0].content).toContain('"ideas"');
    expect(parseIdeas('{"ideas":["一","一","二",3,""]}')).toEqual(['一', '二']);
    expect(parseIdeas('坏了')).toEqual([]);
  });
});

describe('少见的自称不在历史里留样板（第六轮，做法摘自第五轮试验分支）', () => {
  const withRare: PromptContext = {
    ...ctx,
    target: {
      ...ctx.target,
      sections: { ...ctx.target.sections, 称呼: '阿岚对石九自称“我”“人家”（原文 1 回）“小妹”（原文 2 回），叫石九“哥”（原文 9 回）“傻子”（原文 1 回）。' },
    },
  };

  it('rareSelfTerms：只认「自称」那一小句里标了原文一两回的', () => {
    expect(rareSelfTerms(withRare.target)).toEqual(['人家', '小妹']);
    expect(rareSelfTerms(ctx.target)).toEqual([]);
  });

  it('chatMessages：对方说过的少见自称在历史里换回「我」；读者的话、存档原文不动；「别人家」不换', () => {
    const turns = [
      turn('user', '人家是谁'),
      turn('assistant', '人家不依嘛，小妹怕羞，别人家的事少管'),
      turn('user', '再说一遍'),
    ];
    const msgs = chatMessages(withRare, turns);
    expect(msgs[1].content).toBe('人家是谁');
    expect(msgs[2].content).toBe('我不依嘛，我怕羞，别人家的事少管');
    expect(turns[1].text).toBe('人家不依嘛，小妹怕羞，别人家的事少管');
    expect(msgs[msgs.length - 1].content).toContain('「人家」「小妹」在原文里只出现过一两回');
    expect(scrubSelfTerms('人家人家', ['人家'])).toBe('我我');
  });
});
