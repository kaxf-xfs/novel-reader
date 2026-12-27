import { DOSSIER_PROMPT_VERSION, type Dossier } from '../dossier';
import {
  CHAT_HISTORY_BUDGET, cardToStep, cardsMessages, chatMessages, chatNudge, chatSystem, parseCards, parseIdeas, premiseIdeasMessages,
  storyMessages, storyNudge, storySystem, type PromptContext,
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
  });

  it('代词不写死：对方、读者代入的人都用名字叫（换成男对方、女读者也成立）', () => {
    for (const text of [sys, chatNudge(ctx), storySystem(ctx), storyNudge()]) expect(text).not.toMatch(/[她他]/);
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
    expect(msgs[2].content).toBe(storyNudge());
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
    expect(storyNudge()).toContain('这句话没走到的转折——谁对谁用强、两人的关系怎么翻——不替读者走');
    expect(storyNudge()).toContain('叙述里身子和动作都叫这本书里的本名');
    // 改的是「别越过读者」，不是「写轻点」
    expect(sys).toContain('严禁以任何理由淡化、略写、暗场带过或提前收场');
    expect(sys).toContain('上了头要激烈');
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
