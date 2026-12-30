/**
 * 入戏 · 按阅读进度的状态管理（界面）：存档行写明停在哪一章、读远了再点开旧存档的那一问、
 * 小传页的「重立小传」、新开一档挑时间点。
 */
import { configure, fireEvent, waitFor, within } from '@testing-library/react-native';
import { Alert } from 'react-native';

import type { Codex } from '../../../lib/ai/codex';
import { newSession } from '../../../lib/roleplay/controller';
import type { ReadPos } from '../../../lib/roleplay/position';
import { createMemoryRoleplayStore, type RoleplayStore } from '../../../lib/roleplay/store';
import { kindOf, requestText, type FakeRequest } from '../../../lib/roleplay/testing/fixtures';
import type { RoleplaySession } from '../../../lib/roleplay/types';
import { ASK_AGAIN_CHAPTERS, askedRecently } from '../SessionScreen';
import { CODEX, POS, UNREAD, setupRoleplay } from '../testing/harness';

configure({ asyncUtilTimeout: 8000 });
jest.setTimeout(90_000);

type U = ReturnType<typeof setupRoleplay>;

/** 读完第一章。 */
const P1: ReadPos = { chapterIdx: 0, blockIdx: 4 };
/** 第二章里读过的字：停在第一章的戏里不该出现。 */
const CH2_READ = ['石九坐在火边', '挨着他坐了', '火光照着两个人'];

function saved(at: ReadPos, over: Partial<RoleplaySession> = {}): RoleplaySession {
  const s = newSession({ bookId: 'book-1', mode: 'chat', target: { name: '阿岚' }, persona: { kind: 'book', name: '石九' }, quality: 'fast', at, now: 5 });
  s.turns = [
    { id: 'u1', role: 'user', kind: 'say', text: '在吗', status: 'done', createdAt: 5, pos: at },
    { id: 'a1', role: 'assistant', kind: 'reply', text: '阿岚点了点头。', status: 'done', createdAt: 5, pos: at },
  ];
  return { ...s, ...over };
}

async function withSaved(session: RoleplaySession): Promise<RoleplayStore> {
  const store = createMemoryRoleplayStore();
  await store.saveSession(session);
  return store;
}

async function say(u: U, text: string) {
  fireEvent.changeText(await u.findByTestId('rp-chat-input'), text);
  fireEvent.press(u.getByTestId('rp-send'));
  await waitFor(() => expect(u.getByTestId('rp-chat-list')).toHaveTextContent(text, { exact: false }));
  // 等消失用 not.toBeOnTheScreen()，别写 toBeNull()：东西还在时 jest 会把整棵树打印一遍（几秒、同步），堵住定时器。见 docs/reports/2026-12-30-roleplay-layers-flake.md
  await waitFor(() => expect(u.queryByTestId('rp-stop')).not.toBeOnTheScreen());
}

const writes = (u: U) => u.requests.filter((r) => kindOf(r) === 'write');
const dossierCalls = (u: U) => u.requests.filter((r) => kindOf(r) === 'dossier');

function expectNone(requests: FakeRequest[], words: string[]) {
  expect(requests.length).toBeGreaterThan(0);
  for (const r of requests) for (const w of words) expect(requestText(r)).not.toContain(w);
}

/** 按下确认框里的第二个按钮（「换」「重立」）。 */
function confirm(alert: jest.SpyInstance) {
  const buttons = alert.mock.calls[alert.mock.calls.length - 1][2] as { text: string; onPress?: () => void }[];
  buttons[buttons.length - 1].onPress?.();
}

describe('首页的存档行', () => {
  it('写明这场戏停在哪一章', async () => {
    const s = saved(P1);
    const u = setupRoleplay({ store: await withSaved(s) });
    expect(await u.findByTestId(`rp-save-at-${s.id}`)).toHaveTextContent('停在 第一章 初见');
    expect(u.requests).toHaveLength(0);
  });
});

