/**
 * 入戏：存档钉住时间点和小传（按阅读进度的状态管理）。
 * 示例文字是为测试现写的，不是任何一本真实小说的内容。
 */
import { RoleplayController, newSession, turnsWithin, type ControllerEnv } from '../controller';
import { DOSSIER_PROMPT_VERSION, dossierId, type Dossier } from '../dossier';
import { resetStreamState } from '../engine';
import { createFurthestTracker } from '../furthest';
import { maxPos, type ReadPos } from '../position';
import { ensureDossier, resetRunCaches, type RoleplayDeps } from '../run';
import { createMemoryRoleplayStore, sanitizeSession } from '../store';
import { TEST_CONFIG, dossierReply, fakeFetch, kindOf, requestText, seedBook, type FakeReply, type FakeRequest } from '../testing/fixtures';
import type { RoleplaySession, RoleplayTurn } from '../types';

const BOOK = [
  { title: '第一章 初见', blocks: ['营里起了风。', '阿岚掀开帐帘，眉眼清秀。', '她看了石九一眼：“你来做什么？”', '石九没有答话。'] },
  { title: '第二章 夜谈', blocks: ['石九坐在火边。', '阿岚把刀放下，挨着石九坐了。', '篝火照着两个人。'] },
  { title: '第三章 山道', blocks: ['阿岚对石九说起那场雪崩。', '石九递给阿岚一杯毒酒。', '阿岚没有喝。'] },
  { title: '第四章 真相', blocks: ['阿岚原来是公主。', '石九跪下了。'] },
];
/** 读完第一章。 */
const P1: ReadPos = { chapterIdx: 0, blockIdx: 4 };
/** 读完第三章。 */
const P3: ReadPos = { chapterIdx: 2, blockIdx: 3 };
/** 读完第四章。 */
const P4: ReadPos = { chapterIdx: 3, blockIdx: 2 };
/** 第一章之后才出现的字：钉在第一章的戏里，任何请求都不该有。 */
const AFTER_P1 = ['篝火', '雪崩', '毒酒', '公主', '跪下'];

type Reply = (req: FakeRequest) => FakeReply | Promise<FakeReply>;

function setup(reply?: Reply) {
  resetStreamState();
  resetRunCaches();
  const b = seedBook(BOOK);
  const store = createMemoryRoleplayStore();
  let built = 0;
  const { fetch, requests } = fakeFetch(
    reply ??
      ((req) => {
        if (kindOf(req) === 'dossier') {
          built += 1;
          return dossierReply(req.body.messages[0].content.includes('人物「阿岚」') ? '阿岚' : '石九', `立传第${built}次。`);
        }
        if (kindOf(req) === 'cards') return '{"summary":"两人说了话","cards":[{"title":"石九添柴","desc":"夜还长"}]}';
        return '阿岚抬起眼：“坐。”';
      }),
  );
  let clock = 1000;
  const deps: RoleplayDeps = { fs: b.fs, store, config: TEST_CONFIG, fetchStream: fetch, fetchPlain: fetch, now: () => (clock += 1) };
  const open = (session: RoleplaySession, over: Partial<ControllerEnv> = {}) => {
    const c = new RoleplayController({ getDeps: () => deps, book: b.book, chapters: b.chapters, now: () => 2000, flushMs: 0, ...over }, session);
    const idle = async () => {
      for (let i = 0; i < 400; i++) {
        const st = c.getState();
        if (!st.busy && !st.cardsBusy) return;
        await new Promise((r) => setTimeout(r, 5));
      }
      throw new Error('controller did not settle');
    };
    const say = async (text: string) => {
      expect(c.send(text)).toBe(true);
      await idle();
    };
    return { c, idle, say };
  };
  const fresh = (at: ReadPos, over: Partial<Parameters<typeof newSession>[0]> = {}) =>
    newSession({ bookId: 'book-1', mode: 'chat', target: { name: '阿岚' }, persona: { kind: 'book', name: '石九' }, quality: 'fast', at, now: 5, ...over });
  const dossierCalls = () => requests.filter((r) => kindOf(r) === 'dossier');
  const writes = () => requests.filter((r) => kindOf(r) === 'write');
  return { b, store, deps, requests, open, fresh, dossierCalls, writes };
}

function expectNone(requests: FakeRequest[], words: string[]) {
  expect(requests.length).toBeGreaterThan(0);
  for (const r of requests) for (const w of words) expect(requestText(r)).not.toContain(w);
}

/** 直接往库里放一份小传（不经模型）。 */
function plant(name: string, focus: string, at: ReadPos, over: Partial<Dossier> = {}): Dossier {
  const d = {
    name, focus, at, sections: { 性情: `${name}的性情·${over.promptVersion ?? '现版'}`, 眼下: '在帐中' }, quotes: [], runs: [], partial: false,
    model: 'm', promptVersion: DOSSIER_PROMPT_VERSION, createdAt: 50, ...over,
  };
  return { ...d, id: over.id ?? dossierId(d) };
}

function turn(id: string, role: 'user' | 'assistant', text: string, pos: ReadPos): RoleplayTurn {
  return { id, role, kind: role === 'user' ? 'say' : 'reply', text, status: 'done', createdAt: 1, pos };
}

