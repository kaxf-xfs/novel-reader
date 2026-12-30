/** 入戏 · 弹层整体：两道门、首页的存档、新开对话到续聊、出错 / 停止、选角色的几种走法。 */
import { configure, fireEvent, waitFor, within } from '@testing-library/react-native';
import { Alert } from 'react-native';

import { EMPTY_CODEX } from '../../../lib/ai/codex';
import { newSession } from '../../../lib/roleplay/controller';
import { createMemoryRoleplayStore } from '../../../lib/roleplay/store';
import { dossierReply, kindOf, requestText } from '../../../lib/roleplay/testing/fixtures';
import { CHAT_GUIDE } from '../ChatView';
import { POS, UNREAD, defaultReply, gatedWrites, hangingWrites, setupRoleplay } from '../testing/harness';

// 默认 1 秒的异步等待在忙的机器上会误报。
configure({ asyncUtilTimeout: 8000 });
jest.setTimeout(90_000);

type U = ReturnType<typeof setupRoleplay>;

/** 首页 → 新开一档（对话）→ 选阿岚 → 开始。「我是」默认落在最要紧的石九上。 */
async function startChat(u: U) {
  fireEvent.press(await u.findByTestId('rp-entry-chat'));
  fireEvent.press(await u.findByTestId('rp-target-chip-阿岚'));
  fireEvent.press(u.getByTestId('rp-start'));
  await u.findByTestId('rp-session-chat');
}

async function say(u: U, text: string) {
  fireEvent.changeText(await u.findByTestId('rp-chat-input'), text);
  fireEvent.press(u.getByTestId('rp-send'));
}

const listText = (u: U) => u.getByTestId('rp-chat-list');

describe('两道门', () => {
  it('没配置 AI：只有引导，点了去设置；一个请求都不发', async () => {
    const u = setupRoleplay({ props: { configured: false, consented: false } });
    expect(await u.findByTestId('rp-need-config')).toBeTruthy();
    expect(u.queryByTestId('rp-home')).toBeNull();
    fireEvent.press(u.getByTestId('rp-open-settings'));
    expect(u.onOpenSettings).toHaveBeenCalled();
    expect(u.requests).toHaveLength(0);
  });

  it('没同意外发：先同意；从人物卡带着预选的人进来也一样，同意之前零请求', async () => {
    const u = setupRoleplay({ props: { consented: false, initialTarget: '阿岚' } });
    expect(await u.findByTestId('rp-consent-gate')).toHaveTextContent('还没读到的内容不会被发送', { exact: false });
    expect(u.queryByTestId('rp-new')).toBeNull();
    expect(u.queryByTestId('rp-home')).toBeNull();
    fireEvent.press(u.getByTestId('rp-consent'));
    expect(u.onConsent).toHaveBeenCalled();
    expect(u.requests).toHaveLength(0);

    // 同意之后：落在「新开一档」，对方已经选好；打开页面本身仍然不发请求
    u.update({ consented: true, initialTarget: '阿岚' });
    expect(await u.findByTestId('rp-new')).toBeTruthy();
    expect((await u.findByTestId('rp-target-chip-阿岚')).props.accessibilityState.selected).toBe(true);
    expect(u.requests).toHaveLength(0);
  });
});

