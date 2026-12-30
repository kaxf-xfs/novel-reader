import { AiError } from '../../ai/client';
import { RoleplayController, newSession, type ControllerState } from '../controller';
import { resetStreamState } from '../engine';
import { cleanOutput, continueMessages, ensureDossier, prepareContext, readRecentTail, resetRunCaches, runCards, runPremiseIdeas, runTurn, stripWeighLines, type RoleplayDeps } from '../run';
import { storyMessages } from '../prompts';
import { createMemoryRoleplayStore } from '../store';
import { RoleplayError, type RoleplayTurn } from '../types';
import { TEST_CONFIG, dossierReply, fakeFetch, kindOf, requestText, seedBook, type FakeRequest } from '../testing/fixtures';

/** 未读的部分都带着这几个词；任何外发请求里出现它们就是剧透。 */
const UNREAD = ['雪崩', '公主', '毒酒'];

const BOOK = [
  { title: '第一章 初见', blocks: ['营里起了风。', '阿岚掀开帐帘，眉眼清秀，一身短甲。', '她看了石九一眼：“你来做什么？”', '石九没有答话。'] },
  {
    title: '第二章 夜谈',
    blocks: [
      '石九坐在火边。',
      '阿岚把刀放下，挨着他坐了。',
      '火光照着两个人。',
      '阿岚忽然说起一场雪崩。', // ← 读到的位置之后（同一章）
      '石九递给她一杯毒酒。',
    ],
  },
  { title: '第三章 未读', blocks: ['阿岚原来是公主。', '石九死于雪崩。'] },
];
/** 读到第二章第 3 段（「火光照着两个人。」）。 */
const POS = { chapterIdx: 1, blockIdx: 3 };

function setup(reply?: (req: FakeRequest) => string | { status: number } | { sse: string } | Error) {
  resetStreamState();
  resetRunCaches();
  const b = seedBook(BOOK);
  const store = createMemoryRoleplayStore();
  const { fetch, requests } = fakeFetch(
    reply ??
      ((req) => {
        const k = kindOf(req);
        if (k === 'dossier') return dossierReply(req.body.messages[0].content.includes('人物「阿岚」') ? '阿岚' : '石九');
        if (k === 'cards') return '{"summary":"两人说了话","cards":[{"title":"石九拨旺火堆","desc":"火快灭了"},{"title":"石九添柴","desc":"夜还长"}]}';
        if (k === 'ideas') return '{"ideas":["雨夜，帐中","清晨，河边"]}';
        return '阿岚抬起眼：“坐。”';
      }),
  );
  const deps: RoleplayDeps = { fs: b.fs, store, config: TEST_CONFIG, fetchStream: fetch, fetchPlain: fetch, now: () => 1000 };
  const scope = { book: b.book, chapters: b.chapters, pos: POS, target: { name: '阿岚' }, persona: { kind: 'book' as const, name: '石九' } };
  return { b, store, deps, scope, requests };
}

function userTurn(text: string, kind: RoleplayTurn['kind'] = 'say'): RoleplayTurn {
  return { id: `u-${text}`, role: 'user', kind, text, status: 'done', createdAt: 1, pos: POS };
}

function expectNoSpoiler(requests: FakeRequest[]) {
  expect(requests.length).toBeGreaterThan(0);
  for (const r of requests) for (const w of UNREAD) expect(requestText(r)).not.toContain(w);
}