describe('turnsWithin（请求里能带的前文）', () => {
  it('新存档每一轮都不晚于时间点：一条不筛', () => {
    const turns = [turn('u1', 'user', '甲', P1), turn('a1', 'assistant', '乙', P1), turn('u2', 'user', '丙', P1)];
    expect(turnsWithin(turns, P1)).toEqual(turns);
    expect(turnsWithin([], P1)).toEqual([]);
  });

  it('晚于时间点的整组不带（一问一答不拆开）；最后一组一定带', () => {
    const turns = [
      turn('u1', 'user', '早先的话', P1), turn('a1', 'assistant', '早先的回应', P1),
      turn('u2', 'user', '后来的话', P3), turn('a2', 'assistant', '后来的回应', P3),
      // 话是早先说的，回应却是后来重写的：也算后来的
      turn('u3', 'user', '半早半晚', P1), turn('a3', 'assistant', '后来重写的', P3),
      turn('u4', 'user', '刚说的', P1),
    ];
    expect(turnsWithin(turns, P1).map((t) => t.id)).toEqual(['u1', 'a1', 'u4']);
    expect(turnsWithin(turns, P3).map((t) => t.id)).toEqual(['u1', 'a1', 'u2', 'a2', 'u3', 'a3', 'u4']);
    // 最后一组哪怕盖着靠后的位置也带（那是读者刚发的）
    expect(turnsWithin([turn('u9', 'user', '刚说的', P4)], P1).map((t) => t.id)).toEqual(['u9']);
  });
});

describe('存档钉住时间点和小传', () => {
  it('第一轮立好小传就记在存档上；之后每一轮都用这两份，不再立、不看别处', async () => {
    const s = setup();
    const { c, say } = s.open(s.fresh(P1));
    await say('在吗');
    expect(s.dossierCalls()).toHaveLength(2);
    const pins = c.getState().session.dossiers;
    expect(pins?.target).toBeTruthy();
    expect(pins?.persona).toBeTruthy();
    expect((await s.store.loadDossier('book-1', pins?.target ?? ''))?.name).toBe('阿岚');
    expect((await s.store.loadDossier('book-1', pins?.persona ?? ''))?.name).toBe('石九');

    await say('后来呢');
    await say('再后来');
    expect(s.dossierCalls()).toHaveLength(2);
    expect(c.getState().session.dossiers).toEqual(pins);
    expect(c.getState().session.at).toEqual(P1);
    expectNone(s.requests, AFTER_P1);
    // 落盘的存档、列表行都带着
    expect((await s.store.loadSession('book-1', c.getState().session.id))?.dossiers).toEqual(pins);
    expect((await s.store.listSessions('book-1'))[0].dossierIds.sort()).toEqual([pins?.target, pins?.persona].sort());
  });

  it('读远了、别处又立了更新的小传：回来接着聊，对方还是当时那一份，后来的事一个字不进请求', async () => {
    const s = setup();
    const first = s.open(s.fresh(P1));
    await first.say('在吗');
    const saved = first.c.getState().session;
    // 读到第四章，另开一场戏：库里多了两份第四章的小传
    const later = s.open(s.fresh(P4));
    await later.say('你到底是谁');
    expect(s.dossierCalls()).toHaveLength(4);
    expect(requestText(s.writes()[1])).toContain('公主');

    // 回到第一章那一档（从盘上读回来，像重开 App 一样）
    const back = await s.store.loadSession('book-1', saved.id);
    expect(back?.at).toEqual(P1);
    const again = s.open(back as RoleplaySession);
    const before = s.requests.length;
    await again.say('我们接着说');
    const mine = s.requests.slice(before);
    expect(mine.filter((r) => kindOf(r) === 'dossier')).toHaveLength(0);
    expectNone(mine, AFTER_P1);
    expect(requestText(mine[mine.length - 1])).toContain('立传第1次');
    expect(again.c.getState().session.dossiers).toEqual(saved.dossiers);
  });

  it('反过来：停在第四章的存档，书翻回第一章再点开，照样按第四章取材，不穿帮', async () => {
    const s = setup();
    const { c, say } = s.open(s.fresh(P4));
    await say('你到底是谁');
    const pins = c.getState().session.dossiers;
    const back = (await s.store.loadSession('book-1', c.getState().session.id)) as RoleplaySession;
    // 屏幕翻到哪不再传给状态机：重开之后还是第四章的那个人
    const again = s.open(back);
    const before = s.requests.length;
    await again.say('方才的话还作数么');
    const mine = s.requests.slice(before);
    expect(mine.filter((r) => kindOf(r) === 'dossier')).toHaveLength(0);
    expect(requestText(mine[mine.length - 1])).toContain('你到底是谁'); // 第四章的前文带着
    expect(requestText(mine[mine.length - 1])).toContain('石九跪下了'); // 「读到这里」是第四章
    expect(again.c.getState().session.dossiers).toEqual(pins);
    expect(again.c.getState().session.turns.every((t) => t.pos.chapterIdx === 3)).toBe(true);
  });

  it('同一个时间点再开一档：直接用已经立好的那两份，不等、不花钱', async () => {
    const s = setup();
    const first = s.open(s.fresh(P1));
    await first.say('在吗');
    const second = s.open(s.fresh(P1));
    await second.say('又见面了');
    expect(s.dossierCalls()).toHaveLength(2);
    expect(second.c.getState().session.dossiers).toEqual(first.c.getState().session.dossiers);
  });

  it('时间点比已有的小传都早（比如只看到章名）：那些不能用，按这个时间点另立', async () => {
    const s = setup();
    await s.store.putDossier('book-1', plant('阿岚', '石九', P3));
    await s.store.putDossier('book-1', plant('石九', '阿岚', P3));
    const { c, say } = s.open(s.fresh({ chapterIdx: 1, blockIdx: 2 }));
    await say('在吗');
    expect(s.dossierCalls()).toHaveLength(2);
    expectNone(s.requests, ['雪崩', '毒酒', '公主', '篝火']);
    const pinned = await s.store.loadDossier('book-1', c.getState().session.dossiers?.target ?? '');
    expect(pinned?.at).toEqual({ chapterIdx: 1, blockIdx: 2 });
  });

  it('读者自己设的人物：只钉对方那一份', async () => {
    const s = setup();
    const { c, say } = s.open(s.fresh(P1, { persona: { kind: 'custom', name: '过路人', note: '路过的' } }));
    await say('借问一声');
    expect(s.dossierCalls()).toHaveLength(1);
    expect(c.getState().session.dossiers?.target).toBeTruthy();
    expect(c.getState().session.dossiers?.persona).toBeUndefined();
  });

  it('番外备小传的时候能停下（stop 走的是同一个取消）', async () => {
    const s = setup();
    const { c, say, idle } = s.open(s.fresh(P1, { mode: 'story' }));
    await say('雨夜，她来还伞。');
    const pins = c.getState().session.dossiers;
    expect(c.rebuildDossier()).toBe(true);
    c.stop();
    await idle();
    expect(c.getState().preparing).toBe(false);
    expect(c.getState().session.dossiers).toEqual(pins);
  });

  it('番外也一样：段落、行动卡都按存档的时间点', async () => {
    const s = setup();
    const { c, say } = s.open(s.fresh(P1, { mode: 'story' }));
    await say('雨夜，她来还伞。');
    const pins = c.getState().session.dossiers;
    expect(pins?.target).toBeTruthy();
    await say('石九把伞接过来。');
    expect(s.dossierCalls()).toHaveLength(2);
    expect(c.getState().session.dossiers).toEqual(pins);
    expectNone(s.requests, AFTER_P1);
  });
});

