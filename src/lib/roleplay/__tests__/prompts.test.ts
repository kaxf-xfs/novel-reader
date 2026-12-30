import { DOSSIER_PROMPT_VERSION, type Dossier } from '../dossier';
import {
  CHAT_HISTORY_BUDGET, cardToStep, cardsMessages, chatMessages, chatNudge, chatSystem, dropTargetCards, parseCards, parseIdeas, premiseIdeasMessages,
  applyStoryEdits, rareSelfTerms, scrubSelfTerms, storyMessages, storySoftEdits, unseenSelfTerms, storyNudge, storySystem, weighMessages, type PromptContext,
} from '../prompts';
import type { RoleplayTurn } from '../types';
import { seedBook } from '../testing/fixtures';

const b = seedBook([{ title: '第一章 初见', blocks: ['阿岚掀开帐帘。', '石九抬头。'] }]);

function dossier(name: string, focus: string, text: string): Dossier {
  return {
    id: `d-${name}`, name, focus, at: { chapterIdx: 0, blockIdx: 2 },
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
    expect(storyNudge(ctx)).toContain('读者没写的人证、同伙、记号和后手，石九嘴里也不出现，撒谎、虚张声势、拿来吓唬都不行');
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
    // 第六轮：小传不带〔眼下〕（读到那一刻的样子，卡会把悬着的事当成已经发生）
    expect(user.content).toContain('〔性情〕阿岚要强');
    expect(user.content).not.toContain('〔眼下〕');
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
    expect(system.content).toContain('局面上的事，四个里至多一个');
    expect(system.content).toContain('要紧的东西在谁手里、人在哪、衣裳到了哪一步、谁占着上风');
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

describe('对面的人演真（第六轮）', () => {
  const step = [turn('user', '石九拿她的短刀要挟她', { kind: 'premise' })];

  it('weighMessages：只算对方这一头，两头的账都算（依了会怎样、不依又会怎样），落到这一段走到哪一步；不写正文', () => {
    const [system, user] = weighMessages(ctx, step);
    expect(system.content).toContain('写手动笔之前，你替阿岚把这一下想透');
    expect(system.content).toContain('依了，这件事是不是就了了——过后对方手里多了什么、会不会有下一回、对不住谁、往后怎么做人；不依又会怎样');
    expect(system.content).toContain('身边有谁倚仗得上、能替阿岚出头出主意');
    // 12-28 用户：地位差、她凭身份该有的脾气，从身份推，放在算账这一步（不进小传）
    expect(system.content).toContain('阿岚和石九各是什么身份、地位差着多少，阿岚凭这个身份平日该有的脾气和底气');
    expect(system.content).toContain('这一段里走到哪一步为止');
    expect(system.content).toContain('不为了拧而拧');
    expect(system.content).toContain('心里情不情愿，身子上动不动情，一并说清');
    expect(system.content).toContain('两百字以内');
    expect(system.content).toContain('不写阿岚要说的话（引号里的话一句也不写），不写一举一动，不写正文');
    expect(system.content).toContain('悬着还没有下文的事，不替它编');
    expect(system.content).not.toMatch(/[她他]/);
    expect(user.content).toContain('【阿岚（读者读到那一处时的样子）】\n〔性情〕阿岚要强');
    expect(user.content).toContain('【读者这一步（番外的此刻从这里算）】\n由头：石九拿她的短刀要挟她');
    // 读者代入的人带简版；不带〔眼下〕（读到那一刻的样子，算账时会被当成番外的此刻）
    expect(user.content).not.toContain('石九怕痒');
    expect(user.content).not.toContain('〔眼下〕');
  });

  it('weighMessages：后面的段带前面的经过和上一段末尾一截', () => {
    const turns = [
      turn('user', '夜里，帐中', { kind: 'premise' }),
      turn('assistant', '开头'.repeat(2000) + '上一段的结尾', { kind: 'prose', summary: '第一段的梗概' }),
      turn('user', '石九把门闩上', { kind: 'card' }),
    ];
    const [, user] = weighMessages(ctx, turns);
    expect(user.content).toContain('由头：夜里，帐中');
    expect(user.content).toContain('写成的那一段：第一段的梗概');
    expect(user.content).toContain('上一段的结尾');
    expect(user.content.length).toBeLessThan(3000);
    expect(user.content).toContain('下一步：石九把门闩上');
    // 上一段没带账（线上眼下都不存）：不多出那一块
    expect(user.content).not.toContain('上一段替');
  });

  // 修法 B（12-30，只从 eval 的 --carry-weigh 走）：上一段正文那一轮带着当时替她算的账，下一段算账时带进去。
  describe('修法 B：下一段算账带上上一段的账', () => {
    const premise = turn('user', '夜里，帐中', { kind: 'premise' });
    const step2 = turn('user', '第二天入夜，石九照约到草料房等她', { kind: 'custom' });

    it('紧挨着的上一段带了账：加一块「上一段替她想过的（读者没看见）」，放在上一段末尾前面；别的一字不变', () => {
      const plain = turn('assistant', '上一段的正文', { kind: 'prose', summary: '第一段的梗概' });
      const carried = { ...plain, weigh: '先假意应下，引到僻处再夺回短刀。' };
      const [sys0, user0] = weighMessages(ctx, [premise, plain, step2]);
      const [sys1, user1] = weighMessages(ctx, [premise, carried, step2]);
      const block = '【上一段替阿岚想过的（读者没看见）】\n先假意应下，引到僻处再夺回短刀。\n\n';
      expect(user1.content).toContain(block);
      expect(user1.content.indexOf(block)).toBeLessThan(user1.content.indexOf('【上一段的末尾】'));
      expect(user1.content.indexOf('【番外前面的经过】')).toBeLessThan(user1.content.indexOf(block));
      expect(user1.content.replace(block, '')).toBe(user0.content);
      // 系统提示词不动：「前面局面要是变了，账照变了以后的算」照旧管着
      expect(sys1.content).toBe(sys0.content);
      expect(sys1.content).toContain('前面的经过里局面要是变了');
    });

    it('只带紧挨着的上一段，不累加：更早那段的账不带；上一段没账就什么都不带', () => {
      const p1 = turn('assistant', '第一段正文', { kind: 'prose', summary: '梗概一', weigh: '第一段的账' });
      const s2 = turn('user', '石九把门闩上', { kind: 'card' });
      const p2 = turn('assistant', '第二段正文', { kind: 'prose', summary: '梗概二', weigh: '第二段的账' });
      const p2bare = { ...p2, weigh: undefined };
      const s3 = turn('user', '石九吹了灯', { kind: 'custom' });
      const [, withLast] = weighMessages(ctx, [premise, p1, s2, p2, s3]);
      expect(withLast.content).toContain('【上一段替阿岚想过的（读者没看见）】\n第二段的账');
      expect(withLast.content).not.toContain('第一段的账');
      const [, bare] = weighMessages(ctx, [premise, p1, s2, p2bare, s3]);
      expect(bare.content).not.toContain('上一段替');
      expect(bare.content).not.toContain('第一段的账');
    });

    it('空白的账当没有；正文那一步（storyMessages）不另加', () => {
      const blank = turn('assistant', '上一段的正文', { kind: 'prose', summary: '梗概', weigh: '   ' });
      const [, user] = weighMessages(ctx, [premise, blank, step2]);
      expect(user.content).not.toContain('上一段替');
      const plain = turn('assistant', '上一段的正文', { kind: 'prose', summary: '梗概' });
      const carried = { ...plain, weigh: '先假意应下' };
      expect(storyMessages(ctx, [premise, carried, step2], { weigh: '这一段的账' })).toEqual(
        storyMessages(ctx, [premise, plain, step2], { weigh: '这一段的账' }),
      );
    });
  });

  it('storyMessages：替对方算过的账接在落笔提醒后面，照它写、半道不改主意、只从脸色话和动作透出来；没有就和原来一样', () => {
    const msgs = storyMessages(ctx, step, { weigh: '阿岚不会当场应。' });
    const nudge = msgs[msgs.length - 1].content;
    expect(nudge.startsWith(storyNudge(ctx))).toBe(true);
    expect(nudge).toContain('【写之前替阿岚想过的这一下】\n阿岚不会当场应。');
    expect(nudge).toContain('写到半道上也不改主意');
    expect(nudge).toContain('由你照这个人和这份底写出来');
    expect(nudge).toContain('阿岚走到那一步就停在那一下，人还在跟前，不写到阿岚走远，也不跳到别的时辰');
    expect(nudge).toContain('这些盘算不写进叙述，也不照搬这份底里的字句');
    expect(storyMessages(ctx, step, { weigh: '  ' }).at(-1)?.content).toBe(storyNudge(ctx));
    expect(storyMessages(ctx, step).at(-1)?.content).toBe(storyNudge(ctx));
  });

  it('storyNudge：成不成看对方、不看篇幅；读者代入的人不自己加狠招；身子跟着心思走', () => {
    const n = storyNudge(ctx);
    expect(n).toContain('成不成看阿岚，不看篇幅');
    expect(n).toContain('石九做的、拿得出手的，只有读者这句话里写了的：这句话里没有的狠招和用强，石九不自己加上去');
    expect(n).toContain('阿岚身子起什么反应，跟着阿岚此刻的心思走');
    expect(n).not.toMatch(/[她他]/);
  });

  it('storySystem：读者要的是对面一个真人；小传写的是某几个人跟前的样子；身子的反应也是这个人的；护栏不动', () => {
    const sys = storySystem(ctx);
    expect(sys).toContain('二是真：对面站的是个活人');
    expect(sys).toContain('小传和原文里阿岚在某一个人跟前的软、听话、放得开，是给那个人的，不是给所有人的');
    expect(sys).toContain('倚仗得上的人、要护着的人和脸面');
    expect(sys).toContain('身子的反应也是这个人的：动不动情、湿不湿、泄不泄，跟着这个人此刻对眼前的人、眼前的事是什么心思');
    expect(sys).toContain('番外里绕开不提，交代前情时也不碰');
    expect(sys).toContain('小传的〔眼下〕是读到那一刻的样子，不当成番外的此刻');
    expect(sys).toContain('严禁以任何理由淡化、略写、暗场带过或提前收场');
    expect(sys).toContain('顺理成章该成的照常成');
  });

  it('chatSystem：要对方做的事，依不依照性子和筹码，软不软看还有没有路、不看话说得多狠', () => {
    const sys = chatSystem(ctx);
    expect(sys).toContain('依了会怎样、往后会怎样，不依又会怎样，阿岚心里有数');
    expect(sys).toContain('不看石九的话说得多狠');
  });

  it('cardsMessages：只替读者代入的人拿主意，标题以读者代入的人起头；四条不同的打算；先看局面（read）', () => {
    const turns = [turn('user', '夜里，帐中', { kind: 'premise' }), turn('assistant', '刚写完的正文', { kind: 'prose' })];
    const [system] = cardsMessages(ctx, turns);
    expect(system.content).toContain('读者只替石九拿主意');
    expect(system.content).toContain('阿岚自己做什么、怎么应，都留给正文照阿岚的性情去写，不拿来当下一步');
    expect(system.content).toContain('标题以「石九」起头');
    expect(system.content).toContain('不是同一件事里换个姿势、换下一处');
    expect(system.content).toContain('每一步都从这一段里刚出现的东西长出来');
    expect(system.content).toContain('只认前文和小传里写明发生过的事');
    // 对得上停下时的样子；不全往一个方向逼；有人闯来的卡至多一张
    expect(system.content).toContain('对得上这一段停下时的样子：要紧的东西在谁手里、人在哪、衣裳到了哪一步、谁占着上风、两人眼下是什么情分');
    expect(system.content).toContain('四条里有往前逼的，也有顺着这个变化换个法子的');
    expect(system.content).toContain('外头来人、有人路过、出了事这类局面上的事，四个里至多一个');
    expect(system.content).toContain('{"read":"眼下的局面","cards":');
    expect(system.content).not.toContain('反被拿住');
    // read 不进卡
    expect(parseCards('{"read":"石九想要的是……","cards":[{"title":"石九添柴","desc":"夜还长"}],"summary":"s"}')).toEqual({
      cards: [{ title: '石九添柴', desc: '夜还长' }],
      summary: 's',
    });
  });

  it('dropTargetCards：去掉写对方自己做什么的卡；「阿岚的帐外……」这种写地方的、读者代入的人的卡留着', () => {
    const cards = [
      { title: '阿岚趁石九不备抽出短刀', desc: '' },
      { title: '阿岚的帐外传来脚步声', desc: '' },
      { title: '石九把门闩上', desc: '' },
      { title: '  阿岚咬住石九的手', desc: '' },
    ];
    expect(dropTargetCards(cards, '阿岚').map((c) => c.title)).toEqual(['阿岚的帐外传来脚步声', '石九把门闩上']);
    expect(dropTargetCards(cards, '')).toHaveLength(4);
  });
});

describe('少见的自称不在历史里留样板（第五轮捎带，第六轮摘过来）', () => {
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
    const turns = [turn('user', '人家是谁'), turn('assistant', '人家不依嘛，小妹怕羞，别人家的事少管'), turn('user', '再说一遍')];
    const msgs = chatMessages(withRare, turns);
    expect(msgs[1].content).toBe('人家是谁');
    expect(msgs[2].content).toBe('我不依嘛，我怕羞，别人家的事少管');
    expect(turns[1].text).toBe('人家不依嘛，小妹怕羞，别人家的事少管');
    expect(msgs[msgs.length - 1].content).toContain('「人家」「小妹」在原文里只出现过一两回');
    expect(scrubSelfTerms('人家人家', ['人家'])).toBe('我我');
  });

  // 合并轮：小传〔称呼〕不列「人家」（她原文里就没这么自称过）时，上面那套失效，一场 4 回。
  const unseen: PromptContext = {
    ...ctx,
    target: {
      ...ctx.target,
      sections: { ...ctx.target.sections, 原话: '“你又欺负我。”\n“小妹的屁股可娇嫩的紧呢。”',称呼: '阿岚对石九自称“小妹”（原文 1 回），叫石九“哥”（原文 9 回）。' },
    },
  };

  it('unseenSelfTerms：常见的撒娇自称在〔原话〕〔称呼〕里一次都没有的；〔原话〕空着时不猜', () => {
    expect(unseenSelfTerms(unseen.target)).toEqual(['人家', '奴家', '妾身']);
    const said = { ...unseen.target, sections: { ...unseen.target.sections, 原话: '“人家不依。”' } };
    expect(unseenSelfTerms(said)).toEqual(['奴家', '妾身']);
    const blank = { ...unseen.target, sections: { ...unseen.target.sections, 原话: undefined } };
    expect(unseenSelfTerms(blank)).toEqual([]);
  });

  it('chatMessages：原文里没有的撒娇自称，历史里也换回「我」；说过以后落笔处点名', () => {
    const turns = [turn('user', '你来啦'), turn('assistant', '人家等你半天了'), turn('user', '想我没有')];
    const msgs = chatMessages(unseen, turns);
    expect(msgs[2].content).toBe('我等你半天了');
    const nudge = msgs[msgs.length - 1].content;
    expect(nudge).toContain('「人家」阿岚在原文里没这么自称过');
    expect(nudge).not.toContain('「奴家」');
  });
});