describe('ensureDossier', () => {
  it('只拿读过的原文立传；位置戳是读者当前的位置；立好就存下', async () => {
    const { deps, scope, requests, store, b } = setup();
    const stages: string[] = [];
    const res = await ensureDossier(deps, { ...scope, who: { name: '阿岚' }, focus: { name: '石九' }, onStage: (s) => stages.push(s.kind === 'dossier' ? s.step : s.kind) });
    expect(res.built).toBe(true);
    expect(res.dossier.at).toEqual(POS);
    expect(res.dossier.quotes).toEqual(['你来做什么？']); // 编出来的那句被核对掉了
    expect(stages).toEqual(['scan', 'write']);
    expect(requests).toHaveLength(1);
    expect(requestText(requests[0])).toContain('眉眼清秀');
    expectNoSpoiler(requests);
    expect(b.readChapters).not.toContain(2);
    expect(await store.loadDossiers('book-1')).toHaveLength(1);
  });

  it('第二次直接用存下的，不再调模型', async () => {
    const { deps, scope, requests } = setup();
    await ensureDossier(deps, { ...scope, who: { name: '阿岚' }, focus: { name: '石九' } });
    const again = await ensureDossier(deps, { ...scope, who: { name: '阿岚' }, focus: { name: '石九' } });
    expect(again.built).toBe(false);
    expect(requests).toHaveLength(1);
  });

  it('读者往回翻到立传位置之前：那一版不能用，按眼下的位置另立，喂的原文也只到眼下', async () => {
    const { deps, scope, requests } = setup();
    await ensureDossier(deps, { ...scope, who: { name: '阿岚' }, focus: { name: '石九' } });
    const earlier = { chapterIdx: 0, blockIdx: 2 };
    const res = await ensureDossier(deps, { ...scope, pos: earlier, who: { name: '阿岚' }, focus: { name: '石九' } });
    expect(res.built).toBe(true);
    expect(res.dossier.at).toEqual(earlier);
    expect(requests).toHaveLength(2);
    expect(requestText(requests[1])).not.toContain('你来做什么'); // 第一章第 3 段，还没读到
    expect(requestText(requests[1])).not.toContain('挨着他坐了');
  });

  it('读到后面、又有她不少新内容：按新位置重立；新位置的原文进了请求', async () => {
    const { deps, scope, requests } = setup();
    await ensureDossier(deps, { ...scope, pos: { chapterIdx: 0, blockIdx: 2 }, who: { name: '阿岚' }, focus: null });
    const later = await ensureDossier(deps, { ...scope, pos: { chapterIdx: 2, blockIdx: 2 }, who: { name: '阿岚' }, focus: null });
    expect(later.built).toBe(true);
    expect(later.dossier.at).toEqual({ chapterIdx: 2, blockIdx: 2 });
    expect(requestText(requests[1])).toContain('公主'); // 这时已经读到了，不算剧透
  });

  it('读过的部分里没有这个人：报「没找到」，不调模型', async () => {
    const { deps, scope, requests } = setup();
    await expect(ensureDossier(deps, { ...scope, who: { name: '路人甲' }, focus: null })).rejects.toMatchObject({ kind: 'not-found' });
    await expect(ensureDossier(deps, { ...scope, who: { name: '路人甲' }, focus: null })).rejects.toBeInstanceOf(RoleplayError);
    expect(requests).toHaveLength(0);
  });

  it('重立失败而手里有旧的：先用旧的，不让一次失败挡住整场', async () => {
    let fail = false;
    const { deps, scope } = setup((req) => (kindOf(req) === 'dossier' ? (fail ? { status: 500 } : dossierReply('阿岚')) : 'x'));
    const first = await ensureDossier(deps, { ...scope, pos: { chapterIdx: 0, blockIdx: 2 }, who: { name: '阿岚' }, focus: null });
    fail = true;
    const res = await ensureDossier(deps, { ...scope, pos: { chapterIdx: 2, blockIdx: 2 }, who: { name: '阿岚' }, focus: null });
    expect(res.built).toBe(false);
    expect(res.dossier.at).toEqual(first.dossier.at);
    expect(res.fresh.length).toBeGreaterThan(0);
  });

  it('同一个位置重立刚失败过：接下来不再每一轮都去试（不白等、不白花钱）', async () => {
    let fail = false;
    const { deps, scope, requests } = setup((req) => (kindOf(req) === 'dossier' ? (fail ? '立不住' : dossierReply('阿岚')) : 'x'));
    await ensureDossier(deps, { ...scope, pos: { chapterIdx: 0, blockIdx: 2 }, who: { name: '阿岚' }, focus: null });
    fail = true;
    const later = { chapterIdx: 2, blockIdx: 2 };
    for (let i = 0; i < 3; i++) await ensureDossier(deps, { ...scope, pos: later, who: { name: '阿岚' }, focus: null });
    expect(requests.filter((r) => kindOf(r) === 'dossier')).toHaveLength(2);
  });

  it('小传没过期时，「之后新读到的」同一个位置只扫一次原文', async () => {
    const { deps, scope, b } = setup();
    await ensureDossier(deps, { ...scope, who: { name: '阿岚' }, focus: null });
    await ensureDossier(deps, { ...scope, who: { name: '阿岚' }, focus: null });
    b.readChapters.length = 0;
    await ensureDossier(deps, { ...scope, who: { name: '阿岚' }, focus: null });
    expect(b.readChapters).toEqual([]);
  });

  it('模型写出来的东西立不住：没有旧的可用就报错', async () => {
    const { deps, scope } = setup(() => '我不能写这个。');
    await expect(ensureDossier(deps, { ...scope, who: { name: '阿岚' }, focus: null })).rejects.toMatchObject({ kind: 'dossier-failed' });
  });
});

describe('readRecentTail', () => {
  it('当前章读过的最后一截，截到读到的那一段为止', async () => {
    const { deps, scope } = setup();
    const tail = await readRecentTail(deps, scope);
    expect(tail).toBe('第二章 夜谈\n石九坐在火边。\n阿岚把刀放下，挨着他坐了。\n火光照着两个人。');
    expect(await readRecentTail(deps, scope, 12)).toBe('〔第二章 夜谈〕\n火光照着两个人。');
  });
});