describe('提示词升级之后', () => {
  it('老存档钉着的是旧版小传：继续用它，不悄悄重立；新开的档才按新版立', async () => {
    const s = setup();
    const oldTarget = plant('阿岚', '石九', P1, { promptVersion: 'rp-d1' });
    const oldPersona = plant('石九', '阿岚', P1, { promptVersion: 'rp-d1' });
    const session: RoleplaySession = {
      ...s.fresh(P1), turns: [turn('u1', 'user', '在吗', P1), turn('a1', 'assistant', '在。', P1)],
      dossiers: { target: oldTarget.id, persona: oldPersona.id },
    };
    await s.store.saveSession(session);
    await s.store.putDossier('book-1', oldTarget);
    await s.store.putDossier('book-1', oldPersona);

    const old = s.open(session);
    await old.say('接着说');
    expect(s.dossierCalls()).toHaveLength(0);
    expect(requestText(s.writes()[0])).toContain('阿岚的性情·rp-d1');
    expect(old.c.getState().session.dossiers).toEqual({ target: oldTarget.id, persona: oldPersona.id });

    // 新开一档：旧版的不认，立新的；老存档钉着的那两份还在
    const fresh = s.open(s.fresh(P1));
    await fresh.say('初次见面');
    expect(s.dossierCalls()).toHaveLength(2);
    expect(await s.store.loadDossier('book-1', oldTarget.id)).not.toBeNull();
    expect(await s.store.loadDossier('book-1', oldPersona.id)).not.toBeNull();
  });

  it('手动重立：两个人各重立一份，这一档换成新的；原来那份别的档还钉着就不丢', async () => {
    const s = setup();
    const first = s.open(s.fresh(P1));
    await first.say('在吗');
    const before = first.c.getState().session.dossiers;
    const other = s.open(s.fresh(P1));
    await other.say('又见面了'); // 另一档钉着同两份
    expect(first.c.rebuildDossier()).toBe(true);
    expect(first.c.getState().preparing).toBe(true);
    expect(first.c.send('这时候说话不算')).toBe(false);
    await first.idle();
    const after = first.c.getState().session.dossiers;
    expect(s.dossierCalls()).toHaveLength(4);
    expect(after?.target).not.toBe(before?.target);
    expect(after?.persona).not.toBe(before?.persona);
    expect((await s.store.loadDossier('book-1', after?.target ?? ''))?.at).toEqual(P1);
    expect(first.c.getState().notice).toContain('重立好了');
    expect(first.c.getState().preparing).toBe(false);
    // 落盘了
    expect((await s.store.loadSession('book-1', first.c.getState().session.id))?.dossiers).toEqual(after);
    // 另一档不受影响
    await other.say('你还是你么');
    expect(other.c.getState().session.dossiers).toEqual(before);
    expect(await s.store.loadDossier('book-1', before?.target ?? '')).not.toBeNull();
    // 之后的一轮用新的
    await first.say('再说一遍');
    expect(requestText(s.writes()[s.writes().length - 1])).toContain('立传第3次');
    expectNone(s.requests, AFTER_P1);
  });

  it('重立没成：说明原因，这一档还用原来那两份', async () => {
    let fail = false;
    const s = setup((req) => {
      if (kindOf(req) === 'dossier') return fail ? '写坏了，一节都没有' : dossierReply(req.body.messages[0].content.includes('人物「阿岚」') ? '阿岚' : '石九');
      return '阿岚抬起眼：“坐。”';
    });
    const { c, say, idle } = s.open(s.fresh(P1));
    await say('在吗');
    const before = c.getState().session.dossiers;
    fail = true;
    expect(c.rebuildDossier()).toBe(true);
    await idle();
    expect(c.getState().session.dossiers).toEqual(before);
    expect(c.getState().notice).toContain('小传没重立成');
    fail = false;
    await say('接着说');
    expect(c.getState().session.turns[c.getState().session.turns.length - 1].status).toBe('done');
  });

  it('还没说过话的新档点了重立：立好了也不落盘（发出第一轮时才存）', async () => {
    const s = setup();
    const { c, idle } = s.open(s.fresh(P1));
    expect(c.rebuildDossier()).toBe(true);
    await idle();
    expect(c.getState().session.dossiers?.target).toBeTruthy();
    expect(await s.store.listSessions('book-1')).toEqual([]);
  });
});

