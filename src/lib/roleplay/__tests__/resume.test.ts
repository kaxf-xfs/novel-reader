/** 写到一半断了之后「接着写」：接缝怎么接、状态机怎么走、字一个不丢。 */
import { AiError } from '../../ai/client';
import { INTERRUPTED_TEXT, RoleplayController, newSession } from '../controller';
import { resetStreamState } from '../engine';
import { CONTINUE_NOTE, joinContinuation, resetRunCaches, type RoleplayDeps } from '../run';
import { createMemoryRoleplayStore } from '../store';
import { TEST_CONFIG, dossierReply, fakeFetch, kindOf, seedBook, type FakeReply, type FakeRequest } from '../testing/fixtures';

const BOOK = [
  { title: '第一章 初见', blocks: ['营里起了风。', '阿岚掀开帐帘，眉眼清秀，一身短甲。', '她看了石九一眼：“你来做什么？”'] },
  { title: '第二章 夜谈', blocks: ['石九坐在火边。', '阿岚把刀放下，挨着他坐了。', '火光照着两个人。'] },
];
const POS = { chapterIdx: 1, blockIdx: 2 };

describe('joinContinuation', () => {
  it('断在句子中间：直接接上', () => {
    expect(joinContinuation('她抬起', '眼，看着你。')).toBe('她抬起眼，看着你。');
  });
  it('模型把半截末尾又抄了一遍：去掉重叠', () => {
    expect(joinContinuation('她抬起眼，看着你的脸', '看着你的脸，没有说话。')).toBe('她抬起眼，看着你的脸，没有说话。');
    expect(joinContinuation('阿岚抬起眼', '阿岚抬起眼：“坐。”')).toBe('阿岚抬起眼：“坐。”');
  });
  it('断在段落之间：隔一个换行', () => {
    expect(joinContinuation('第一段。\n', '第二段。')).toBe('第一段。\n第二段。');
    expect(joinContinuation('第一段。', '\n\n第二段。')).toBe('第一段。\n第二段。');
  });
  it('什么都没补：半截就是全部', () => {
    expect(joinContinuation('写完了。', '   ')).toBe('写完了。');
  });
  it('三个字以内的巧合不算重叠', () => {
    expect(joinContinuation('他说好', '好的。')).toBe('他说好好的。');
  });
});

function controllerWith(reply: (req: FakeRequest, n: number) => FakeReply, mode: 'chat' | 'story' = 'chat') {
  resetStreamState();
  resetRunCaches();
  const b = seedBook(BOOK);
  const store = createMemoryRoleplayStore();
  let writes = 0;
  const { fetch, requests } = fakeFetch((req) => {
    const k = kindOf(req);
    if (k === 'dossier') return dossierReply('阿岚');
    if (k === 'write') return reply(req, (writes += 1));
    if (k === 'cards') return '{"summary":"两人说了话","cards":[{"title":"石九拨旺火堆","desc":"火快灭了"}]}';
    return '{}';
  });
  const deps: RoleplayDeps = { fs: b.fs, store, config: TEST_CONFIG, fetchStream: fetch, fetchPlain: fetch, now: () => 1000 };
  const session = newSession({ bookId: 'book-1', mode, target: { name: '阿岚' }, persona: { kind: 'book', name: '石九' }, quality: 'fast', now: 5 });
  const c = new RoleplayController({ getDeps: () => deps, book: b.book, chapters: b.chapters, getPos: () => POS, now: () => 2000, flushMs: 0 }, session);
  const idle = async () => {
    for (let i = 0; i < 400; i++) {
      if (!c.getState().busy && !c.getState().cardsBusy) return;
      await new Promise((r) => setTimeout(r, 5));
    }
    throw new Error('controller did not settle');
  };
  return { c, idle, requests, store };
}