describe('首页', () => {
  it('说清只用读过的内容、读到哪；没有存档时给一句人话；打开不发请求', async () => {
    const u = setupRoleplay();
    expect(await u.findByTestId('rp-scope')).toHaveTextContent('只用读过的内容 · 读到 第二章 夜谈');
    expect(await u.findByTestId('rp-sessions-empty')).toHaveTextContent('还没有存档', { exact: false });
    fireEvent.press(u.getByTestId('rp-close'));
    expect(u.onClose).toHaveBeenCalled();
    expect(u.requests).toHaveLength(0);
  });

  it('删除存档要确认：点「不删」留着，点「删除」才真的删', async () => {
    const store = createMemoryRoleplayStore();
    const s = newSession({ bookId: 'book-1', mode: 'chat', target: { name: '阿岚' }, persona: { kind: 'book', name: '石九' }, quality: 'fast', at: POS, now: 5 });
    s.turns = [
      { id: 'u1', role: 'user', kind: 'say', text: '在吗', status: 'done', createdAt: 5, pos: POS },
      { id: 'a1', role: 'assistant', kind: 'reply', text: '阿岚点了点头。', status: 'done', createdAt: 5, pos: POS },
    ];
    await store.saveSession(s);
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
    const u = setupRoleplay({ store });

    const row = await u.findByTestId(`rp-save-${s.id}`);
    expect(row).toHaveTextContent('阿岚 · 你是石九', { exact: false });
    expect(row).toHaveTextContent('阿岚点了点头。', { exact: false });
    fireEvent.press(u.getByTestId(`rp-save-delete-${s.id}`));
    expect(alert).toHaveBeenCalledTimes(1);
    expect(alert.mock.calls[0][0]).toBe('删除这一档？');
    expect(u.getByTestId(`rp-save-${s.id}`)).toBeTruthy(); // 还没点确认：还在
    expect(await store.listSessions('book-1')).toHaveLength(1);

    const buttons = alert.mock.calls[0][2] ?? [];
    buttons.find((b) => b.style === 'destructive')?.onPress?.();
    // 等消失用 not.toBeOnTheScreen()，别写 toBeNull()：东西还在时 jest 会把整棵树打印一遍（几秒、同步），堵住定时器。见 docs/reports/2026-12-30-roleplay-layers-flake.md
    await waitFor(() => expect(u.queryByTestId(`rp-save-${s.id}`)).not.toBeOnTheScreen());
    expect(await store.listSessions('book-1')).toHaveLength(0);
    alert.mockRestore();
  });

  it('存档读坏了点不开：说清怎么回事，不进空白页', async () => {
    const store = createMemoryRoleplayStore();
    const s = newSession({ bookId: 'book-1', mode: 'chat', target: { name: '阿岚' }, persona: { kind: 'book', name: '石九' }, quality: 'fast', at: POS, now: 5 });
    s.turns = [{ id: 'u1', role: 'user', kind: 'say', text: '在吗', status: 'done', createdAt: 5, pos: POS }];
    await store.saveSession(s);
    // 列表里还有它，但读正文时读不出来
    const broken = { ...store, loadSession: async () => null };
    const u = setupRoleplay({ store: broken });
    fireEvent.press(await u.findByTestId(`rp-save-${s.id}`));
    expect(await u.findByText('这一档读不出来了')).toBeTruthy();
    expect(u.queryByTestId('rp-session-chat')).toBeNull();
  });
});