describe('让 TA 知道后来的事（把时间点往后挪）', () => {
  it('默认不换；点了才换：时间点挪到新位置，小传按新位置备，之后的请求才有后来的事', async () => {
    const s = setup();
    const { c, say, idle } = s.open(s.fresh(P1));
    await say('在吗');
    const before = c.getState().session.dossiers;
    expect(c.advanceTo(P3)).toBe(true);
    await idle();
    const { session, notice } = c.getState();
    expect(session.at).toEqual(P3);
    expect(notice).toContain('知道后来的事');
    expect(session.dossiers?.target).toBeTruthy();
    expect(session.dossiers?.target).not.toBe(before?.target);
    expect((await s.store.loadDossier('book-1', session.dossiers?.target ?? ''))?.at).toEqual(P3);
    expect((await s.store.loadSession('book-1', session.id))?.at).toEqual(P3);
    await say('后来呢');
    const last = requestText(s.writes()[s.writes().length - 1]);
    expect(last).toContain('阿岚没有喝');
    expect(last).toContain('在吗'); // 之前聊的还在
    expectNone(s.requests, ['公主', '跪下']);
    // 第一章那两份没有被清掉：另开一档选回第一章还能直接用
    expect(await s.store.loadDossier('book-1', before?.target ?? '')).not.toBeNull();
  });

  it('只能往后挪；正在写的时候不能挪', async () => {
    const s = setup();
    const { c, say } = s.open(s.fresh(P3));
    await say('在吗');
    expect(c.advanceTo(P1)).toBe(false);
    expect(c.advanceTo(P3)).toBe(false);
    expect(c.getState().session.at).toEqual(P3);
    expect(c.send('说着话')).toBe(true);
    expect(c.advanceTo(P4)).toBe(false);
    expect(c.rebuildDossier()).toBe(false);
    c.stop();
  });

  it('挪到一半被停下：退回原来的时间点和小传', async () => {
    let hang = false;
    const s = setup();
    const pending: (() => void)[] = [];
    const slow = fakeFetch(async (req) => {
      if (kindOf(req) === 'dossier' && hang) await new Promise<void>((r) => pending.push(r));
      if (kindOf(req) === 'dossier') return dossierReply(req.body.messages[0].content.includes('人物「阿岚」') ? '阿岚' : '石九');
      return '阿岚抬起眼：“坐。”';
    });
    s.deps.fetchPlain = slow.fetch;
    s.deps.fetchStream = slow.fetch;
    const { c, say, idle } = s.open(s.fresh(P1));
    await say('在吗');
    const before = c.getState().session;
    hang = true;
    expect(c.advanceTo(P3)).toBe(true);
    await new Promise((r) => setTimeout(r, 30));
    expect(c.getState().session.at).toEqual(P3);
    c.stop();
    pending.forEach((r) => r());
    await idle();
    expect(c.getState().session.at).toEqual(P1);
    expect(c.getState().session.dossiers).toEqual(before.dossiers);
    expect(c.getState().notice).toBeNull();
    expect((await s.store.loadSession('book-1', before.id))?.at).toEqual(P1);
  });

  it('选了不换：记下那时读到的位置（只进不退、不动时间点和小传）；之后真挪了就清掉', async () => {
    const s = setup();
    const { c, say, idle } = s.open(s.fresh(P1));
    c.declineAdvance(P3); // 还没说过话：记在手里，不落盘
    expect(c.getState().session.keptAt).toEqual(P3);
    expect(await s.store.listSessions('book-1')).toEqual([]);
    await say('在吗');
    const pins = c.getState().session.dossiers;
    c.declineAdvance({ chapterIdx: 1, blockIdx: 0 }); // 比记着的早：不改
    c.declineAdvance(P1); // 不比时间点靠后：不记
    expect(c.getState().session.keptAt).toEqual(P3);
    expect(c.getState().session.at).toEqual(P1);
    expect(c.getState().session.dossiers).toEqual(pins);
    const back = await s.store.loadSession('book-1', c.getState().session.id);
    expect(back?.keptAt).toEqual(P3);
    expect(c.advanceTo(P4)).toBe(true);
    await idle();
    expect(c.getState().session.keptAt).toBeUndefined();
    expect((await s.store.loadSession('book-1', c.getState().session.id))?.keptAt).toBeUndefined();
  });

  it('新位置那里已经有现成的小传：直接用，不立', async () => {
    const s = setup();
    const first = s.open(s.fresh(P3));
    await first.say('在山道上');
    const there = first.c.getState().session.dossiers;
    await s.open(s.fresh(P4)).say('你到底是谁');
    const calls = s.dossierCalls().length;
    const early = s.open(s.fresh(P1));
    await early.say('在吗');
    expect(s.dossierCalls()).toHaveLength(calls + 2);
    // 第一章的档挪到第三章：第三章有现成的，中间也没有新戏 → 不立
    expect(early.c.advanceTo(P3)).toBe(true);
    await early.idle();
    expect(s.dossierCalls()).toHaveLength(calls + 2);
    expect(early.c.getState().session.dossiers).toEqual(there);
  });
});