describe('一整轮（端到端防剧透）', () => {
  it('对话：立两个人的小传 + 写回应，所有外发请求里都没有未读的字', async () => {
    const { deps, scope, requests } = setup();
    const deltas: string[] = [];
    const res = await runTurn(deps, { ...scope, session: { mode: 'chat', quality: 'fast' }, turns: [userTurn('我来看看你')], onDelta: (d) => deltas.push(d) });
    expect(res.text).toBe('阿岚抬起眼：“坐。”');
    expect(deltas.join('')).toBe(res.text);
    expect(requests.map(kindOf).sort()).toEqual(['dossier', 'dossier', 'write']);
    expectNoSpoiler(requests);
    const write = requests.find((r) => kindOf(r) === 'write');
    expect(requestText(write as FakeRequest)).toContain('火光照着两个人。'); // 读到的地方在
    expect(requestText(write as FakeRequest)).toContain('我来看看你');
    expect(res.ctx.target.at).toEqual(POS);
    expect(res.ctx.personaDossier?.name).toBe('石九');
  });

  it('番外 + 行动卡 + 由头灵感：同样一个未读的字都不外发', async () => {
    const { deps, scope, requests } = setup();
    const turns = [userTurn('夜里，帐中', 'premise')];
    const res = await runTurn(deps, { ...scope, session: { mode: 'story', quality: 'fine' }, turns, onDelta: () => undefined });
    const prose: RoleplayTurn = { id: 'a1', role: 'assistant', kind: 'prose', text: res.text, status: 'done', createdAt: 2, pos: POS };
    const cards = await runCards(deps, { ctx: res.ctx, turns: [...turns, prose] });
    expect(cards.cards.map((c) => c.title)).toEqual(['石九拨旺火堆', '石九添柴']);
    expect(cards.summary).toBe('两人说了话');
    expect(await runPremiseIdeas(deps, scope)).toEqual(['雨夜，帐中', '清晨，河边']);
    expectNoSpoiler(requests);
  });

  it('读者自己设的人：只给对方立传，设定原样带进请求', async () => {
    const { deps, scope, requests } = setup();
    await runTurn(deps, {
      ...scope, persona: { kind: 'custom', name: '老马', note: '伙房的伙夫，和阿岚不熟' }, session: { mode: 'chat', quality: 'fast' },
      turns: [userTurn('姑娘，喝口汤')], onDelta: () => undefined,
    });
    expect(requests.map(kindOf).sort()).toEqual(['dossier', 'write']);
    expect(requestText(requests[requests.length - 1])).toContain('伙房的伙夫，和阿岚不熟');
    expectNoSpoiler(requests);
  });

  it('读者代入的那个人立不成传不挡路；对方立不成就报错', async () => {
    const one = setup((req) => (kindOf(req) === 'dossier' ? (req.body.messages[0].content.includes('人物「石九」') ? '写不了' : dossierReply('阿岚')) : '好'));
    const ctx = await prepareContext(one.deps, one.scope);
    expect(ctx.personaDossier).toBeNull();
    expect(ctx.target.name).toBe('阿岚');
    const two = setup((req) => (kindOf(req) === 'dossier' ? { status: 401 } : '好'));
    await expect(prepareContext(two.deps, two.scope)).rejects.toMatchObject({ kind: 'auth' });
  });

  it('行动卡回来坏的：再要一次；两次都坏返回空，不抛', async () => {
    let n = 0;
    const one = setup((req) => (kindOf(req) === 'cards' ? ((n += 1) === 1 ? '坏的' : '{"cards":[{"title":"甲","desc":"乙"}]}') : kindOf(req) === 'dossier' ? dossierReply('阿岚') : '好'));
    const ctx = await prepareContext(one.deps, one.scope);
    expect((await runCards(one.deps, { ctx, turns: [] })).cards).toHaveLength(1);
    expect(n).toBe(2);
    const two = setup((req) => (kindOf(req) === 'cards' ? { status: 500 } : dossierReply('阿岚')));
    const ctx2 = await prepareContext(two.deps, two.scope);
    expect(await runCards(two.deps, { ctx: ctx2, turns: [] })).toEqual({ cards: [], summary: '' });
  });

  it('模型什么都没写：报「没写出东西」（让人再试一次，而不是去设置）', async () => {
    const { deps, scope } = setup((req) => (kindOf(req) === 'dossier' ? dossierReply('阿岚') : '   '));
    const run = runTurn(deps, { ...scope, session: { mode: 'chat', quality: 'fast' }, turns: [userTurn('在吗')], onDelta: () => undefined });
    await expect(run).rejects.toBeInstanceOf(RoleplayError);
    await expect(run).rejects.toMatchObject({ kind: 'empty' });
  });

  // 合并轮实测：DeepSeek 偶尔把整段正文写进思考、正式输出是空的（番外第二段约 8%），原样再要一次多半就有了。
  it('模型头一回什么都没写：原样再要一次，第二回有字就用；两回都空才报错', async () => {
    let writes = 0;
    const one = setup((req) => (kindOf(req) === 'dossier' ? dossierReply('阿岚') : (writes += 1) === 1 ? '  ' : '她抬起眼。'));
    const res = await runTurn(one.deps, { ...one.scope, session: { mode: 'chat', quality: 'fast' }, turns: [userTurn('在吗')], onDelta: () => undefined });
    expect(res.text).toBe('她抬起眼。');
    expect(writes).toBe(2);
    let tries = 0;
    const two = setup((req) => (kindOf(req) === 'dossier' ? dossierReply('阿岚') : ((tries += 1), '')));
    await expect(runTurn(two.deps, { ...two.scope, session: { mode: 'story', quality: 'fine' }, turns: [userTurn('夜里', 'premise')], onDelta: () => undefined })).rejects.toMatchObject({ kind: 'empty' });
    expect(tries).toBe(2);
  });

  it('cleanOutput：去掉开头自加的标题和末尾的「未完待续」', () => {
    expect(cleanOutput('【番外】\n\n正文一\r\n正文二\n（未完待续）')).toBe('正文一\n正文二');
    expect(cleanOutput('## 夜\n正文')).toBe('正文');
    expect(cleanOutput('  正文  ')).toBe('正文');
  });
});