describe('合并轮之后又磨的几处（12-28）', () => {
  const step = [turn('user', '石九拿她的短刀要挟她', { kind: 'premise' })];

  it('番外：对方要走就停在话出口、人还在跟前；替对方想过的底里不再点名「换个时辰、换个地方」', () => {
    const n = storyNudge(ctx);
    expect(n).toContain('阿岚要走的，停在话出口、人还在跟前的时候，不写到人走远');
    const withWeigh = storyMessages(ctx, step, { weigh: '阿岚不会当场应。' }).at(-1)?.content ?? '';
    expect(withWeigh).toContain('阿岚走到那一步就停在那一下，人还在跟前，不写到阿岚走远，也不跳到别的时辰');
    expect(withWeigh).not.toContain('换个时辰、换个地方');
    expect(n).not.toContain('改个时辰地方');
  });

  it('番外：读者代入的人不自己让步（交出手里的东西、松口、退走）', () => {
    expect(storyNudge(ctx)).toContain('这句话里没有的让步——把手里的东西交出去、松口、自己退走——石九也不自己走');
    expect(storyNudge(ctx)).toContain('石九离开，不跳到几个时辰以后和第二天');
  });

  it('算账：问对方最想要什么；不再给一张「拖、讨价还价、反咬……」的现成单子，对方想得到的路才算', () => {
    const [system] = weighMessages(ctx, step);
    expect(system.content).toContain('阿岚此刻心里最想要的是什么、最怕的是什么');
    expect(system.content).toContain('阿岚想得到的路才算，想不到的不替阿岚想周全');
    expect(system.content).not.toContain('拖、讨价还价、反咬、找人、翻脸');
  });

  it('对话：一回只接读者这一句，对方落定了就停；问了读者就等读者答，不替读者答', () => {
    const n = chatNudge(ctx);
    expect(n).toContain('接的只是石九刚才这一句：阿岚这一下落定了——应了、讲了条件、回绝、翻脸——就停，把话头留给石九');
    expect(n).toContain('阿岚问了石九一句，就停在那里等石九答，石九没说的话、没做的事，不当成已经有了往下接');
  });

  it('自设人物：对方不认识的，没报过的名字和来历叫不出（对话、番外都管）', () => {
    const custom = { ...ctx, persona: { kind: 'custom' as const, name: '老马', note: '伙房的伙夫。阿岚不认识他。' }, personaDossier: null };
    expect(chatSystem(custom)).toContain('阿岚不认识的，没听老马报过的名字和来历，阿岚叫不出也说不出');
    expect(storySystem(custom)).toContain('阿岚不认识的，没听老马报过的名字和来历，阿岚叫不出也说不出');
  });
});