describe('老版本留下的存档', () => {
  it('没有时间点：取最后一轮的位置钉住；在更后面聊过的前文不进请求，挪过去之后才带上', async () => {
    const s = setup();
    // 在第三章聊过，又翻回第一章接着聊（老版本会这样）
    const { at: _at, ...legacy } = {
      ...s.fresh(P1),
      turns: [
        turn('u1', 'user', '山道上那杯酒是什么意思', P3), turn('a1', 'assistant', '阿岚冷笑：那是毒酒。', P3),
        turn('u2', 'user', '营里见', P1), turn('a2', 'assistant', '阿岚点了点头。', P1),
      ],
    };
    const session = sanitizeSession(legacy) as RoleplaySession;
    expect(session.at).toEqual(P1);
    expect(session.dossiers).toBeUndefined();
    const { c, say, idle } = s.open(session);
    await say('接着说');
    expect(c.getState().session.dossiers?.target).toBeTruthy();
    const req = requestText(s.writes()[0]);
    expect(req).toContain('营里见');
    expect(req).not.toContain('山道上那杯酒');
    expectNone(s.requests, AFTER_P1);
    // 屏幕上那两轮还在，只是没进请求
    expect(c.getState().session.turns).toHaveLength(6);

    expect(c.advanceTo(P3)).toBe(true);
    await idle();
    await say('现在呢');
    expect(requestText(s.writes()[s.writes().length - 1])).toContain('山道上那杯酒');
  });

  it('钉着的那份小传没了（文件丢了）：按时间点重新取 / 立一份，并把新的钉上', async () => {
    const s = setup();
    const session: RoleplaySession = { ...s.fresh(P1), dossiers: { target: 'd-gone', persona: 'd-gone-2' } };
    const { c, say } = s.open(session);
    await say('在吗');
    expect(s.dossierCalls()).toHaveLength(2);
    const pins = c.getState().session.dossiers;
    expect(pins?.target).not.toBe('d-gone');
    expect(await s.store.loadDossier('book-1', pins?.target ?? '')).not.toBeNull();
  });

  it('钉着的那份对不上（是别人的，或者立在时间点之后）：不用它——防剧透的门不为它开', async () => {
    const s = setup();
    const late = plant('阿岚', '石九', P4);
    const wrong = plant('老马', '', P1);
    await s.store.putDossier('book-1', late);
    await s.store.putDossier('book-1', wrong);
    const a = s.open({ ...s.fresh(P1, { persona: { kind: 'custom', name: '过路人' } }), dossiers: { target: late.id } });
    await a.say('在吗');
    expect(a.c.getState().session.dossiers?.target).not.toBe(late.id);
    const res = await ensureDossier(s.deps, { book: s.b.book, chapters: s.b.chapters, pos: P1, who: { name: '阿岚' }, focus: null, pinnedId: wrong.id });
    expect(res.dossier.name).toBe('阿岚');
    expectNone(s.requests, AFTER_P1);
  });
});

describe('时间点越界', () => {
  it('章号超过了书的章数（书重新导入过）：夹回最后一章，不抛', async () => {
    const s = setup();
    const { c, say } = s.open(s.fresh({ chapterIdx: 99, blockIdx: 1 }));
    await say('在吗');
    const turns = c.getState().session.turns;
    expect(turns[turns.length - 1].status).toBe('done');
    expect(turns[0].pos).toEqual({ chapterIdx: 3, blockIdx: 1 });
  });

  it('存档的时间点比读到过的最远处还靠后（文件坏了）：按最远处取材，没读过的不进请求', async () => {
    const s = setup();
    const { c, say } = s.open(s.fresh(P4), { getLimit: () => P1 });
    await say('在吗');
    expect(c.getState().session.turns[0].pos).toEqual(P1);
    expectNone(s.requests, AFTER_P1);
  });

  it('只看到第一章的章名（第 0 章第 0 段）：书里还没写到 TA，说人话，不抛', async () => {
    const s = setup();
    const { c, say } = s.open(s.fresh({ chapterIdx: 0, blockIdx: 0 }));
    await say('在吗');
    const last = c.getState().session.turns[1];
    expect(last.status).toBe('error');
    expect(last.errorText).toContain('阿岚');
    expect(s.requests).toHaveLength(0);
  });
});

describe('读到过的最远的地方', () => {
  it('只在更靠后时才写盘；几次合成一次；离开时把没写的写掉', async () => {
    jest.useFakeTimers();
    try {
      const notes: ReadPos[] = [];
      const t = createFurthestTracker({ noteFurthest: async (_b, pos) => void notes.push(pos) }, 'b1', 1000);
      t.note({ chapterIdx: 3, blockIdx: 0 });
      t.note({ chapterIdx: 3, blockIdx: 5 });
      t.note({ chapterIdx: 1, blockIdx: 9 }); // 往回翻：不记
      expect(notes).toEqual([]);
      jest.advanceTimersByTime(1000);
      expect(notes).toEqual([{ chapterIdx: 3, blockIdx: 5 }]);
      t.note({ chapterIdx: 3, blockIdx: 5 });
      jest.advanceTimersByTime(5000);
      expect(notes).toHaveLength(1);
      t.note({ chapterIdx: 4, blockIdx: 0 });
      t.flush();
      expect(notes).toEqual([{ chapterIdx: 3, blockIdx: 5 }, { chapterIdx: 4, blockIdx: 0 }]);
      t.flush();
      expect(notes).toHaveLength(2);
    } finally {
      jest.useRealTimers();
    }
  });

  it('写盘出错不抛', () => {
    const t = createFurthestTracker({ noteFurthest: () => Promise.reject(new Error('disk')) }, 'b1', 0);
    t.note({ chapterIdx: 1, blockIdx: 0 });
    expect(() => t.flush()).not.toThrow();
  });

  it('maxPos：取最靠后的，跳过空的', () => {
    expect(maxPos(null, P1, undefined, P3, P1)).toEqual(P3);
    expect(maxPos(null, undefined)).toBeNull();
  });
});