describe('读远了再点开旧存档', () => {
  it('默认不换：导航栏写着停在哪，顶上问一句；接着聊还是当时的 TA，后来读的一个字不进请求', async () => {
    const s = saved(P1);
    const u = setupRoleplay({ store: await withSaved(s) }); // 眼下读到第二章
    fireEvent.press(await u.findByTestId(`rp-save-${s.id}`));
    expect(await u.findByTestId('rp-session-scope')).toHaveTextContent('你是石九 · 停在 第一章 初见');
    const ask = await u.findByTestId('rp-advance-ask');
    expect(ask).toHaveTextContent('这场戏停在 第一章 初见', { exact: false });
    expect(ask).toHaveTextContent('你已经读到「第二章 夜谈」', { exact: false });
    expect(u.requests).toHaveLength(0); // 只是问，不发请求

    await say(u, '我们接着说');
    expectNone(u.requests, [...CH2_READ, ...UNREAD]);
    expect(requestText(writes(u)[0])).toContain('石九没有答话'); // 「读到这里」是第一章
    expect((await u.store.loadSession('book-1', s.id))?.at).toEqual(P1);
  });

  it('点了「让 TA 知道后来的事」并确认：时间点挪到眼下，之后才带上后来读的；还没读的照样不带', async () => {
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
    const s = saved(P1);
    const u = setupRoleplay({ store: await withSaved(s) });
    fireEvent.press(await u.findByTestId(`rp-save-${s.id}`));
    fireEvent.press(within(await u.findByTestId('rp-advance-ask')).getByText('让 TA 知道后来的事'));
    // 先问一句，取消就什么都不变
    expect(alert).toHaveBeenCalledTimes(1);
    expect(alert.mock.calls[0][0]).toContain('让阿岚知道后来的事');
    expect(String(alert.mock.calls[0][1])).toContain('第二章 夜谈');
    expect(u.requests).toHaveLength(0);

    confirm(alert);
    await waitFor(() => expect(u.getByTestId('rp-session-scope')).toHaveTextContent('你是石九 · 停在 第二章 夜谈'));
    await waitFor(() => expect(u.queryByTestId('rp-preparing')).not.toBeOnTheScreen());
    expect(u.queryByTestId('rp-advance-ask')).toBeNull();
    expect(await u.findByTestId('rp-notice')).toHaveTextContent('知道后来的事', { exact: false });
    expect((await u.store.loadSession('book-1', s.id))?.at).toEqual(POS);

    await say(u, '后来呢');
    expect(requestText(writes(u)[0])).toContain('火光照着两个人');
    expectNone(u.requests, UNREAD);
    alert.mockRestore();
  });

  it('把那一问关掉：这次不再问，「更多」里还能点', async () => {
    const s = saved(P1);
    const u = setupRoleplay({ store: await withSaved(s) });
    fireEvent.press(await u.findByTestId(`rp-save-${s.id}`));
    fireEvent.press(within(await u.findByTestId('rp-advance-ask')).getByLabelText('关掉提示'));
    await waitFor(() => expect(u.queryByTestId('rp-advance-ask')).not.toBeOnTheScreen());
    fireEvent.press(u.getByTestId('rp-more'));
    expect(await u.findByTestId('rp-more-advance')).toHaveTextContent('挪到你读到的「第二章 夜谈」', { exact: false });
    // 选了不换记在存档上：回首页再点开不再问（又多读了几章才问第二次）
    await waitFor(async () => expect((await u.store.loadSession('book-1', s.id))?.keptAt).toEqual(POS));
    expect((await u.store.loadSession('book-1', s.id))?.quiet).toBeUndefined(); // 第一次不换：以后还会问一次
  });

  it('问过、选了不换：再点开不问，只多读了一章也不问（不是每读一章问一次）；多读够几章才问第二次', async () => {
    const s = saved(P1, { keptAt: POS });
    const u = setupRoleplay({ store: await withSaved(s) });
    fireEvent.press(await u.findByTestId(`rp-save-${s.id}`));
    await u.findByTestId('rp-session-chat');
    expect(u.queryByTestId('rp-advance-ask')).toBeNull();
    fireEvent.press(u.getByTestId('nav-back'));
    // 读到了第三章：才多读一章，不问
    u.update({ getPos: () => ({ chapterIdx: 2, blockIdx: 1 }), currentChapterLabel: '第三章 未读' });
    fireEvent.press(await u.findByTestId(`rp-save-${s.id}`));
    await u.findByTestId('rp-session-chat');
    expect(u.queryByTestId('rp-advance-ask')).toBeNull();
    fireEvent.press(u.getByTestId('rp-more'));
    expect(await u.findByTestId('rp-more-advance')).toBeTruthy(); // 想换随时能换
    // 门槛本身
    const kept = { chapterIdx: 50, blockIdx: 0 };
    expect(askedRecently(kept, { chapterIdx: 51, blockIdx: 9 })).toBe(true);
    expect(askedRecently(kept, { chapterIdx: 50 + ASK_AGAIN_CHAPTERS - 1, blockIdx: 0 })).toBe(true);
    expect(askedRecently(kept, { chapterIdx: 50 + ASK_AGAIN_CHAPTERS, blockIdx: 0 })).toBe(false);
    expect(askedRecently(undefined, { chapterIdx: 51, blockIdx: 0 })).toBe(false);
  });

  it('记成「不再问」的档（两次都选了不换，见 progress.test）：读远了点开也不问，「更多」里还在', async () => {
    const s = saved(P1, { quiet: true });
    const u = setupRoleplay({ store: await withSaved(s) });
    fireEvent.press(await u.findByTestId(`rp-save-${s.id}`));
    await u.findByTestId('rp-session-chat');
    expect(u.queryByTestId('rp-advance-ask')).toBeNull();
    fireEvent.press(u.getByTestId('rp-more'));
    expect(await u.findByTestId('rp-more-advance')).toBeTruthy();
  });

  it('故意挑了早的时间点新开的档：退出再点开也不问（不是每读一章问一次），读得再远也不问；「更多」里能换', async () => {
    const u = setupRoleplay();
    fireEvent.press(await u.findByTestId('rp-entry-chat'));
    fireEvent.press(await u.findByTestId('rp-when'));
    fireEvent.press(await u.findByTestId('rp-when-chapter-0'));
    fireEvent.press(await u.findByTestId('rp-target-chip-阿岚'));
    fireEvent.press(u.getByTestId('rp-start'));
    await u.findByTestId('rp-session-chat');
    await say(u, '在吗');
    const meta = (await u.store.listSessions('book-1'))[0];
    expect((await u.store.loadSession('book-1', meta.id))?.quiet).toBe(true);
    // 回首页，第二次点开（不再是刚新开的）：不问
    fireEvent.press(u.getByTestId('nav-back'));
    fireEvent.press(await u.findByTestId(`rp-save-${meta.id}`));
    await u.findByTestId('rp-session-chat');
    expect(u.queryByTestId('rp-advance-ask')).toBeNull();
    // 又读了一章再点开：还是不问
    fireEvent.press(u.getByTestId('nav-back'));
    u.update({ getPos: () => ({ chapterIdx: 2, blockIdx: 1 }), currentChapterLabel: '第三章 未读' });
    fireEvent.press(await u.findByTestId(`rp-save-${meta.id}`));
    await u.findByTestId('rp-session-chat');
    expect(u.queryByTestId('rp-advance-ask')).toBeNull();
    fireEvent.press(u.getByTestId('rp-more'));
    expect(await u.findByTestId('rp-more-advance')).toBeTruthy();
  });

  it('在眼下新开的档不算故意挑早：以后读远了照常问', async () => {
    const u = setupRoleplay();
    fireEvent.press(await u.findByTestId('rp-entry-chat'));
    fireEvent.press(await u.findByTestId('rp-target-chip-阿岚'));
    fireEvent.press(u.getByTestId('rp-start'));
    await u.findByTestId('rp-session-chat');
    await say(u, '在吗');
    const meta = (await u.store.listSessions('book-1'))[0];
    expect((await u.store.loadSession('book-1', meta.id))?.quiet).toBeUndefined();
    fireEvent.press(u.getByTestId('nav-back'));
    u.update({ getPos: () => ({ chapterIdx: 2, blockIdx: 1 }), currentChapterLabel: '第三章 未读' });
    fireEvent.press(await u.findByTestId(`rp-save-${meta.id}`));
    expect(await u.findByTestId('rp-advance-ask')).toHaveTextContent('你已经读到「第三章 未读」', { exact: false });
  });

  it('刚新开的档（时间点是自己挑的）：说了话也不问', async () => {
    const u = setupRoleplay();
    fireEvent.press(await u.findByTestId('rp-entry-chat'));
    fireEvent.press(await u.findByTestId('rp-when'));
    fireEvent.press(await u.findByTestId('rp-when-chapter-0'));
    fireEvent.press(await u.findByTestId('rp-target-chip-阿岚'));
    fireEvent.press(u.getByTestId('rp-start'));
    await u.findByTestId('rp-session-chat');
    await say(u, '在吗');
    expect(u.queryByTestId('rp-advance-ask')).toBeNull();
    fireEvent.press(u.getByTestId('rp-more'));
    expect(await u.findByTestId('rp-more-advance')).toBeTruthy(); // 想换随时能换
  });

  it('反过来：停在第二章的存档，书翻回第一章再点开——不问，照样按第二章取材，不穿帮', async () => {
    const s = saved(POS);
    const u = setupRoleplay({ store: await withSaved(s), props: { getPos: () => ({ chapterIdx: 0, blockIdx: 2 }), currentChapterLabel: '第一章 初见' } });
    // 首页顶上说的是读者眼下读到哪；存档行说的是这场戏停在哪
    expect(await u.findByTestId('rp-scope')).toHaveTextContent('读到 第一章 初见', { exact: false });
    expect(await u.findByTestId(`rp-save-at-${s.id}`)).toHaveTextContent('停在 第二章 夜谈');
    fireEvent.press(u.getByTestId(`rp-save-${s.id}`));
    expect(await u.findByTestId('rp-session-scope')).toHaveTextContent('你是石九 · 停在 第二章 夜谈');
    expect(u.queryByTestId('rp-advance-ask')).toBeNull();
    await say(u, '方才的话还作数么');
    const req = requestText(writes(u)[0]);
    expect(req).toContain('火光照着两个人');
    expect(req).toContain('阿岚点了点头'); // 第二章聊的前文带着
    expectNone(u.requests, UNREAD);
  });

  it('只在同一章里多读了几段：不主动问', async () => {
    const s = saved({ chapterIdx: 1, blockIdx: 1 });
    const u = setupRoleplay({ store: await withSaved(s) });
    fireEvent.press(await u.findByTestId(`rp-save-${s.id}`));
    await u.findByTestId('rp-session-chat');
    expect(u.queryByTestId('rp-advance-ask')).toBeNull();
    fireEvent.press(u.getByTestId('rp-more'));
    expect(await u.findByTestId('rp-more-advance')).toBeTruthy();
  });
});