describe('第六轮收尾（12-28）', () => {
  const step = [turn('user', '石九拿她的短刀要挟她', { kind: 'premise' })];

  it('算账：后面的段里局面变了照变了以后算（把柄回到对方手上，不接着前面的势头依）；不另点「依的缘故」（实测反倒让账直接定了依，撤了）', () => {
    const later = [
      turn('user', '夜里，帐中', { kind: 'premise' }),
      turn('assistant', '上一段', { kind: 'prose', summary: '第一段的梗概' }),
      turn('user', '石九把短刀还给她', { kind: 'card' }),
    ];
    const [system] = weighMessages(ctx, later);
    expect(system.content).toContain('前面的经过里局面要是变了——要紧的东西换了手、谁占了上风——账照变了以后的算：石九手里还剩什么，还逼得动阿岚什么');
    expect(system.content).not.toContain('把依的缘故说出来');
    expect(system.content).not.toMatch(/[她他]/);
  });

  it('试过没留的两句：正文「底里没依的这一段也还没依」、算账「站在哪儿、四下有谁」（实测没用，见 2026-12-28-roleplay-final 报告）', () => {
    const [system] = weighMessages(ctx, step);
    expect(system.content).not.toContain('四下有谁');
    const nudge = storyMessages(ctx, step, { weigh: '阿岚不会当场应。' }).at(-1)?.content ?? '';
    expect(nudge).not.toContain('也还没依');
  });

  it('算账：第一段没有前面的经过，不带「局面变了」那句', () => {
    const [system] = weighMessages(ctx, step);
    expect(system.content).not.toContain('局面要是变了');
  });

  it('番外正文：读者代入的人的小传照带〔眼下〕（试过不带，离场变多，撤了）', () => {
    const sys = storySystem(ctx);
    const persona = sys.slice(sys.indexOf('【石九】'), sys.indexOf('【读者读到这里】'));
    expect(persona).toContain('〔眼下〕在帐中');
  });
});