describe('对话', () => {
  it('新开 → 说一句 → 对方回应；回首页列表里有这一档；关掉再开，点开能接着聊', async () => {
    let n = 0;
    const u = setupRoleplay({
      reply: (req) => (kindOf(req) === 'write' ? ((n += 1) === 1 ? '阿岚抬起眼：“坐。”' : '阿岚把刀推到一边：“说吧。”') : defaultReply(req)),
    });
    fireEvent.press(await u.findByTestId('rp-entry-chat'));
    // 「开始」先是禁用的，并且说得出差什么
    expect(await u.findByTestId('rp-start-hint')).toHaveTextContent('还差：选一下和谁');
    expect(u.getByTestId('rp-start').props.accessibilityState.disabled).toBe(true);
    fireEvent.press(u.getByTestId('rp-target-chip-阿岚'));
    // 第一次和她入戏：提前说要立小传
    await waitFor(() => expect(u.getByTestId('rp-start-hint')).toHaveTextContent('立小传', { exact: false }));
    expect(u.getByTestId('rp-persona-chip-石九').props.accessibilityState.selected).toBe(true);
    expect(u.requests).toHaveLength(0);
    fireEvent.press(u.getByTestId('rp-start'));

    // 空档：教用法，能让 TA 先开口
    expect(await u.findByTestId('rp-chat-empty')).toHaveTextContent(CHAT_GUIDE, { exact: false });
    // 存档页写的是这场戏停在哪一章（新开的默认就是眼下）
    expect(u.getByTestId('rp-session-scope')).toHaveTextContent('你是石九 · 停在 第二章 夜谈');
    expect(u.requests).toHaveLength(0);

    await say(u, '（掀开帐帘）我来看看你');
    await waitFor(() => expect(listText(u)).toHaveTextContent('阿岚抬起眼：“坐。”', { exact: false }));
    expect(listText(u)).toHaveTextContent('（掀开帐帘）我来看看你', { exact: false });
    expect(u.requests.map(kindOf).sort()).toEqual(['dossier', 'dossier', 'write']);
    for (const r of u.requests) for (const w of UNREAD) expect(requestText(r)).not.toContain(w);
    // 写成之后：不抢眼的「换一个写法」
    expect(await u.findByTestId('rp-regenerate')).toBeTruthy();

    // 回首页：这一档在列表里
    fireEvent.press(u.getByTestId('nav-back'));
    const row = await u.findByTestId(/^rp-save-s/);
    expect(row).toHaveTextContent('阿岚 · 你是石九', { exact: false });
    expect(row).toHaveTextContent('阿岚抬起眼', { exact: false });

    // 关掉再开
    u.update({ visible: false });
    await waitFor(() => expect(u.queryByTestId('rp-modal')).not.toBeOnTheScreen());
    u.update({ visible: true });
    fireEvent.press(await u.findByTestId(/^rp-save-s/));
    await u.findByTestId('rp-session-chat');
    await waitFor(() => expect(listText(u)).toHaveTextContent('阿岚抬起眼：“坐。”', { exact: false }));

    // 接着聊：这次不用再立传
    const before = u.requests.length;
    await say(u, '有件事想问你');
    await waitFor(() => expect(listText(u)).toHaveTextContent('阿岚把刀推到一边：“说吧。”', { exact: false }));
    expect(u.requests.slice(before).map(kindOf)).toEqual(['write']);
    expect(requestText(u.requests[u.requests.length - 1])).toContain('有件事想问你');
    expect((await u.store.listSessions('book-1'))[0]).toMatchObject({ target: '阿岚', rounds: 2 });
  });

  it('让 TA 先开口', async () => {
    const u = setupRoleplay();
    await startChat(u);
    fireEvent.press(await u.findByTestId('rp-chat-open'));
    await waitFor(() => expect(listText(u)).toHaveTextContent('阿岚抬起眼：“坐。”', { exact: false }));
    expect(listText(u)).toHaveTextContent('你请阿岚先开口', { exact: false });
    expect(u.queryByTestId('rp-chat-empty')).toBeNull();
  });

  it('出错：显示人话（没有错误码），能再试一次', async () => {
    let fail = true;
    const u = setupRoleplay({ reply: (req) => (kindOf(req) === 'dossier' ? dossierReply('阿岚') : fail ? { status: 402 } : '好了。') });
    await startChat(u);
    await say(u, '在吗');
    const error = await u.findByTestId('rp-chat-error');
    expect(error).toHaveTextContent('余额不足', { exact: false });
    expect(error).not.toHaveTextContent('402', { exact: false });
    expect(u.queryByTestId('rp-regenerate')).toBeNull();
    fail = false;
    fireEvent.press(u.getByTestId('rp-retry'));
    await waitFor(() => expect(listText(u)).toHaveTextContent('好了。', { exact: false }));
    expect(u.queryByTestId('rp-chat-error')).toBeNull();
  });

  it('Key 不对：按钮换成「去设置」', async () => {
    const u = setupRoleplay({ reply: (req) => (kindOf(req) === 'dossier' ? dossierReply('阿岚') : { status: 401 }) });
    await startChat(u);
    await say(u, '在吗');
    fireEvent.press(await u.findByTestId('rp-open-settings'));
    expect(u.onOpenSettings).toHaveBeenCalled();
    expect(u.queryByTestId('rp-retry')).toBeNull();
  });

  it('生成时发送键变成停止键；停下之后留着提示，能再试', async () => {
    const u = setupRoleplay({ wrapFetch: hangingWrites });
    await startChat(u);
    await say(u, '在吗');
    // 小传立好了、正等对方回话
    await waitFor(() => expect(u.getByTestId('rp-live-text')).toHaveTextContent('阿岚在想怎么回你'));
    expect(u.queryByTestId('rp-send')).toBeNull();
    fireEvent.press(u.getByTestId('rp-stop'));
    expect(await u.findByTestId('rp-chat-stopped')).toHaveTextContent('这一轮停下了', { exact: false });
    expect(u.getByTestId('rp-send')).toBeTruthy();
    expect(u.getByTestId('rp-retry')).toBeTruthy();
  });

  it('上次还没等到回应就退出了：补写这一轮，不再追加一句读者的话', async () => {
    const store = createMemoryRoleplayStore();
    const s = newSession({ bookId: 'book-1', mode: 'chat', target: { name: '阿岚' }, persona: { kind: 'book', name: '石九' }, quality: 'fast', at: POS, now: 5 });
    s.turns = [{ id: 'u1', role: 'user', kind: 'say', text: '在吗', status: 'done', createdAt: 5, pos: POS }];
    await store.saveSession(s);
    const u = setupRoleplay({ store });
    fireEvent.press(await u.findByTestId(`rp-save-${s.id}`));
    expect(await u.findByTestId('rp-chat-orphan')).toHaveTextContent('还没等到回应', { exact: false });
    fireEvent.press(u.getByTestId('rp-retry'));
    await waitFor(() => expect(listText(u)).toHaveTextContent('阿岚抬起眼', { exact: false }));
    const saved = await store.loadSession('book-1', s.id);
    expect(saved?.turns.map((t) => [t.role, t.text])).toEqual([['user', '在吗'], ['assistant', '阿岚抬起眼：“坐。”']]);
  });

  it('「换一个写法」没换成：原来那一版还在，下面说一声为什么，能关掉', async () => {
    let fail = false;
    const u = setupRoleplay({ reply: (req) => (kindOf(req) === 'write' && fail ? { status: 402 } : defaultReply(req)) });
    await startChat(u);
    await say(u, '在吗');
    const regenerate = await u.findByTestId('rp-regenerate'); // 第一版写成了
    fail = true;
    fireEvent.press(regenerate);
    const note = await u.findByTestId('rp-notice');
    expect(note).toHaveTextContent('没换成', { exact: false });
    expect(note).toHaveTextContent('原来那一版还在', { exact: false });
    expect(listText(u)).toHaveTextContent('阿岚抬起眼：“坐。”', { exact: false });
    expect(u.queryByTestId('rp-chat-error')).toBeNull();
    fireEvent.press(u.getByTestId('rp-notice-close'));
    await waitFor(() => expect(u.queryByTestId('rp-notice')).not.toBeOnTheScreen());
  });

  it('看小传：按节排开，带核对过的原话，说清是按读到哪整理的', async () => {
    const u = setupRoleplay();
    await startChat(u);
    // 还没立过：说明什么时候会立
    fireEvent.press(u.getByTestId('rp-more'));
    fireEvent.press(await u.findByTestId('rp-more-dossier'));
    expect(await u.findByText('还没给阿岚立过小传')).toBeTruthy();
    fireEvent.press(within(u.getByTestId('rp-dossier')).getByTestId('nav-back'));

    await say(u, '在吗');
    await waitFor(() => expect(listText(u)).toHaveTextContent('阿岚抬起眼', { exact: false }));
    fireEvent.press(u.getByTestId('rp-more'));
    fireEvent.press(await u.findByTestId('rp-more-dossier'));
    const page = await u.findByTestId('rp-dossier');
    expect(await u.findByTestId('rp-dossier-source')).toHaveTextContent('按你读到 第二章 夜谈 时的原文整理，只用了读过的内容。');
    expect(page).toHaveTextContent('眉眼清秀', { exact: false });
    expect(page).toHaveTextContent('书里说过的话', { exact: false });
    expect(page).toHaveTextContent('你来做什么？', { exact: false });
    expect(page).not.toHaveTextContent('这句话书里没有', { exact: false }); // 编出来的台词不会出现
  });

  it('正在写的时候点返回：不拦、不停，回到首页；这一轮在后台写完、存好，再打开就在', async () => {
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
    const gate = gatedWrites();
    const u = setupRoleplay({ wrapFetch: gate.wrap });
    await startChat(u);
    await say(u, '在吗');
    await waitFor(() => expect(u.getByTestId('rp-live-text')).toHaveTextContent('阿岚在想怎么回你'));
    fireEvent.press(u.getByTestId('nav-back'));
    expect(alert).not.toHaveBeenCalled();
    expect(await u.findByTestId('rp-home')).toBeTruthy();

    // 关掉整个入戏、回去看书，也照样写完
    u.update({ visible: false });
    gate.release();
    await waitFor(async () => {
      const metas = await u.store.listSessions('book-1');
      const saved = metas[0] && (await u.store.loadSession('book-1', metas[0].id));
      expect(saved?.turns.map((t) => [t.role, t.status])).toEqual([
        ['user', 'done'],
        ['assistant', 'done'],
      ]);
    });

    u.update({ visible: true });
    const metas = await u.store.listSessions('book-1');
    fireEvent.press(await u.findByTestId(`rp-save-${metas[0].id}`));
    await waitFor(() => expect(listText(u)).toHaveTextContent('阿岚抬起眼：“坐。”', { exact: false }));
    alert.mockRestore();
  });

  it('还在写时退回首页再点开这一档：拿到的是同一轮，字接着往下长，不重发', async () => {
    const gate = gatedWrites();
    const u = setupRoleplay({ wrapFetch: gate.wrap });
    await startChat(u);
    await say(u, '在吗');
    await waitFor(() => expect(u.getByTestId('rp-live-text')).toHaveTextContent('阿岚在想怎么回你'));
    fireEvent.press(u.getByTestId('nav-back'));
    const metas = await u.store.listSessions('book-1');
    fireEvent.press(await u.findByTestId(`rp-save-${metas[0].id}`));
    expect(await u.findByTestId('rp-live-text')).toHaveTextContent('阿岚在想怎么回你');
    // 压着的那一个请求放行后才进记录：放行前是 0，写完是 1（重新打开没有再发一次）
    const writes = () => u.requests.filter((r) => kindOf(r) === 'write').length;
    expect(writes()).toBe(0);
    gate.release();
    await waitFor(() => expect(listText(u)).toHaveTextContent('阿岚抬起眼：“坐。”', { exact: false }));
    expect(writes()).toBe(1);
  });
});