// ── 复审后补的（2026-12-29 复审清单 B1 / S2 / S3 / S4） ──────────────────────

/** 小传请求能开关成失败的假模型；时钟自己拨（过不过「重立失败后隔一阵再试」的节流）。 */
function flaky() {
  const state = { fail: false, built: 0, clock: 1000 };
  const s = setup((req) => {
    if (kindOf(req) === 'dossier') {
      if (state.fail) return { status: 500 };
      state.built += 1;
      return dossierReply(req.body.messages[0].content.includes('人物「阿岚」') ? '阿岚' : '石九', `立传第${state.built}次。`);
    }
    return '阿岚抬起眼：“坐。”';
  });
  s.deps.now = () => state.clock;
  return { ...s, state, later: () => (state.clock += 11 * 60_000) };
}

describe('立新小传没成、先拿旧的顶着（B1）', () => {
  it('ensureDossier：顶着用的带 fallback 标记；没扫到新段落、旧的本来就不过期的不带', async () => {
    const s = flaky();
    await s.store.putDossier('book-1', plant('阿岚', '石九', P1));
    const params = { book: s.b.book, chapters: s.b.chapters, who: { name: '阿岚' }, focus: { name: '石九' } };
    s.state.fail = true;
    const stale = await ensureDossier(s.deps, { ...params, pos: P3 });
    expect(stale.fallback).toBe(true);
    expect(stale.built).toBe(false);
    expect(stale.dossier.at).toEqual(P1);
    expect(stale.fresh.length).toBeGreaterThan(0); // 后来读到的原文照样带上
    // 节流期内不再发请求，仍然是顶着用
    const calls = s.dossierCalls().length;
    expect((await ensureDossier(s.deps, { ...params, pos: P3 })).fallback).toBe(true);
    expect(s.dossierCalls()).toHaveLength(calls);
    // 就停在立传的位置：不过期，不算顶着用
    const sameSpot = await ensureDossier(s.deps, { ...params, pos: P1 });
    expect(sameSpot.fallback).toBeUndefined();
    expect(sameSpot.built).toBe(false);
  });

  it('新开一档时重立失败：这一轮照常写完，但旧的那份不钉；过一阵再聊会重立，立成了才钉', async () => {
    const s = flaky();
    const old = plant('阿岚', '石九', P1);
    const oldMe = plant('石九', '阿岚', P1);
    await s.store.putDossier('book-1', old);
    await s.store.putDossier('book-1', oldMe);
    s.state.fail = true;
    const { c, say } = s.open(s.fresh(P3));
    await say('在吗');
    const first = c.getState().session;
    expect(first.turns[first.turns.length - 1].status).toBe('done');
    expect(first.dossiers).toBeUndefined(); // 两份都是顶着用的：一份都不钉
    expect((await s.store.loadSession('book-1', first.id))?.dossiers).toBeUndefined();
    expect((await s.store.listSessions('book-1'))[0].dossierIds).toEqual([]);
    // 顶着的这一轮：旧小传 + 后来读到的原文
    const req = requestText(s.writes()[0]);
    expect(req).toContain('阿岚的性情');
    expect(req).toContain('阿岚没有喝');

    // 节流期内再聊：不白等、不白花钱，也还是不钉
    s.state.fail = false;
    const tried = s.dossierCalls().length;
    await say('后来呢');
    expect(s.dossierCalls()).toHaveLength(tried);
    expect(c.getState().session.dossiers).toBeUndefined();

    // 过了节流时间：重立，这回成了，钉上按第三章立的那两份
    s.later();
    await say('再后来');
    const pins = c.getState().session.dossiers;
    expect(pins?.target).toBeTruthy();
    expect(pins?.target).not.toBe(old.id);
    expect(pins?.persona).not.toBe(oldMe.id);
    expect((await s.store.loadDossier('book-1', pins?.target ?? ''))?.at).toEqual(P3);
    expect((await s.store.loadSession('book-1', first.id))?.dossiers).toEqual(pins);
    expect(requestText(s.writes()[s.writes().length - 1])).toContain('立传第');
    // 钉上之后不再立
    const settled = s.dossierCalls().length;
    await say('嗯');
    expect(s.dossierCalls()).toHaveLength(settled);
    expectNone(s.requests, ['公主', '跪下']);
  });

  it('让 TA 知道后来的事时重立失败：不说「好了」，说实话；时间点挪过去、旧小传不钉，之后重立成了才钉', async () => {
    const s = flaky();
    const { c, say, idle } = s.open(s.fresh(P1));
    await say('在吗');
    const before = c.getState().session.dossiers;
    expect(before?.target).toBeTruthy();

    s.state.fail = true;
    expect(c.advanceTo(P3)).toBe(true);
    await idle();
    const moved = c.getState();
    expect(moved.notice).toContain('新小传这次没立成');
    expect(moved.notice).not.toContain('好了');
    expect(moved.session.at).toEqual(P3);
    expect(moved.session.dossiers).toBeUndefined(); // 第一章那两份没有被当成第三章的钉上
    expect((await s.store.loadSession('book-1', moved.session.id))?.dossiers).toBeUndefined();

    // 接着聊：先按旧的加后来的原文顶着
    await say('后来呢');
    expect(requestText(s.writes()[s.writes().length - 1])).toContain('阿岚没有喝');
    expect(c.getState().session.dossiers).toBeUndefined();

    s.state.fail = false;
    s.later();
    await say('再后来');
    const pins = c.getState().session.dossiers;
    expect(pins?.target).toBeTruthy();
    expect(pins?.target).not.toBe(before?.target);
    expect((await s.store.loadDossier('book-1', pins?.target ?? ''))?.at).toEqual(P3);
    expectNone(s.requests, ['公主', '跪下']);
  });

  it('只有代入的人那份没立成：对方那份照钉，代入的人那份不钉旧的', async () => {
    const s = setup((req) => {
      if (kindOf(req) === 'dossier') return req.body.messages[0].content.includes('人物「阿岚」') ? dossierReply('阿岚') : { status: 500 };
      return '阿岚抬起眼：“坐。”';
    });
    const oldMe = plant('石九', '阿岚', P1);
    await s.store.putDossier('book-1', oldMe);
    const { c, say } = s.open(s.fresh(P3));
    await say('在吗');
    const pins = c.getState().session.dossiers;
    expect((await s.store.loadDossier('book-1', pins?.target ?? ''))?.at).toEqual(P3);
    expect(pins?.persona).toBeUndefined();
  });

  it('已经钉着的档不受影响：别处重立失败过，这一档照旧用钉着的那份', async () => {
    const s = flaky();
    const { c, say } = s.open(s.fresh(P1));
    await say('在吗');
    const pins = c.getState().session.dossiers;
    s.state.fail = true;
    await say('后来呢');
    expect(c.getState().session.dossiers).toEqual(pins);
    expect(c.getState().session.turns[c.getState().session.turns.length - 1].status).toBe('done');
  });
});