describe('RoleplayController · 接着写', () => {
  it('出错留下半截 → resume 带着半截续写 → 接成一整条、落盘', async () => {
    const { c, idle, requests, store } = controllerWith((_req, n) => (n <= 2 ? new Error('socket hang up') : '：“坐。”'));
    // 第一次：流式一上来就断、改发的整段也断（两个请求）→ 没字。先手动造一个「已经写出半截」的现场
    c.send('在吗');
    await idle();
    expect(c.getState().session.turns[1].status).toBe('error');
    expect(c.canResume()).toBe(false); // 没字的时候只能重来
    expect(c.resume()).toBe(false);

    // 有半截的现场：把最后一轮的字补成半截（真机上是流到一半断掉）
    const turns = c.getState().session.turns;
    (c as unknown as { setTurns(t: typeof turns): void }).setTurns([...turns.slice(0, -1), { ...turns[1], text: '阿岚抬起眼', status: 'stopped' }]);
    expect(c.canResume()).toBe(true);
    expect(c.resume()).toBe(true);
    expect(c.resume()).toBe(false); // 正在写时不能再点
    await idle();
    const last = c.getState().session.turns[1];
    expect(last).toMatchObject({ status: 'done', text: '阿岚抬起眼：“坐。”' });
    const lastReq = requests.filter((r) => kindOf(r) === 'write').pop()!;
    expect(lastReq.body.messages.slice(-2)).toEqual([
      { role: 'assistant', content: '阿岚抬起眼' },
      { role: 'user', content: CONTINUE_NOTE },
    ]);
    const saved = await store.loadSession('book-1', c.getState().session.id);
    expect(saved?.turns[1].text).toBe('阿岚抬起眼：“坐。”');
  });

  it('接着写又断了：半截还在，一个字不丢', async () => {
    const { c, idle } = controllerWith(() => new Error('socket hang up'));
    c.send('在吗');
    await idle();
    const turns = c.getState().session.turns;
    (c as unknown as { setTurns(t: typeof turns): void }).setTurns([...turns.slice(0, -1), { ...turns[1], text: '阿岚抬起眼', status: 'error' }]);
    c.resume();
    await idle();
    expect(c.getState().session.turns[1]).toMatchObject({ status: 'error', text: '阿岚抬起眼' });
    expect(c.canResume()).toBe(true);
  });

  it('接着写时模型什么都没补：当作写完，不报「没写出东西」', async () => {
    const { c, idle } = controllerWith((_req, n) => (n === 1 ? new Error('x') : '   '));
    c.send('在吗');
    await idle();
    const turns = c.getState().session.turns;
    (c as unknown as { setTurns(t: typeof turns): void }).setTurns([...turns.slice(0, -1), { ...turns[1], text: '阿岚点了点头。', status: 'stopped' }]);
    c.resume();
    await idle();
    expect(c.getState().session.turns[1]).toMatchObject({ status: 'done', text: '阿岚点了点头。' });
  });

  it('写的途中去过后台、之后断网：出错那句换成「锁屏或切到别的 App 时连接断了」；没去过后台就照常', async () => {
    let release: (v: FakeReply) => void = () => undefined;
    let asked = false;
    const { c, idle } = controllerWith((_req, n) => {
      if (n > 1) return new AiError('network', '网络错误'); // 第二轮：没去后台，照样断网
      asked = true;
      return new Promise<FakeReply>((r) => (release = r)) as unknown as FakeReply;
    });
    c.send('在吗');
    for (let i = 0; i < 400 && !asked; i++) await new Promise((r) => setTimeout(r, 5));
    c.noteBackground();
    release(new AiError('network', '网络错误'));
    await idle();
    expect(c.getState().session.turns[1].errorText).toBe(INTERRUPTED_TEXT);

    // 下一轮没去后台：照常的网络错误文案
    c.retry();
    await idle();
    expect(c.getState().session.turns).toHaveLength(2);
    expect(c.getState().session.turns[1].status).toBe('error');
    expect(c.getState().session.turns[1].errorText).not.toBe(INTERRUPTED_TEXT);
  });
});

describe('RoleplayController · 审阅后补的两处', () => {
  it('番外写完到出卡之间没有「什么都没在做」的那一下（不然后台登记表会提前拿掉状态机、keep-awake 也会关）', async () => {
    const { c, idle } = controllerWith(() => '正文一段。', 'story');
    const seen: { busy: boolean; cardsBusy: boolean }[] = [];
    c.subscribe((st) => seen.push({ busy: st.busy, cardsBusy: st.cardsBusy }));
    c.send('夜里，帐中');
    await idle();
    const firstIdle = seen.findIndex((st, i) => i > 0 && !st.busy && seen[i - 1].busy);
    expect(firstIdle).toBeGreaterThan(0);
    expect(seen[firstIdle].cardsBusy).toBe(true);
    expect(c.getState().session.turns[1].cards?.length).toBe(1);
  });

  it('写出半截后点「重写」、新的一次一个字没写出来就失败：半截放回去，不丢', async () => {
    const { c, idle } = controllerWith(() => new Error('socket hang up'));
    c.send('在吗');
    await idle();
    const turns = c.getState().session.turns;
    (c as unknown as { setTurns(t: typeof turns): void }).setTurns([...turns.slice(0, -1), { ...turns[1], text: '阿岚抬起眼', status: 'error', errorText: 'x' }]);
    expect(c.retry()).toBe(true);
    await idle();
    expect(c.getState().session.turns[1]).toMatchObject({ status: 'error', text: '阿岚抬起眼' });
    expect(c.getState().notice).toContain('上次写出来的还在');
    expect(c.canResume()).toBe(true);
  });
});
