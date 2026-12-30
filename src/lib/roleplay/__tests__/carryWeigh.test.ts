/**
 * 番外：每段正文前替对方算的账跟着那一轮存下来（12-30 修法 B 上线）。
 * 下一段算账带上它；换一个写法重算一份；断了接着写沿用当初那份；旧存档没有它照旧。
 */
import { RoleplayController, newSession } from '../controller';
import { resetStreamState } from '../engine';
import { resetRunCaches, type RoleplayDeps } from '../run';
import { createMemoryRoleplayStore } from '../store';
import type { RoleplayTurn } from '../types';
import { TEST_CONFIG, dossierReply, fakeFetch, kindOf, requestText, seedBook, type FakeReply, type FakeRequest } from '../testing/fixtures';

const BOOK = [
  { title: '第一章 初见', blocks: ['营里起了风。', '阿岚掀开帐帘，眉眼清秀，一身短甲。', '她看了石九一眼：“你来做什么？”'] },
  { title: '第二章 夜谈', blocks: ['石九坐在火边。', '阿岚把刀放下，挨着他坐了。', '火光照着两个人。'] },
];
const POS = { chapterIdx: 1, blockIdx: 2 };
const CARRY = '【上一段替阿岚想过的（读者没看见）】';
const NOTE = '【写之前替阿岚想过的这一下】';

/** 算账第 n 次回「账n。」；正文第 n 次默认回「正文n。」。 */
function controllerWith(
  opts: { mode?: 'chat' | 'story'; write?: (n: number) => FakeReply; weigh?: (n: number) => FakeReply; turns?: RoleplayTurn[] } = {},
) {
  resetStreamState();
  resetRunCaches();
  const b = seedBook(BOOK);
  const store = createMemoryRoleplayStore();
  let writes = 0;
  let weighs = 0;
  const { fetch, requests } = fakeFetch(
    (req) => {
      const k = kindOf(req);
      if (k === 'dossier') return dossierReply('阿岚');
      if (k === 'write') return (opts.write ?? ((n) => `正文${n}。`))((writes += 1));
      if (k === 'cards') return '{"summary":"两人说了话","cards":[{"title":"石九拨旺火堆","desc":"火快灭了"}]}';
      return '{}';
    },
    { weigh: () => (opts.weigh ?? ((n) => `账${n}。`))((weighs += 1)) },
  );
  const deps: RoleplayDeps = { fs: b.fs, store, config: TEST_CONFIG, fetchStream: fetch, fetchPlain: fetch, now: () => 1000 };
  const session = {
    ...newSession({ bookId: 'book-1', mode: opts.mode ?? 'story', target: { name: '阿岚' }, persona: { kind: 'book', name: '石九' }, quality: 'fast', at: POS, now: 5 }),
    turns: opts.turns ?? [],
  };
  const c = new RoleplayController({ getDeps: () => deps, book: b.book, chapters: b.chapters, now: () => 2000, flushMs: 0 }, session);
  const idle = async () => {
    for (let i = 0; i < 400; i++) {
      if (!c.getState().busy && !c.getState().cardsBusy) return;
      await new Promise((r) => setTimeout(r, 5));
    }
    throw new Error('controller did not settle');
  };
  const of = (kind: ReturnType<typeof kindOf>) => requests.filter((r) => kindOf(r) === kind);
  const turns = () => c.getState().session.turns;
  const saved = async () => (await store.loadSession('book-1', c.getState().session.id))?.turns ?? [];
  /** 真机上是流到一半断掉；这里把最后一轮手动改成那个样子。 */
  const patchLast = (change: Partial<RoleplayTurn>) => {
    const ts = turns();
    (c as unknown as { setTurns(t: RoleplayTurn[]): void }).setTurns([...ts.slice(0, -1), { ...ts[ts.length - 1], ...change }]);
  };
  return { c, idle, requests, of, turns, saved, patchLast };
}