describe('小传页', () => {
  it('重立小传：先问一句，确认后两个人各重立一份，这一档换成新的', async () => {
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
    const u = setupRoleplay();
    fireEvent.press(await u.findByTestId('rp-entry-chat'));
    fireEvent.press(await u.findByTestId('rp-target-chip-阿岚'));
    fireEvent.press(u.getByTestId('rp-start'));
    await u.findByTestId('rp-session-chat');
    await say(u, '在吗');
    expect(dossierCalls(u)).toHaveLength(2);
    const id = (await u.store.listSessions('book-1'))[0].id;
    const before = (await u.store.loadSession('book-1', id))?.dossiers;
    expect(before?.target).toBeTruthy();

    fireEvent.press(u.getByTestId('rp-more'));
    fireEvent.press(await u.findByTestId('rp-more-dossier'));
    expect(await u.findByTestId('rp-dossier-source')).toHaveTextContent('第二章 夜谈', { exact: false });
    fireEvent.press(await u.findByTestId('rp-dossier-rebuild'));
    expect(alert.mock.calls[0][0]).toBe('重立阿岚的小传？');
    expect(String(alert.mock.calls[0][1])).toContain('阿岚和石九各立一份');
    expect(dossierCalls(u)).toHaveLength(2); // 没确认之前不动

    confirm(alert);
    await waitFor(() => expect(dossierCalls(u)).toHaveLength(4));
    await waitFor(async () => {
      const after = (await u.store.loadSession('book-1', id))?.dossiers;
      expect(after?.target).toBeTruthy();
      expect(after?.target).not.toBe(before?.target);
      expect(after?.persona).not.toBe(before?.persona);
    });
    expectNone(u.requests, UNREAD);
    alert.mockRestore();
  });
});