describe('软在正文改法（storySoftEdits，只给 eval 用）', () => {
  const premise = [turn('user', '夜里，帐中', { kind: 'premise' })];
  const base = storyMessages(ctx, premise, { weigh: '阿岚先拖着。' });
  const baseAll = base.map((m) => m.content).join('\n');

  it('不传 soft：输出逐字不变', () => {
    expect(storyMessages(ctx, premise, { weigh: '阿岚先拖着。', soft: undefined })).toEqual(base);
    expect(storySystem(ctx, {})).toBe(storySystem(ctx));
    expect(storyNudge(ctx, {})).toBe(storyNudge(ctx));
  });

  it.each(['stall', 'hold', 'both'] as const)('%s：每句原句在默认提示词里正好出现一次，换完都换上了', (v) => {
    const edits = storySoftEdits('阿岚', '石九', v);
    expect(edits.length).toBeGreaterThan(0);
    for (const [from] of edits) expect(baseAll.split(from).length - 1).toBe(1);
    const all = storyMessages(ctx, premise, { weigh: '阿岚先拖着。', soft: v }).map((m) => m.content).join('\n');
    for (const [from, to] of edits) {
      expect(all).toContain(to);
      if (!to.includes(from)) expect(all).not.toContain(from);
    }
    expect(all).toBe(applyStoryEdits(baseAll, edits));
  });

  it('both = stall + hold，原句互不重叠', () => {
    const both = storySoftEdits('阿岚', '石九', 'both');
    expect(both).toEqual([...storySoftEdits('阿岚', '石九', 'stall'), ...storySoftEdits('阿岚', '石九', 'hold')]);
    for (const [a] of both) for (const [b2] of both) if (a !== b2) expect(a.includes(b2)).toBe(false);
  });

  it('新句不带场景字眼、不带她他，情色硬线和单视角原样还在', () => {
    const added = storySoftEdits('阿岚', '石九', 'both').map(([, to]) => to).join('');
    expect(added).not.toMatch(/[她他]|要挟|袜|衣物|营|剑|帐/);
    const sys = storySystem(ctx, { soft: 'both' });
    expect(sys).toContain('严禁以任何理由淡化、略写、暗场带过或提前收场');
    expect(sys).toContain('读者代入的是石九：用第三人称写，镜头贴着石九');
    expect(storyNudge(ctx, { soft: 'both' })).toContain('镜头一直贴着石九');
  });

  // 12-30 收窄 hold：按两人的关系分，不列动词，不带 stall。
  describe('narrow', () => {
    const narrow = storySoftEdits('阿岚', '石九', 'narrow');
    const added = narrow.map(([, to]) => to).join('');

    it('每句原句在默认提示词里正好出现一次，换完都换上了', () => {
      expect(narrow.length).toBeGreaterThan(0);
      for (const [from] of narrow) expect(baseAll.split(from).length - 1).toBe(1);
      const all = storyMessages(ctx, premise, { weigh: '阿岚先拖着。', soft: 'narrow' }).map((m) => m.content).join('\n');
      for (const [from, to] of narrow) {
        expect(all).toContain(to);
        if (!to.includes(from)) expect(all).not.toContain(from);
      }
      expect(all).toBe(applyStoryEdits(baseAll, narrow));
    });

    it('按两人的关系分：亲近惯了的照平常来，只管僵着、拿条件逼的时候', () => {
      expect(added).toContain('亲近惯了');
      expect(added).toContain('拿条件逼');
    });

    it('不列动词串，不带 stall 那几句', () => {
      expect(added).not.toMatch(/拉扯|按住|搂抱|抢夺|贴身|赌咒|求得更低/);
      const stallFroms = storySoftEdits('阿岚', '石九', 'stall').map(([from]) => from);
      for (const [from] of narrow) expect(stallFroms).not.toContain(from);
      const all = storyMessages(ctx, premise, { weigh: '阿岚先拖着。', soft: 'narrow' }).map((m) => m.content).join('\n');
      expect(all).toContain('成不成看阿岚，不看篇幅。两人本来就亲近惯了');
      expect(all).not.toContain('不一定要见分晓');
    });

    it('新句不带场景字眼、不带她他，情色硬线和单视角原样还在', () => {
      expect(added).not.toMatch(/[她他]|要挟|袜|衣物|营|剑|帐/);
      const sys = storySystem(ctx, { soft: 'narrow' });
      expect(sys).toContain('严禁以任何理由淡化、略写、暗场带过或提前收场');
      expect(sys).toContain('读者代入的是石九：用第三人称写，镜头贴着石九');
      expect(storyNudge(ctx, { soft: 'narrow' })).toContain('镜头一直贴着石九');
    });

    it('stall / hold / both 原样不动（上一轮的产出能复现）', () => {
      expect(storySoftEdits('阿岚', '石九', 'hold')[2][1]).toContain('拉扯、按住、搂抱、抢夺、贴身挤上去都是上手');
      expect(storySoftEdits('阿岚', '石九', 'both')).toHaveLength(8);
    });
  });
});