describe('「读完这一章的时候」（S2）', () => {
  it('时间点是一章的最后一段：读书笔记按「这一章已读完」取；没有这个标记、被夹过、挪过之后都按「没读完」取', async () => {
    const seen: [string, ReadPos, boolean | undefined][] = [];
    const notes = (name: string, pos: ReadPos, whole?: boolean) => {
      seen.push([name, pos, whole]);
      return undefined;
    };
    const s = setup();
    const whole = s.open(s.fresh(P1, { atEnd: true }), { codexNotesFor: notes });
    expect(whole.c.getState().session.atEnd).toBe(true);
    await whole.say('在吗');
    expect(seen.length).toBeGreaterThan(0);
    expect(seen.every(([, pos, w]) => w === true && pos.chapterIdx === 0)).toBe(true);
    expect((await s.store.loadSession('book-1', whole.c.getState().session.id))?.atEnd).toBe(true);

    // 挪了时间点：不再是「读完那一章」
    seen.length = 0;
    expect(whole.c.advanceTo({ chapterIdx: 2, blockIdx: 1 })).toBe(true);
    await whole.idle();
    expect(whole.c.getState().session.atEnd).toBeUndefined();
    expect(seen.length).toBeGreaterThan(0);
    expect(seen.every(([, , w]) => w === false)).toBe(true);

    // 眼下新开的（没有标记）
    seen.length = 0;
    const s2 = setup();
    await s2.open(s2.fresh(P3), { codexNotesFor: notes }).say('在吗');
    expect(seen.every(([, , w]) => w === false)).toBe(true);

    // 标记还在，但时间点被「读到过的最远处」夹回去了：不算读完
    seen.length = 0;
    const s3 = setup();
    await s3.open(s3.fresh(P3, { atEnd: true }), { codexNotesFor: notes, getLimit: () => ({ chapterIdx: 2, blockIdx: 1 }) }).say('在吗');
    expect(seen.length).toBeGreaterThan(0);
    expect(seen.every(([, , w]) => w === false)).toBe(true);
  });

  it('挪到一半被停下：退回原来的时间点，「读完这一章」「不主动问」的标记也回来', async () => {
    let hang = false;
    const s = setup();
    const pending: (() => void)[] = [];
    const slow = fakeFetch(async (req) => {
      if (kindOf(req) === 'dossier' && hang) await new Promise<void>((r) => pending.push(r));
      if (kindOf(req) === 'dossier') return dossierReply(req.body.messages[0].content.includes('人物「阿岚」') ? '阿岚' : '石九');
      return '阿岚抬起眼：“坐。”';
    });
    s.deps.fetchPlain = slow.fetch;
    s.deps.fetchStream = slow.fetch;
    const { c, say, idle } = s.open(s.fresh(P1, { atEnd: true, quiet: true }));
    await say('在吗');
    const before = c.getState().session;
    hang = true;
    expect(c.advanceTo(P3)).toBe(true);
    await new Promise((r) => setTimeout(r, 30));
    expect(c.getState().session.at).toEqual(P3);
    expect(c.getState().session.atEnd).toBeUndefined();
    expect(c.getState().session.quiet).toBeUndefined();
    c.stop();
    pending.forEach((r) => r());
    await idle();
    const after = c.getState().session;
    expect(after.at).toEqual(P1);
    expect(after.atEnd).toBe(true);
    expect(after.quiet).toBe(true);
    expect(after.dossiers).toEqual(before.dossiers);
  });
});