describe('RoleplayController · 番外的账跟着存档走', () => {
  it('写完一段：这一轮记着当时的账，存档里也有；下一段算账带上它，写成后记的是自己那份新账', async () => {
    const { c, idle, of, turns, saved } = controllerWith();
    c.send('夜里，帐中');
    await idle();
    expect(turns()[1]).toMatchObject({ status: 'done', text: '正文1。', weigh: '账1。' });
    expect((await saved())[1].weigh).toBe('账1。');
    // 第一段前面没有别的段：算账请求里没有那一块。
    expect(requestText(of('weigh')[0])).not.toContain(CARRY);

    c.send('石九把刀推回去');
    await idle();
    expect(of('weigh')).toHaveLength(2);
    expect(requestText(of('weigh')[1])).toContain(`${CARRY}\n账1。`);
    expect(turns()[3]).toMatchObject({ status: 'done', text: '正文2。', weigh: '账2。' });
    expect(turns()[1].weigh).toBe('账1。'); // 前一段的账不动
    const disk = await saved();
    expect([disk[1].weigh, disk[3].weigh]).toEqual(['账1。', '账2。']);
    // 读者的话那几轮不带账。
    expect('weigh' in turns()[0] || 'weigh' in turns()[2]).toBe(false);
  });

  it('换一个写法：重算一份，换成新账；重算时带的是再上一段的账，不是被换掉的这份', async () => {
    const { c, idle, of, turns, saved } = controllerWith();
    c.send('夜里，帐中');
    await idle();
    c.send('石九把刀推回去');
    await idle();
    expect(turns()[3].weigh).toBe('账2。');

    expect(c.regenerate()).toBe(true);
    // 一点下去旧账就跟旧稿一起撤了：新账没算出来之前，这一轮不挂着别人的账。
    expect('weigh' in turns()[3]).toBe(false);
    await idle();
    expect(of('weigh')).toHaveLength(3);
    const again = requestText(of('weigh')[2]);
    expect(again).toContain(`${CARRY}\n账1。`);
    expect(again).not.toContain('账2。');
    expect(turns()[3]).toMatchObject({ status: 'done', text: '正文3。', weigh: '账3。' });
    expect((await saved())[3].weigh).toBe('账3。');
    // 正文拿到的也是新账。
    const write = requestText(of('write').pop() as FakeRequest);
    expect(write).toContain(`${NOTE}\n账3。`);
    expect(write).not.toContain('账2。');
  });

  it('换一个写法、这回算账没算成：旧账不留在新稿上（下一段照没有账算）', async () => {
    const { c, idle, turns, saved } = controllerWith({ weigh: (n) => (n === 1 ? '账1。' : { status: 500 }) });
    c.send('夜里，帐中');
    await idle();
    c.regenerate();
    await idle();
    expect(turns()[1]).toMatchObject({ status: 'done', text: '正文2。' });
    expect('weigh' in turns()[1]).toBe(false);
    expect('weigh' in (await saved())[1]).toBe(false);
  });

  it('换一个写法没换成（一个字没写出来）：旧稿放回去，旧账跟着回来', async () => {
    const { c, idle, of, turns, saved } = controllerWith({ write: (n) => (n === 1 ? '正文1。' : new Error('socket hang up')) });
    c.send('夜里，帐中');
    await idle();
    c.regenerate();
    await idle();
    expect(of('weigh')).toHaveLength(2); // 新账算过了（账2），但新稿没写成
    expect(turns()[1]).toMatchObject({ status: 'done', text: '正文1。', weigh: '账1。' });
    expect(c.getState().notice).toContain('原来那一版还在');
    expect((await saved())[1].weigh).toBe('账1。');
  });

  it('账算出来了、正文断了：账留在这一轮上（存档里也有）；接着写不重算、沿用它，写成后还在', async () => {
    const { c, idle, of, turns, saved, patchLast } = controllerWith({ write: (n) => (n <= 2 ? new Error('socket hang up') : '：“坐。”') });
    c.send('夜里，帐中');
    await idle();
    expect(turns()[1]).toMatchObject({ status: 'error', weigh: '账1。' });
    expect((await saved())[1].weigh).toBe('账1。');

    patchLast({ text: '阿岚抬起眼', status: 'error', errorText: 'x' });
    expect(c.resume()).toBe(true);
    expect(turns()[1].weigh).toBe('账1。'); // 接着写不撤账
    await idle();
    expect(of('weigh')).toHaveLength(1);
    expect(requestText(of('write').pop() as FakeRequest)).toContain(`${NOTE}\n账1。`);
    expect(turns()[1]).toMatchObject({ status: 'done', text: '阿岚抬起眼：“坐。”', weigh: '账1。' });
    expect((await saved())[1].weigh).toBe('账1。');

    // 再下一段算账，带的就是这份沿用下来的账。
    c.send('石九把刀推回去');
    await idle();
    expect(requestText(of('weigh')[1])).toContain(`${CARRY}\n账1。`);
  });

  it('接着写又断了：账还在', async () => {
    const { c, idle, of, turns, patchLast } = controllerWith({ write: () => new Error('socket hang up') });
    c.send('夜里，帐中');
    await idle();
    patchLast({ text: '阿岚抬起眼', status: 'stopped' });
    c.resume();
    await idle();
    expect(of('weigh')).toHaveLength(1);
    expect(turns()[1]).toMatchObject({ status: 'error', text: '阿岚抬起眼', weigh: '账1。' });
  });

  it('断了之后选「重写」：重算一份新账；新稿一个字没写出来就失败，半截和它当初的账一起放回去', async () => {
    const { c, idle, of, turns, patchLast } = controllerWith({ write: (n) => (n <= 2 ? new Error('socket hang up') : n <= 4 ? new Error('again') : '正文。') });
    c.send('夜里，帐中');
    await idle();
    patchLast({ text: '阿岚抬起眼', status: 'error', errorText: 'x' });
    expect(c.retry()).toBe(true);
    await idle();
    expect(of('weigh')).toHaveLength(2);
    expect(turns()[1]).toMatchObject({ status: 'error', text: '阿岚抬起眼', weigh: '账1。' });
    // 再重写一次写成了：换成这一次新算的账。
    expect(c.retry()).toBe(true);
    await idle();
    expect(turns()[1]).toMatchObject({ status: 'done', text: '正文。', weigh: '账3。' });
  });

  it('旧存档（上一段没记账）照旧能写：第二段的算账请求里不多出那一块，写成后这一段开始记账', async () => {
    const old: RoleplayTurn[] = [
      { id: 'u-old', role: 'user', kind: 'premise', text: '夜里，帐中', status: 'done', createdAt: 1, pos: POS },
      { id: 'a-old', role: 'assistant', kind: 'prose', text: '阿岚把刀横在膝上，没有抬头。', status: 'done', createdAt: 1, pos: POS, summary: '两人对坐' },
    ];
    const { c, idle, of, turns } = controllerWith({ turns: old });
    c.send('石九把刀推回去');
    await idle();
    const weigh = requestText(of('weigh')[0]);
    expect(weigh).not.toContain(CARRY);
    expect(weigh).toContain('【上一段的末尾】\n……阿岚把刀横在膝上，没有抬头。');
    expect('weigh' in turns()[1]).toBe(false);
    expect(turns()[3]).toMatchObject({ status: 'done', weigh: '账1。' });
  });

  it('旧存档里断着的半截（没记账）：接着写照旧，不算账、正文请求里没有那块提醒', async () => {
    const old: RoleplayTurn[] = [
      { id: 'u-old', role: 'user', kind: 'premise', text: '夜里，帐中', status: 'done', createdAt: 1, pos: POS },
      { id: 'a-old', role: 'assistant', kind: 'prose', text: '阿岚抬起眼', status: 'stopped', createdAt: 1, pos: POS },
    ];
    const { c, idle, of, turns } = controllerWith({ turns: old, write: () => '：“坐。”' });
    expect(c.resume()).toBe(true);
    await idle();
    expect(of('weigh')).toHaveLength(0);
    expect(requestText(of('write')[0])).not.toContain(NOTE);
    expect(turns()[1]).toMatchObject({ status: 'done', text: '阿岚抬起眼：“坐。”' });
    expect('weigh' in turns()[1]).toBe(false);
  });

  it('对话不碰账：不算，轮次上也不记', async () => {
    const { c, idle, of, turns, saved } = controllerWith({ mode: 'chat' });
    c.send('在吗');
    await idle();
    expect(of('weigh')).toHaveLength(0);
    expect(turns()[1].status).toBe('done');
    expect('weigh' in turns()[1]).toBe(false);
    expect('weigh' in (await saved())[1]).toBe(false);
  });
});