describe('新开一档：从哪里起', () => {
  it('默认眼下；能往前挑读过的任意一章，没读到的章不列；挑了就按那时取材，存档钉在那里', async () => {
    const u = setupRoleplay();
    fireEvent.press(await u.findByTestId('rp-entry-chat'));
    expect(await u.findByTestId('rp-when-title')).toHaveTextContent('眼下 · 第二章 夜谈');
    fireEvent.press(u.getByTestId('rp-when'));
    const picker = await u.findByTestId('rp-when-screen');
    expect(within(picker).getByTestId('rp-when-now')).toBeTruthy();
    expect(within(picker).queryByTestId('rp-when-chapter-1')).toBeNull(); // 最远的地方就是眼下，不重复列
    expect(within(picker).getByTestId('rp-when-chapter-0')).toHaveTextContent('读完这一章的时候', { exact: false });
    expect(within(picker).queryByTestId('rp-when-chapter-2')).toBeNull(); // 第三章还没读到
    expect(u.requests).toHaveLength(0);

    fireEvent.press(within(picker).getByTestId('rp-when-chapter-0'));
    await waitFor(() => expect(u.getByTestId('rp-when-title')).toHaveTextContent('第一章 初见'));
    expect(u.queryByTestId('rp-when-screen')).toBeNull();
    fireEvent.press(u.getByTestId('rp-target-chip-阿岚'));
    await waitFor(() => expect(u.getByTestId('rp-start-hint')).toHaveTextContent('立小传', { exact: false }));
    fireEvent.press(u.getByTestId('rp-start'));
    expect(await u.findByTestId('rp-session-scope')).toHaveTextContent('你是石九 · 停在 第一章 初见');
    expect(u.queryByTestId('rp-advance-ask')).toBeNull(); // 还没说过话，不问

    await say(u, '在吗');
    expect(dossierCalls(u)).toHaveLength(2);
    expect(requestText(dossierCalls(u)[0])).toContain('眉眼清秀');
    expectNone(u.requests, [...CH2_READ, ...UNREAD]);
    const meta = (await u.store.listSessions('book-1'))[0];
    expect(meta.at).toEqual(P1); // 读完第一章：落在这一章的最后一段
    expect(meta.dossierIds).toHaveLength(2);
  });

  it('立过小传的位置直接列出来挑：选了不用等、不再立', async () => {
    const u = setupRoleplay();
    // 先在第一章开一场，把小传立下
    fireEvent.press(await u.findByTestId('rp-entry-chat'));
    fireEvent.press(await u.findByTestId('rp-when'));
    fireEvent.press(await u.findByTestId('rp-when-chapter-0'));
    fireEvent.press(await u.findByTestId('rp-target-chip-阿岚'));
    fireEvent.press(u.getByTestId('rp-start'));
    await u.findByTestId('rp-session-chat');
    await say(u, '在吗');
    expect(dossierCalls(u)).toHaveLength(2);
    fireEvent.press(u.getByTestId('nav-back'));

    // 再开一场：眼下（第二章）没有小传要等；列表里有「第一章 · 已立档」
    fireEvent.press(await u.findByTestId('rp-entry-chat'));
    fireEvent.press(await u.findByTestId('rp-target-chip-阿岚'));
    fireEvent.press(u.getByTestId('rp-when'));
    const point = await u.findByTestId('rp-when-point-0-4');
    expect(point).toHaveTextContent('第一章 初见 · 已立档', { exact: false });
    expect(point).toHaveTextContent('不用等', { exact: false });
    fireEvent.press(point);
    await waitFor(() => expect(u.getByTestId('rp-when-title')).toHaveTextContent('第一章 初见'));
    await waitFor(() => expect(u.getByTestId('rp-start-hint')).toHaveTextContent('从「第一章 初见」起', { exact: false }));
    expect(u.getByTestId('rp-start-hint')).not.toHaveTextContent('立小传', { exact: false });
    fireEvent.press(u.getByTestId('rp-start'));
    await u.findByTestId('rp-session-chat');
    await say(u, '又见面了');
    expect(dossierCalls(u)).toHaveLength(2); // 没有再立
    expectNone(u.requests, [...CH2_READ, ...UNREAD]);
  });

  it('眼下翻回了前面：上限仍是读到过的最远处，往后的章能挑；默认还是眼下', async () => {
    const store = createMemoryRoleplayStore();
    await store.noteFurthest('book-1', POS);
    const u = setupRoleplay({ store, props: { getPos: () => ({ chapterIdx: 0, blockIdx: 2 }), currentChapterLabel: '第一章 初见' } });
    fireEvent.press(await u.findByTestId('rp-entry-chat'));
    expect(await u.findByTestId('rp-when-title')).toHaveTextContent('眼下 · 第一章 初见');
    fireEvent.press(u.getByTestId('rp-when'));
    const far = await u.findByTestId('rp-when-chapter-1');
    expect(far).toHaveTextContent('你读到过的最远的地方', { exact: false });
    expect(u.queryByTestId('rp-when-chapter-2')).toBeNull();
    fireEvent.press(far);
    await waitFor(() => expect(u.getByTestId('rp-when-title')).toHaveTextContent('第二章 夜谈'));
    fireEvent.press(u.getByTestId('rp-target-chip-阿岚'));
    fireEvent.press(u.getByTestId('rp-start'));
    await u.findByTestId('rp-session-chat');
    await say(u, '在吗');
    // 最远那一章只到读到的那一段，后面没读的不带
    expect((await u.store.listSessions('book-1'))[0].at).toEqual(POS);
    expect(requestText(writes(u)[0])).toContain('火光照着两个人');
    expectNone(u.requests, UNREAD);
  });

  it('挑了更早的时间点：人物名单、读书笔记都换成那时的图鉴；那时还没出场的人不能选', async () => {
    // 那时的图鉴：老马还没出场，阿岚还只是个新兵
    const early: Codex = {
      ...CODEX,
      characters: CODEX.characters.filter((c) => c.name !== '老马').map((c) => (c.name === '阿岚' ? { ...c, identity: [{ text: '刚入营的新兵', idx: 0 }] } : c)),
    };
    const codexAt = jest.fn((cutoff: number): Codex => (cutoff < 1 ? early : CODEX));
    const u = setupRoleplay({ props: { codexAt } });
    fireEvent.press(await u.findByTestId('rp-entry-chat'));
    fireEvent.press(await u.findByTestId('rp-target-chip-老马'));
    expect(u.getByTestId('rp-start').props.accessibilityState.disabled).toBe(false);
    fireEvent.press(u.getByTestId('rp-when'));
    fireEvent.press(await u.findByTestId('rp-when-chapter-0'));
    await waitFor(() => expect(u.getByTestId('rp-start-hint')).toHaveTextContent('那个时候书里还没写到老马', { exact: false }));
    expect(u.getByTestId('rp-start').props.accessibilityState.disabled).toBe(true);
    expect(u.queryByTestId('rp-target-chip-老马')).toBeNull();
    // 换成那时已经出场的人就能开始；立传时的读书笔记按那个时间点取（读完了第一章：给到第一章）
    fireEvent.press(u.getByTestId('rp-target-chip-阿岚'));
    fireEvent.press(u.getByTestId('rp-start'));
    await u.findByTestId('rp-session-chat');
    await say(u, '在吗');
    const notes = requestText(dossierCalls(u).find((r) => r.body.messages[0].content.includes('人物「阿岚」')) as FakeRequest);
    expect(notes).toContain('刚入营的新兵');
    expect(notes).not.toContain('营里的人');
    expect(codexAt.mock.calls.every(([cutoff]) => cutoff === 0)).toBe(true);
  });

  it('挑「读完第一章的时候」：第一章才出场的人能选，立传的读书笔记带上第一章记的事（这一章已经整章读过）', async () => {
    // 第一章之前（cutoff < 0）：阿岚还没出场。读完第一章（cutoff = 0）就有她了。
    const before: Codex = { ...CODEX, characters: CODEX.characters.filter((c) => c.name !== '阿岚') };
    const codexAt = jest.fn((cutoff: number): Codex => (cutoff < 0 ? before : CODEX));
    const u = setupRoleplay({ props: { codexAt } });
    fireEvent.press(await u.findByTestId('rp-entry-chat'));
    fireEvent.press(await u.findByTestId('rp-target-chip-阿岚'));
    fireEvent.press(u.getByTestId('rp-when'));
    fireEvent.press(await u.findByTestId('rp-when-chapter-0'));
    await waitFor(() => expect(u.getByTestId('rp-when-title')).toHaveTextContent('第一章 初见'));
    // 没被拦：名单里有她，能开始
    await waitFor(() => expect(u.getByTestId('rp-target-chip-阿岚')).toBeTruthy());
    expect(u.getByTestId('rp-start-hint')).not.toHaveTextContent('还没写到', { exact: false });
    expect(u.getByTestId('rp-start').props.accessibilityState.disabled).toBe(false);
    fireEvent.press(u.getByTestId('rp-start'));
    await u.findByTestId('rp-session-chat');
    await say(u, '在吗');
    const notes = requestText(dossierCalls(u).find((r) => r.body.messages[0].content.includes('人物「阿岚」')) as FakeRequest);
    expect(notes).toContain('营里的人');
    expect(codexAt.mock.calls.length).toBeGreaterThan(0);
    expect(codexAt.mock.calls.every(([cutoff]) => cutoff === 0)).toBe(true);
    const meta = (await u.store.listSessions('book-1'))[0];
    expect((await u.store.loadSession('book-1', meta.id))?.atEnd).toBe(true);
    expectNone(u.requests, [...CH2_READ, ...UNREAD]);
  });

  it('挑读到过的最远那一章（只读到一半）：不算整章读完，图鉴还是给到前一章', async () => {
    const store = createMemoryRoleplayStore();
    await store.noteFurthest('book-1', POS);
    const codexAt = jest.fn((_cutoff: number): Codex => CODEX);
    const u = setupRoleplay({ store, props: { codexAt, getPos: () => ({ chapterIdx: 0, blockIdx: 2 }), currentChapterLabel: '第一章 初见' } });
    fireEvent.press(await u.findByTestId('rp-entry-chat'));
    fireEvent.press(await u.findByTestId('rp-when'));
    fireEvent.press(await u.findByTestId('rp-when-chapter-1'));
    await waitFor(() => expect(u.getByTestId('rp-when-title')).toHaveTextContent('第二章 夜谈'));
    fireEvent.press(u.getByTestId('rp-target-chip-阿岚'));
    fireEvent.press(u.getByTestId('rp-start'));
    await u.findByTestId('rp-session-chat');
    await say(u, '在吗');
    expect(codexAt.mock.calls.length).toBeGreaterThan(0);
    expect(codexAt.mock.calls.every(([cutoff]) => cutoff === 0)).toBe(true);
    const meta = (await u.store.listSessions('book-1'))[0];
    expect((await u.store.loadSession('book-1', meta.id))?.atEnd).toBeUndefined();
  });

  it('连着挑两次：先挑「读完某一章」（要读一遍那一章，慢），马上又改回「眼下」——以后挑的为准，慢的那次不盖回来', async () => {
    const u = setupRoleplay();
    // 把读章节拖住
    const realRead = u.seeded.fs.readRange.bind(u.seeded.fs);
    let release: () => void = () => undefined;
    const gate = new Promise<void>((r) => (release = r));
    u.seeded.fs.readRange = (async (...args: Parameters<typeof realRead>) => {
      await gate;
      return realRead(...args);
    }) as typeof realRead;
    fireEvent.press(await u.findByTestId('rp-entry-chat'));
    fireEvent.press(await u.findByTestId('rp-when'));
    fireEvent.press(await u.findByTestId('rp-when-chapter-0'));
    fireEvent.press(await u.findByTestId('rp-when'));
    fireEvent.press(await u.findByTestId('rp-when-now'));
    await waitFor(() => expect(u.getByTestId('rp-when-title')).toHaveTextContent('眼下 · 第二章 夜谈'));
    release();
    await new Promise((r) => setTimeout(r, 80));
    expect(u.getByTestId('rp-when-title')).toHaveTextContent('眼下 · 第二章 夜谈');
    u.seeded.fs.readRange = realRead;
  });

  it('打开入戏不把眼下的位置记成「读到过的最远处」（可能只是跳过来看一眼）；已有的存档、小传的位置照补', async () => {
    const u = setupRoleplay();
    await u.findByTestId('rp-entry-chat');
    await new Promise((r) => setTimeout(r, 50));
    expect(await u.store.loadFurthest('book-1')).toBeNull();
    u.unmount();
    const s = saved(P1);
    const u2 = setupRoleplay({ store: await withSaved(s) });
    await u2.findByTestId(`rp-save-${s.id}`);
    await waitFor(async () => expect(await u2.store.loadFurthest('book-1')).toEqual(P1));
  });

  it('切回「眼下」：回到默认', async () => {
    const u = setupRoleplay();
    fireEvent.press(await u.findByTestId('rp-entry-chat'));
    fireEvent.press(await u.findByTestId('rp-when'));
    fireEvent.press(await u.findByTestId('rp-when-chapter-0'));
    await waitFor(() => expect(u.getByTestId('rp-when-title')).toHaveTextContent('第一章 初见'));
    fireEvent.press(u.getByTestId('rp-when'));
    fireEvent.press(await u.findByTestId('rp-when-now'));
    await waitFor(() => expect(u.getByTestId('rp-when-title')).toHaveTextContent('眼下 · 第二章 夜谈'));
    fireEvent.press(u.getByTestId('rp-target-chip-阿岚'));
    fireEvent.press(u.getByTestId('rp-start'));
    await u.findByTestId('rp-session-chat');
    await say(u, '在吗');
    expect((await u.store.listSessions('book-1'))[0].at).toEqual(POS);
  });
});