describe('那一问问几次（S3）', () => {
  it('第一次选了不换只记位置；第二次再选不换，这一档记成不再问；真挪了就都清掉', async () => {
    const s = setup();
    const { c, say, idle } = s.open(s.fresh(P1));
    await say('在吗');
    c.declineAdvance({ chapterIdx: 1, blockIdx: 1 });
    expect(c.getState().session.keptAt).toEqual({ chapterIdx: 1, blockIdx: 1 });
    expect(c.getState().session.quiet).toBeUndefined();
    c.declineAdvance({ chapterIdx: 1, blockIdx: 0 }); // 不比上次靠后：不算又一次
    expect(c.getState().session.quiet).toBeUndefined();
    c.declineAdvance(P3);
    expect(c.getState().session.keptAt).toEqual(P3);
    expect(c.getState().session.quiet).toBe(true);
    await new Promise((r) => setTimeout(r, 30)); // 落盘是排队写的
    expect((await s.store.loadSession('book-1', c.getState().session.id))?.quiet).toBe(true);

    expect(c.advanceTo(P3)).toBe(true);
    await idle();
    expect(c.getState().session.quiet).toBeUndefined();
    expect(c.getState().session.keptAt).toBeUndefined();
    expect((await s.store.loadSession('book-1', c.getState().session.id))?.quiet).toBeUndefined();
  });

  it('newSession / 读回来：标记只认 true', () => {
    const s = setup();
    const made = s.fresh(P1, { atEnd: true, quiet: true });
    expect(made.atEnd).toBe(true);
    expect(made.quiet).toBe(true);
    expect(s.fresh(P1).quiet).toBeUndefined();
    expect(s.fresh(P1, { atEnd: false, quiet: false })).not.toHaveProperty('quiet');
    const back = sanitizeSession(JSON.parse(JSON.stringify(made)));
    expect(back?.atEnd).toBe(true);
    expect(back?.quiet).toBe(true);
    const odd = sanitizeSession({ ...JSON.parse(JSON.stringify(made)), atEnd: 'yes', quiet: 1 });
    expect(odd?.atEnd).toBeUndefined();
    expect(odd?.quiet).toBeUndefined();
  });
});

describe('读到过的最远的地方：看一眼不算（S4）', () => {
  const tracker = (dwell = 25_000) => {
    const notes: ReadPos[] = [];
    const t = createFurthestTracker({ noteFurthest: async (_b, pos) => void notes.push(pos) }, 'b1', 1000, dwell);
    return { t, notes };
  };

  it('跳过去看一眼就跳走：不记；跳过去待够了才记，记的是那时读到的地方', () => {
    jest.useFakeTimers();
    try {
      const { t, notes } = tracker();
      t.note({ chapterIdx: 3, blockIdx: 5 });
      // 从目录跳到第 80 章，翻了两屏，10 秒后跳回来
      t.land({ chapterIdx: 80, blockIdx: 0 });
      t.note({ chapterIdx: 80, blockIdx: 12 });
      jest.advanceTimersByTime(10_000);
      t.land({ chapterIdx: 3, blockIdx: 5 });
      jest.advanceTimersByTime(60_000);
      expect(notes).toEqual([{ chapterIdx: 3, blockIdx: 5 }]);
      // 回到读过的范围里接着往下读：照常直接记
      t.note({ chapterIdx: 3, blockIdx: 9 });
      jest.advanceTimersByTime(1000);
      expect(notes[notes.length - 1]).toEqual({ chapterIdx: 3, blockIdx: 9 });

      // 点「下一章」接着读：待够了才算
      t.land({ chapterIdx: 4, blockIdx: 0 });
      jest.advanceTimersByTime(20_000);
      t.note({ chapterIdx: 4, blockIdx: 7 });
      expect(notes).toHaveLength(2);
      jest.advanceTimersByTime(5000 + 1000);
      expect(notes[notes.length - 1]).toEqual({ chapterIdx: 4, blockIdx: 7 });
      // 待够之后顺着读的直接记
      t.note({ chapterIdx: 4, blockIdx: 30 });
      t.flush();
      expect(notes[notes.length - 1]).toEqual({ chapterIdx: 4, blockIdx: 30 });
    } finally {
      jest.useRealTimers();
    }
  });

  it('跳过去没待够就退出阅读页：不记；刚打开书也要待够才记', () => {
    jest.useFakeTimers();
    try {
      const { t, notes } = tracker();
      t.land({ chapterIdx: 80, blockIdx: 0 });
      t.note({ chapterIdx: 80, blockIdx: 3 });
      jest.advanceTimersByTime(24_000);
      t.flush();
      jest.advanceTimersByTime(60_000);
      expect(notes).toEqual([]);
      // 下次打开书（进度停在偷看的那一章）：还是要待够
      const again = tracker();
      again.t.land({ chapterIdx: 80, blockIdx: 3 });
      jest.advanceTimersByTime(24_000);
      expect(again.notes).toEqual([]);
      jest.advanceTimersByTime(1000 + 1000);
      expect(again.notes).toEqual([{ chapterIdx: 80, blockIdx: 3 }]);
    } finally {
      jest.useRealTimers();
    }
  });

  it('连着跳：每跳一次重新计时，只认最后落脚、待够了的地方', () => {
    jest.useFakeTimers();
    try {
      const { t, notes } = tracker();
      t.land({ chapterIdx: 50, blockIdx: 0 });
      jest.advanceTimersByTime(20_000);
      t.land({ chapterIdx: 60, blockIdx: 0 });
      jest.advanceTimersByTime(20_000);
      t.land({ chapterIdx: 10, blockIdx: 0 });
      jest.advanceTimersByTime(30_000);
      expect(notes).toEqual([{ chapterIdx: 10, blockIdx: 0 }]);
    } finally {
      jest.useRealTimers();
    }
  });
});