describe('RoleplayController', () => {
  function controller(mode: 'chat' | 'story', reply?: Parameters<typeof setup>[0]) {
    const s = setup(reply);
    const session = newSession({ bookId: 'book-1', mode, target: { name: '阿岚' }, persona: { kind: 'book', name: '石九' }, quality: 'fast', at: POS, now: 5 });
    const c = new RoleplayController({ getDeps: () => s.deps, book: s.b.book, chapters: s.b.chapters, now: () => 2000, flushMs: 0 }, session);
    const states: ControllerState[] = [];
    c.subscribe((st) => states.push(st));
    const idle = async () => {
      for (let i = 0; i < 200; i++) {
        const st = c.getState();
        if (!st.busy && !st.cardsBusy && states.length > 0) return;
        await new Promise((r) => setTimeout(r, 5));
      }
      throw new Error('controller did not settle');
    };
    return { ...s, c, states, idle };
  }

  it('对话：说一句 → 对方回应写成 → 存档落盘；每一轮记着当时读到的位置', async () => {
    const { c, idle, store, states } = controller('chat');
    expect(c.send('  我来看看你 ')).toBe(true);
    expect(c.send('正在写的时候再发')).toBe(false);
    await idle();
    const turns = c.getState().session.turns;
    expect(turns.map((t) => [t.role, t.kind, t.status])).toEqual([['user', 'say', 'done'], ['assistant', 'reply', 'done']]);
    expect(turns[1].text).toBe('阿岚抬起眼：“坐。”');
    expect(turns[1].pos).toEqual(POS);
    expect(states.some((s) => s.stage?.kind === 'dossier')).toBe(true);
    const saved = await store.loadSession('book-1', c.getState().session.id);
    expect(saved?.turns).toHaveLength(2);
    expect((await store.listSessions('book-1'))[0]).toMatchObject({ target: '阿岚', rounds: 1 });
  });

  it('对话：请对方先开口，只在还没人说话时能用', async () => {
    const { c, idle } = controller('chat');
    expect(c.open()).toBe(true);
    await idle();
    expect(c.getState().session.turns[0]).toMatchObject({ kind: 'open', text: '' });
    expect(c.open()).toBe(false);
  });

  it('番外：由头 → 正文 → 行动卡和梗概；点卡接着写', async () => {
    const { c, idle, requests } = controller('story');
    c.send('夜里，帐中');
    await idle();
    let turns = c.getState().session.turns;
    expect(turns[0].kind).toBe('premise');
    expect(turns[1]).toMatchObject({ kind: 'prose', status: 'done', summary: '两人说了话' });
    expect(turns[1].cards?.map((x) => x.title)).toEqual(['石九拨旺火堆', '石九添柴']);
    expect(c.pickCard(turns[1].cards![0])).toBe(true);
    await idle();
    turns = c.getState().session.turns;
    expect(turns[2]).toMatchObject({ role: 'user', kind: 'card', text: '石九拨旺火堆。火快灭了' });
    expect(turns[3].status).toBe('done');
    const lastWrite = [...requests].reverse().find((r) => kindOf(r) === 'write') as FakeRequest;
    expect(requestText(lastWrite)).toContain('下一步：石九拨旺火堆。火快灭了');
    expectNoSpoiler(requests);
  });

  it('番外：自己写的下一步记成 custom；改过的卡也算自己写的', async () => {
    const { c, idle } = controller('story');
    c.send('夜里，帐中');
    await idle();
    c.pickCard({ title: '甲', desc: '乙' }, '我改过的下一步');
    await idle();
    expect(c.getState().session.turns[2]).toMatchObject({ kind: 'custom', text: '我改过的下一步' });
  });

  it('出错：这一轮标成出错、带人话；重试用同一句话再写，不重复追加', async () => {
    let fail = true;
    const { c, idle } = controller('chat', (req) => (kindOf(req) === 'dossier' ? dossierReply('阿岚') : fail ? { status: 402 } : '好了'));
    c.send('在吗');
    await idle();
    let last = c.getState().session.turns[1];
    expect(last.status).toBe('error');
    expect(last.errorText).toContain('余额不足');
    expect(c.regenerate()).toBe(false);
    fail = false;
    expect(c.retry()).toBe(true);
    await idle();
    last = c.getState().session.turns[1];
    expect(c.getState().session.turns).toHaveLength(2);
    expect(last).toMatchObject({ status: 'done', text: '好了' });
    expect(last.errorText).toBeUndefined();
  });

  it('读过的部分里没有这个人：给出入戏自己的说法', async () => {
    const s = setup();
    const session = newSession({ bookId: 'book-1', mode: 'chat', target: { name: '路人甲' }, persona: { kind: 'custom', name: '我' }, quality: 'fast', at: POS });
    const c = new RoleplayController({ getDeps: () => s.deps, book: s.b.book, chapters: s.b.chapters, flushMs: 0 }, session);
    c.send('在吗');
    for (let i = 0; i < 100 && c.getState().busy; i++) await new Promise((r) => setTimeout(r, 5));
    expect(c.getState().session.turns[1].errorText).toContain('读过的部分里还没有写到路人甲');
  });

  it('换一个写法：丢掉最后一轮，用同一句话重写；写成的那一轮才能换', async () => {
    let n = 0;
    const { c, idle } = controller('chat', (req) => (kindOf(req) === 'dossier' ? dossierReply('阿岚') : `第${(n += 1)}版`));
    c.send('在吗');
    await idle();
    expect(c.retry()).toBe(false);
    expect(c.regenerate()).toBe(true);
    await idle();
    expect(c.getState().session.turns.map((t) => t.text)).toEqual(['在吗', '第2版']);
  });

  it('停止：这一轮标成停下了，可以重试', async () => {
    let release: (v: Error) => void = () => undefined;
    const { c, states, idle } = controller('chat', ((req: FakeRequest) => {
      if (kindOf(req) === 'dossier') return dossierReply('阿岚');
      return new Promise<Error>((resolve) => (release = resolve));
    }) as never);
    c.send('在吗');
    for (let i = 0; i < 200 && !states.some((s) => s.stage?.kind === 'thinking'); i++) await new Promise((r) => setTimeout(r, 5));
    expect(c.getState().busy).toBe(true);
    c.stop();
    release(new Error('aborted'));
    await idle();
    expect(c.getState().session.turns[1].status).toBe('stopped');
    expect(c.retry()).toBe(true);
    release(new Error('aborted'));
  });

  it('换一个写法没换成：原来写成的那一轮还在，并告诉读者为什么', async () => {
    let fail = false;
    const { c, idle, store } = controller('chat', (req) => (kindOf(req) === 'dossier' ? dossierReply('阿岚') : fail ? { status: 402 } : '第一版'));
    c.send('在吗');
    await idle();
    fail = true;
    expect(c.regenerate()).toBe(true);
    await idle();
    const last = c.getState().session.turns[1];
    expect(last).toMatchObject({ text: '第一版', status: 'done' });
    expect(c.getState().notice).toContain('余额不足');
    expect((await store.loadSession('book-1', c.getState().session.id))?.turns[1].text).toBe('第一版');
  });

  it('只剩读者那句话（还没出字就被杀掉）：重试是补写这一轮，不再追加一句，由头还是由头', async () => {
    const s = setup();
    const session = newSession({ bookId: 'book-1', mode: 'story', target: { name: '阿岚' }, persona: { kind: 'book', name: '石九' }, quality: 'fast', at: POS });
    session.turns = [userTurn('夜里，帐中', 'premise')];
    const c = new RoleplayController({ getDeps: () => s.deps, book: s.b.book, chapters: s.b.chapters, flushMs: 0 }, session);
    expect(c.retry()).toBe(true);
    for (let i = 0; i < 300 && (c.getState().busy || c.getState().cardsBusy || c.getState().session.turns.length < 2); i++) await new Promise((r) => setTimeout(r, 5));
    const turns = c.getState().session.turns;
    expect(turns.map((t) => t.kind)).toEqual(['premise', 'prose']);
    const write = s.requests.find((r) => kindOf(r) === 'write') as FakeRequest;
    expect(requestText(write)).toContain('由头：夜里，帐中');
  });

  it('出卡的时候点了重写：旧的出卡作废，不会把上一版的卡贴到新写的正文上', async () => {
    let releaseCards: (v: string) => void = () => undefined;
    let n = 0;
    let cardCalls = 0;
    const { c, states } = controller('story', ((req: FakeRequest) => {
      const k = kindOf(req);
      if (k === 'dossier') return dossierReply('阿岚');
      if (k === 'cards') {
        cardCalls += 1;
        if (cardCalls === 1) return new Promise<string>((resolve) => (releaseCards = resolve));
        return '{"cards":[{"title":"新卡","desc":"新"}],"summary":"新梗概"}';
      }
      return `第${(n += 1)}版正文`;
    }) as never);
    c.send('夜里');
    for (let i = 0; i < 300 && !c.getState().cardsBusy; i++) await new Promise((r) => setTimeout(r, 5));
    expect(c.getState().cardsBusy).toBe(true);
    expect(c.regenerate()).toBe(true);
    releaseCards('{"cards":[{"title":"旧卡","desc":"旧"}],"summary":"旧梗概"}');
    for (let i = 0; i < 300 && (c.getState().busy || c.getState().cardsBusy || !c.getState().session.turns[1].cards); i++) await new Promise((r) => setTimeout(r, 5));
    const last = c.getState().session.turns[1];
    expect(last.text).toBe('第2版正文');
    expect(last.cards?.map((x) => x.title)).toEqual(['新卡']);
    expect(last.summary).toBe('新梗概');
    expect(states[states.length - 1]).toMatchObject({ busy: false, cardsBusy: false, stage: null });
  });

  it('出卡的时候点了停止：卡记成没出成，可以重出', async () => {
    const { c } = controller('story', ((req: FakeRequest) => {
      const k = kindOf(req);
      if (k === 'dossier') return dossierReply('阿岚');
      if (k === 'cards') return new Promise<string>(() => undefined);
      return '正文';
    }) as never);
    c.send('夜里');
    for (let i = 0; i < 300 && !c.getState().cardsBusy; i++) await new Promise((r) => setTimeout(r, 5));
    c.stop();
    expect(c.getState()).toMatchObject({ cardsBusy: false, stage: null });
    expect(c.getState().session.turns[1]).toMatchObject({ status: 'done', cardsFailed: true });
  });

  it('行动卡没出成：标记下来，可以单独重出', async () => {
    let cardsOk = false;
    const { c, idle } = controller('story', (req) => {
      const k = kindOf(req);
      if (k === 'dossier') return dossierReply('阿岚');
      if (k === 'cards') return cardsOk ? '{"cards":[{"title":"甲","desc":"乙"}],"summary":"s"}' : '坏的';
      return '正文';
    });
    c.send('夜里');
    await idle();
    expect(c.getState().session.turns[1]).toMatchObject({ status: 'done', cardsFailed: true });
    cardsOk = true;
    expect(c.remakeCards()).toBe(true);
    await idle();
    const last = c.getState().session.turns[1];
    expect(last.cards).toEqual([{ title: '甲', desc: '乙' }]);
    expect(last.cardsFailed).toBeUndefined();
  });

  it('每一轮都盖着存档自己的时间点（不看屏幕翻到哪；钉住的各种情况见 progress.test.ts）', async () => {
    const { c, idle } = controller('chat');
    c.send('在吗');
    await idle();
    c.send('后来呢');
    await idle();
    const { session } = c.getState();
    expect(session.at).toEqual(POS);
    expect(session.turns.map((t) => t.pos)).toEqual([POS, POS, POS, POS]);
  });

  it('离开这个存档之后不再通知界面', async () => {
    const { c, states, idle } = controller('chat');
    c.send('在吗');
    await idle();
    const n = states.length;
    c.dispose();
    c.setQuality('fine');
    expect(states.length).toBe(n);
  });
});