describe('选角色', () => {
  it('自己设一个新人物：只给对方立传，设定原样带进请求', async () => {
    const u = setupRoleplay();
    fireEvent.press(await u.findByTestId('rp-entry-chat'));
    fireEvent.press(await u.findByTestId('rp-target-chip-阿岚'));
    fireEvent.press(u.getByTestId('rp-persona-extra-custom'));
    expect(u.getByTestId('rp-start-hint')).toHaveTextContent('还差：给自己设的人物起个名字');
    fireEvent.changeText(u.getByTestId('rp-custom-name'), '老伙夫');
    fireEvent.changeText(u.getByTestId('rp-custom-note'), '伙房的伙夫，和阿岚不熟');
    fireEvent.press(u.getByTestId('rp-start'));
    expect(await u.findByTestId('rp-session-scope')).toHaveTextContent('你是老伙夫', { exact: false });
    await say(u, '姑娘，喝口汤');
    await waitFor(() => expect(listText(u)).toHaveTextContent('阿岚抬起眼', { exact: false }));
    expect(u.requests.map(kindOf).sort()).toEqual(['dossier', 'write']);
    expect(requestText(u.requests[u.requests.length - 1])).toContain('伙房的伙夫，和阿岚不熟');
    // 下次新开，默认还是这个人
    expect((await u.store.loadPrefs()).lastPersona).toMatchObject({ kind: 'custom', name: '老伙夫' });
  });

  it('图鉴是空的：直接写名字；读过的部分里没有这个人，报一句人话', async () => {
    const u = setupRoleplay({ props: { codex: EMPTY_CODEX, presentNames: [] } });
    fireEvent.press(await u.findByTestId('rp-entry-chat'));
    // 没有可点的名字，输入框直接在
    fireEvent.changeText(await u.findByTestId('rp-target-input'), '路人甲');
    fireEvent.changeText(u.getByTestId('rp-custom-name'), '我');
    fireEvent.press(u.getByTestId('rp-start'));
    await say(u, '在吗');
    expect(await u.findByTestId('rp-chat-error')).toHaveTextContent('读过的部分里还没有写到路人甲', { exact: false });
    expect(u.requests).toHaveLength(0);
  });

  it('手动输入的名字找得到：照常入戏', async () => {
    const u = setupRoleplay();
    fireEvent.press(await u.findByTestId('rp-entry-chat'));
    fireEvent.press(await u.findByTestId('rp-target-extra-manual'));
    fireEvent.changeText(u.getByTestId('rp-target-input'), ' 阿岚 ');
    // 「我是」默认是最要紧的石九，不用动
    fireEvent.press(u.getByTestId('rp-start'));
    await say(u, '在吗');
    await waitFor(() => expect(listText(u)).toHaveTextContent('阿岚抬起眼', { exact: false }));
    expect((await u.store.listSessions('book-1'))[0]).toMatchObject({ target: '阿岚' });
  });

  it('对方和自己不能是同一个人：把对方选成眼下代入的人，「我是」自动换一个', async () => {
    const u = setupRoleplay();
    fireEvent.press(await u.findByTestId('rp-entry-chat'));
    expect((await u.findByTestId('rp-persona-chip-石九')).props.accessibilityState.selected).toBe(true);
    fireEvent.press(u.getByTestId('rp-target-chip-石九'));
    // 石九成了对方：「我是」里不再有他，换成了阿岚
    expect(u.queryByTestId('rp-persona-chip-石九')).toBeNull();
    expect(u.getByTestId('rp-persona-chip-阿岚').props.accessibilityState.selected).toBe(true);
    expect(u.getByTestId('rp-start').props.accessibilityState.disabled).toBe(false);
  });

  it('文笔改了就记住：下次新开还是它', async () => {
    const u = setupRoleplay();
    fireEvent.press(await u.findByTestId('rp-entry-chat'));
    expect((await u.findByTestId('rp-quality-fine')).props.accessibilityState.selected).toBe(true);
    fireEvent.press(u.getByTestId('rp-quality-fast'));
    await waitFor(async () => expect((await u.store.loadPrefs()).chatQuality).toBe('fast'));
    fireEvent.press(u.getByTestId('nav-back'));
    fireEvent.press(await u.findByTestId('rp-entry-chat'));
    expect((await u.findByTestId('rp-quality-fast')).props.accessibilityState.selected).toBe(true);
  });
});