describe('番外先替对方算账（第六轮）', () => {
  function weighSetup(weigh: (req: FakeRequest) => string | { status: number }, cards = '{"summary":"s","cards":[{"title":"阿岚抽出短刀","desc":"x"},{"title":"石九添柴","desc":"y"}]}') {
    resetStreamState();
    resetRunCaches();
    const b = seedBook(BOOK);
    const { fetch, requests } = fakeFetch(
      (req) => {
        const k = kindOf(req);
        if (k === 'dossier') return dossierReply(req.body.messages[0].content.includes('人物「阿岚」') ? '阿岚' : '石九');
        if (k === 'cards') return cards;
        return '阿岚抬起眼：“坐。”';
      },
      { weigh },
    );
    const deps: RoleplayDeps = { fs: b.fs, store: createMemoryRoleplayStore(), config: TEST_CONFIG, fetchStream: fetch, fetchPlain: fetch, now: () => 1000 };
    const scope = { book: b.book, chapters: b.chapters, pos: POS, target: { name: '阿岚' }, persona: { kind: 'book' as const, name: '石九' } };
    return { deps, scope, requests };
  }

  it('写正文前先算一笔，算出来的接在写正文请求的落笔提醒里；算账请求也不带未读的字', async () => {
    const { deps, scope, requests } = weighSetup(() => '阿岚不会当场应，先拖着。');
    const res = await runTurn(deps, { ...scope, session: { mode: 'story', quality: 'fine' }, turns: [userTurn('夜里，帐中', 'premise')], onDelta: () => undefined });
    expect(res.weigh).toBe('阿岚不会当场应，先拖着。');
    const kinds = requests.map(kindOf).filter((k) => k !== 'dossier');
    expect(kinds).toEqual(['weigh', 'write']);
    const weighReq = requests.find((r) => kindOf(r) === 'weigh') as FakeRequest;
    expect(weighReq.body.stream).toBe(false);
    expect(weighReq.body.thinking).toEqual({ type: 'disabled' });
    expect(requestText(weighReq)).toContain('由头：夜里，帐中');
    const write = requests.find((r) => kindOf(r) === 'write') as FakeRequest;
    const last = write.body.messages[write.body.messages.length - 1];
    expect(last.role).toBe('system');
    expect(last.content).toContain('【写之前替阿岚想过的这一下】\n阿岚不会当场应，先拖着。');
    expectNoSpoiler(requests);
  });

  // 12-30 上线：番外正文默认用收窄版（按两人的关系分——亲近惯了的照平常亲近，只管僵着拿条件逼人点头的时候）。
  it('番外正文的线上请求用收窄版提示词', async () => {
    const { deps, scope, requests } = weighSetup(() => '阿岚不会当场应，先拖着。');
    await runTurn(deps, { ...scope, session: { mode: 'story', quality: 'fine' }, turns: [userTurn('夜里，帐中', 'premise')], onDelta: () => undefined });
    const write = requests.find((r) => kindOf(r) === 'write') as FakeRequest;
    const all = write.body.messages.map((m) => m.content).join('\n');
    expect(all).toContain('两个人怎么磨、怎么僵持，就是这一回合的戏');
    expect(all).toContain('两人本来就亲近惯了的，石九平常怎么亲近、怎么哄，这会儿照常');
    expect(all).toContain('石九拿条件逼阿岚点头的时候');
  });

  // 合并轮挑刺：算账里写了现成的台词，正文逐字照搬（至少 7 段），对方像照稿演。引号里的话不交给写正文的。
  it('算账里带的引号台词去掉，只留盘算', async () => {
    const { deps, scope, requests } = weighSetup(() => '阿岚先认下，冷冷回一句：“是我的。你还要怎样？”再拖到明日；嘴上说，「我记下你了」也行。');
    const res = await runTurn(deps, { ...scope, session: { mode: 'story', quality: 'fine' }, turns: [userTurn('夜里，帐中', 'premise')], onDelta: () => undefined });
    expect(res.weigh).toBe('阿岚先认下，冷冷回一句再拖到明日；嘴上说也行。');
    const write = requests.find((r) => kindOf(r) === 'write') as FakeRequest;
    expect(write.body.messages[write.body.messages.length - 1].content).not.toContain('你还要怎样');
  });

  // 收尾轮挑刺：连点词的短引号也删了，算账里剩下「只肯走到与之间」「再以为由」这种缺字。
  it('算账里点词的短引号留着，只删台词', () => {
    expect(stripWeighLines('她只肯走到“握手”与“拥抱”之间，再以「查营」为由把他支开。')).toBe(
      '她只肯走到“握手”与“拥抱”之间，再以「查营」为由把他支开。',
    );
    expect(stripWeighLines('他叫她“小妹”，她不认。')).toBe('他叫她“小妹”，她不认。');
    // 带标点的、跟在冒号逗号后面的、跟在「道」「说」后面的、太长的，都是台词。
    expect(stripWeighLines('阿岚冷冷道“滚。”她话里没有余地。')).toBe('阿岚冷冷道她话里没有余地。');
    expect(stripWeighLines('阿岚回一句：“是我的”再拖到明日。')).toBe('阿岚回一句再拖到明日。');
    expect(stripWeighLines('阿岚心里只有“你这样的人也配来要挟我的身子”这一念。')).toBe('阿岚心里只有这一念。');
    expect(stripWeighLines('阿岚只说“不行”')).toBe('阿岚只说');
  });

  it('算账失败不挡正文：照平常写，落笔提醒里没有那一块', async () => {
    const { deps, scope, requests } = weighSetup(() => ({ status: 500 }));
    const res = await runTurn(deps, { ...scope, session: { mode: 'story', quality: 'fast' }, turns: [userTurn('夜里，帐中', 'premise')], onDelta: () => undefined });
    expect(res.text).toBe('阿岚抬起眼：“坐。”');
    expect(res.weigh).toBeUndefined();
    const write = requests.find((r) => kindOf(r) === 'write') as FakeRequest;
    expect(requestText(write)).not.toContain('写之前替阿岚想过的这一下');
  });

  it('对话不算；接着写（半截正文已定了方向）不算；weigh: false 不算', async () => {
    const chat = weighSetup(() => '不该出现');
    await runTurn(chat.deps, { ...chat.scope, session: { mode: 'chat', quality: 'fast' }, turns: [userTurn('我来看看你')], onDelta: () => undefined });
    expect(chat.requests.map(kindOf)).not.toContain('weigh');
    const resume = weighSetup(() => '不该出现');
    await runTurn(resume.deps, { ...resume.scope, session: { mode: 'story', quality: 'fine' }, turns: [userTurn('夜里，帐中', 'premise')], partial: '阿岚', onDelta: () => undefined });
    expect(resume.requests.map(kindOf)).not.toContain('weigh');
    const off = weighSetup(() => '不该出现');
    await runTurn(off.deps, { ...off.scope, session: { mode: 'story', quality: 'fine' }, turns: [userTurn('夜里，帐中', 'premise')], weigh: false, onDelta: () => undefined });
    expect(off.requests.map(kindOf)).not.toContain('weigh');
  });

  // ── 12-30 修法 B 上线：账要能存下来、断了接着写时沿用 ──
  const story = { mode: 'story' as const, quality: 'fine' as const };
  const premise = () => [userTurn('夜里，帐中', 'premise')];

  it('账一算出来就交给调用方（onWeigh），这时正文请求还没发——流到一半断了账也不丢', async () => {
    const { deps, scope, requests } = weighSetup(() => '阿岚先认下：“是我的。”再拖到明日。');
    const got: { weigh: string; kinds: string[] }[] = [];
    const res = await runTurn(deps, {
      ...scope, session: story, turns: premise(), onDelta: () => undefined,
      onWeigh: (w) => got.push({ weigh: w, kinds: requests.map(kindOf).filter((k) => k !== 'dossier') }),
    });
    // 给出去的是删过台词的那份，和返回的、交给正文的是同一份；只调一次。
    expect(got).toEqual([{ weigh: '阿岚先认下再拖到明日。', kinds: ['weigh'] }]);
    expect(res.weigh).toBe('阿岚先认下再拖到明日。');
  });

  it('没算出账（算账失败 / 对话 / 关了算账）不调 onWeigh', async () => {
    const calls: string[] = [];
    const failed = weighSetup(() => ({ status: 500 }));
    await runTurn(failed.deps, { ...failed.scope, session: story, turns: premise(), onDelta: () => undefined, onWeigh: (w) => calls.push(w) });
    const chat = weighSetup(() => '不该出现');
    await runTurn(chat.deps, { ...chat.scope, session: { mode: 'chat', quality: 'fast' }, turns: [userTurn('我来看看你')], onDelta: () => undefined, onWeigh: (w) => calls.push(w) });
    const off = weighSetup(() => '不该出现');
    await runTurn(off.deps, { ...off.scope, session: story, turns: premise(), weigh: false, onDelta: () => undefined, onWeigh: (w) => calls.push(w) });
    expect(calls).toEqual([]);
  });

  it('接着写带上当初那份账（weighPrior）：不重算，正文请求里看得见它的提醒，返回也带着它', async () => {
    const { deps, scope, requests } = weighSetup(() => '不该出现');
    const calls: string[] = [];
    const res = await runTurn(deps, {
      ...scope, session: story, turns: premise(), partial: '阿岚抬起', weighPrior: ' 先稳住他，不真给。 ', onDelta: () => undefined, onWeigh: (w) => calls.push(w),
    });
    expect(requests.map(kindOf)).not.toContain('weigh');
    expect(calls).toEqual([]); // 不是新算的，不用再交一次
    expect(res.weigh).toBe('先稳住他，不真给。');
    const write = requests.find((r) => kindOf(r) === 'write') as FakeRequest;
    // 和不带半截、照这份账写时的请求一样，只在末尾多了「接着写」那两条。
    expect(write.body.messages).toEqual([
      ...storyMessages(res.ctx, premise(), { weigh: '先稳住他，不真给。', soft: 'narrow' }),
      ...continueMessages('阿岚抬起'),
    ]);
    expect(requestText(write)).toContain('【写之前替阿岚想过的这一下】\n先稳住他，不真给。');
  });

  it('接着写不带账（旧存档 / 当初没算成）：请求和以前逐字一样，返回里没有账', async () => {
    const { deps, scope, requests } = weighSetup(() => '不该出现');
    const res = await runTurn(deps, { ...scope, session: story, turns: premise(), partial: '阿岚抬起', onDelta: () => undefined });
    expect(requests.map(kindOf)).not.toContain('weigh');
    expect('weigh' in res).toBe(false);
    const write = requests.find((r) => kindOf(r) === 'write') as FakeRequest;
    expect(write.body.messages).toEqual([...storyMessages(res.ctx, premise(), { weigh: '', soft: 'narrow' }), ...continueMessages('阿岚抬起')]);
    expect(requestText(write)).not.toContain('写之前替阿岚想过的这一下');
    // 空白的账当没有。
    const blank = weighSetup(() => '不该出现');
    const res2 = await runTurn(blank.deps, { ...blank.scope, session: story, turns: premise(), partial: '阿岚抬起', weighPrior: '  ', onDelta: () => undefined });
    expect('weigh' in res2).toBe(false);
    expect((blank.requests.find((r) => kindOf(r) === 'write') as FakeRequest).body.messages).toEqual(write.body.messages);
  });

  it('上一份账只在接着写时用：不是接着写就照常新算，对话里给了也不用', async () => {
    const fresh = weighSetup(() => '新算的账。');
    const res = await runTurn(fresh.deps, { ...fresh.scope, session: story, turns: premise(), weighPrior: '旧账。', onDelta: () => undefined });
    expect(res.weigh).toBe('新算的账。');
    expect(requestText(fresh.requests.find((r) => kindOf(r) === 'write') as FakeRequest)).not.toContain('旧账。');
    const chat = weighSetup(() => '不该出现');
    const res2 = await runTurn(chat.deps, {
      ...chat.scope, session: { mode: 'chat', quality: 'fast' }, turns: [userTurn('我来看看你')], partial: '阿岚', weighPrior: '旧账。', onDelta: () => undefined,
    });
    expect('weigh' in res2).toBe(false);
    expect(requestText(chat.requests.find((r) => kindOf(r) === 'write') as FakeRequest)).not.toContain('旧账。');
  });

  it('出卡：写对方自己做什么的卡去掉，只留读者代入的人的', async () => {
    const { deps, scope } = weighSetup(() => '账');
    const turns = [userTurn('夜里，帐中', 'premise')];
    const res = await runTurn(deps, { ...scope, session: { mode: 'story', quality: 'fine' }, turns, onDelta: () => undefined });
    const prose: RoleplayTurn = { id: 'a1', role: 'assistant', kind: 'prose', text: res.text, status: 'done', createdAt: 2, pos: POS };
    const cards = await runCards(deps, { ctx: res.ctx, turns: [...turns, prose] });
    expect(cards.cards.map((c) => c.title)).toEqual(['石九添柴']);
  });
});
