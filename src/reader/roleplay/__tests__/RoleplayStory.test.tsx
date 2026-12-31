/** 入戏 · 番外：由头（含「帮我想几个」）→ 正文 → 行动卡 → 接着写；卡没出成、改卡、自己写、重写。 */
import { configure, fireEvent, waitFor } from '@testing-library/react-native';
import { Alert } from 'react-native';

import { newSession } from '../../../lib/roleplay/controller';
import { createMemoryRoleplayStore } from '../../../lib/roleplay/store';
import { dossierReply, kindOf, requestText, type FakeRequest } from '../../../lib/roleplay/testing/fixtures';
import { POS, UNREAD, defaultReply, hangingWrites, setupRoleplay } from '../testing/harness';

configure({ asyncUtilTimeout: 8000 });
jest.setTimeout(90_000);

type U = ReturnType<typeof setupRoleplay>;

/** 首页 → 番外 → 选阿岚 → 写由头 → 开始（进页面会自动把由头发出去）。 */
async function startStory(u: U, premise = '夜里，帐中') {
  fireEvent.press(await u.findByTestId('rp-entry-story'));
  fireEvent.press(await u.findByTestId('rp-target-chip-阿岚'));
  fireEvent.changeText(u.getByTestId('rp-premise'), premise);
  fireEvent.press(u.getByTestId('rp-start'));
  await u.findByTestId('rp-session-story');
}

const page = (u: U) => u.getByTestId('rp-story-list');
const writes = (u: U) => u.requests.filter((r) => kindOf(r) === 'write');

describe('番外', () => {
  it('由头必填，差什么说得出；「帮我想几个」的结果点一下填进输入框', async () => {
    const u = setupRoleplay();
    fireEvent.press(await u.findByTestId('rp-entry-story'));
    fireEvent.press(await u.findByTestId('rp-target-chip-阿岚'));
    // 番外默认用「精」档
    expect(u.getByTestId('rp-quality-fine').props.accessibilityState.selected).toBe(true);
    expect(u.getByTestId('rp-start-hint')).toHaveTextContent('还差：写一句由头', { exact: false });
    expect(u.getByTestId('rp-start').props.accessibilityState.disabled).toBe(true);
    expect(u.requests).toHaveLength(0);

    fireEvent.press(u.getByTestId('rp-ideas'));
    fireEvent.press(await u.findByTestId('rp-idea-1'));
    expect(u.getByTestId('rp-premise').props.value).toBe('清晨，河边');
    expect(u.getByTestId('rp-start').props.accessibilityState.disabled).toBe(false);
    // 想由头之前先立了小传；请求里没有未读的字
    expect(u.requests.map(kindOf).sort()).toEqual(['dossier', 'dossier', 'ideas']);
    for (const r of u.requests) for (const w of UNREAD) expect(requestText(r)).not.toContain(w);
  });

  it('「帮我想几个」出错：说人话', async () => {
    const u = setupRoleplay({ reply: (req) => (kindOf(req) === 'ideas' ? { status: 402 } : defaultReply(req)) });
    fireEvent.press(await u.findByTestId('rp-entry-story'));
    fireEvent.press(await u.findByTestId('rp-target-chip-阿岚'));
    fireEvent.press(u.getByTestId('rp-ideas'));
    expect(await u.findByText(/余额不足/)).toBeTruthy();
    expect(u.queryByTestId('rp-ideas-list')).toBeNull();
  });

  it('由头 → 正文 → 行动卡；点一张卡展开、确认后接着写下一段', async () => {
    let n = 0;
    const u = setupRoleplay({
      reply: (req) => (kindOf(req) === 'write' ? ((n += 1) === 1 ? '帐里只点了一盏灯。\n\n阿岚把刀横在膝上。' : '阿岚站起身，往火里添了一把柴。') : defaultReply(req)),
    });
    await startStory(u);

    // 由头自动发出（只发一次）：正文出来，前面是「由头」那一行
    await waitFor(() => expect(page(u)).toHaveTextContent('阿岚把刀横在膝上。', { exact: false }));
    expect(page(u)).toHaveTextContent('由头', { exact: false });
    expect(page(u)).toHaveTextContent('夜里，帐中', { exact: false });
    expect(writes(u)).toHaveLength(1);

    // 行动卡
    const card = await u.findByTestId('rp-card-0');
    expect(card).toHaveTextContent('石九拨旺火堆', { exact: false });
    expect(u.getByTestId('rp-card-1')).toHaveTextContent('石九添柴', { exact: false });
    expect(u.queryByTestId('rp-card-0-go')).toBeNull(); // 没点开之前没有实心按钮
    fireEvent.press(card);
    fireEvent.press(await u.findByTestId('rp-card-0-go'));

    await waitFor(() => expect(page(u)).toHaveTextContent('往火里添了一把柴', { exact: false }));
    expect(page(u)).toHaveTextContent('你选了', { exact: false });
    expect(requestText(writes(u)[1] as FakeRequest)).toContain('下一步：石九拨旺火堆。火快灭了');
    for (const r of u.requests) for (const w of UNREAD) expect(requestText(r)).not.toContain(w);

    // 默认只排最后一段；往前看能回到第一段
    expect(page(u)).toHaveTextContent('阿岚把刀横在膝上。', { exact: false }); // 发出之前钉住了，上一段还在
    const saved = (await u.store.listSessions('book-1'))[0];
    expect(saved).toMatchObject({ mode: 'story', target: '阿岚', rounds: 2 });
  });

  it('卡没出成：一句人话 + 重出', async () => {
    let cardsOk = false;
    const u = setupRoleplay({
      reply: (req) => {
        const k = kindOf(req);
        if (k === 'cards') return cardsOk ? '{"cards":[{"title":"甲","desc":"乙"}],"summary":"s"}' : '坏的';
        return k === 'write' ? '正文一段。' : defaultReply(req);
      },
    });
    await startStory(u);
    expect(await u.findByText('接下来的几种走法没想出来')).toBeTruthy();
    expect(u.queryByTestId('rp-cards')).toBeNull();
    cardsOk = true;
    fireEvent.press(u.getByTestId('rp-cards-remake'));
    expect(await u.findByTestId('rp-card-0')).toHaveTextContent('甲', { exact: false });
    expect(u.queryByText('接下来的几种走法没想出来')).toBeNull();
  });

  it('卡上的「修改」：改完照改后的字写；「自己写一句」同理', async () => {
    const u = setupRoleplay({ reply: (req) => (kindOf(req) === 'write' ? '正文一段。' : defaultReply(req)) });
    await startStory(u);
    fireEvent.press(await u.findByTestId('rp-card-edit-0'));
    const input = await u.findByTestId('rp-step-input');
    // 输入框不受控（打字时 JS 不回写，见 StepSheetInput.test.tsx）：预填走 defaultValue
    await waitFor(() => expect(u.getByTestId('rp-step-input').props.defaultValue).toBe('石九拨旺火堆。火快灭了'));
    fireEvent.changeText(input, '石九拨旺火堆，把刀递给石九');
    fireEvent.press(u.getByTestId('rp-step-submit'));
    await waitFor(() => expect(writes(u)).toHaveLength(2));
    expect(requestText(writes(u)[1] as FakeRequest)).toContain('下一步：石九拨旺火堆，把刀递给石九');
    await waitFor(() => expect(page(u)).toHaveTextContent('你写了', { exact: false }));

    fireEvent.press(await u.findByTestId('rp-story-compose'));
    fireEvent.changeText(await u.findByTestId('rp-step-input'), '天亮了');
    fireEvent.press(u.getByTestId('rp-step-submit'));
    await waitFor(() => expect(writes(u)).toHaveLength(3));
    expect(requestText(writes(u)[2] as FakeRequest)).toContain('下一步：天亮了');
  });

  it('出错：这一段没写成，说人话，再试一次能写出来', async () => {
    let fail = true;
    const u = setupRoleplay({ reply: (req) => (kindOf(req) === 'dossier' ? dossierReply('阿岚') : kindOf(req) === 'write' ? (fail ? { status: 500 } : '正文一段。') : defaultReply(req)) });
    await startStory(u);
    expect(await u.findByText('这一段没写成')).toBeTruthy();
    expect(u.getByTestId('rp-story-footer')).toHaveTextContent('AI 服务暂时出了问题', { exact: false });
    fail = false;
    fireEvent.press(u.getByTestId('rp-retry'));
    await waitFor(() => expect(page(u)).toHaveTextContent('正文一段。', { exact: false }));
    expect(await u.findByTestId('rp-card-0')).toBeTruthy();
    // 由头没有被重复发一遍
    expect((await u.store.listSessions('book-1'))[0].rounds).toBe(1);
  });

  it('生成中有状态卡说清在做什么；停下之后可以再写', async () => {
    const u = setupRoleplay({ wrapFetch: hangingWrites });
    await startStory(u);
    await waitFor(() => expect(u.getByTestId('rp-live-text')).toHaveTextContent('正在构思这一段'));
    expect(u.getByTestId('rp-live')).toHaveTextContent('可以先回去看书', { exact: false });
    fireEvent.press(u.getByTestId('rp-stop'));
    expect(await u.findByText('这一段停下了')).toBeTruthy();
    expect(u.getByTestId('rp-retry')).toBeTruthy();
  });

  it('上次只留下由头就退出了：再写一次是补写这一段，由头还是由头', async () => {
    const store = createMemoryRoleplayStore();
    const s = newSession({ bookId: 'book-1', mode: 'story', target: { name: '阿岚' }, persona: { kind: 'book', name: '石九' }, quality: 'fast', at: POS, now: 5 });
    s.turns = [{ id: 'u1', role: 'user', kind: 'premise', text: '夜里，帐中', status: 'done', createdAt: 5, pos: POS }];
    await store.saveSession(s);
    const u = setupRoleplay({ store, reply: (req) => (kindOf(req) === 'write' ? '正文一段。' : defaultReply(req)) });
    fireEvent.press(await u.findByTestId(`rp-save-${s.id}`));
    expect(await u.findByText('这一步上次没写出来')).toBeTruthy();
    expect(u.requests).toHaveLength(0); // 打开存档不自动发
    fireEvent.press(u.getByTestId('rp-retry'));
    await waitFor(() => expect(page(u)).toHaveTextContent('正文一段。', { exact: false }));
    const saved = await store.loadSession('book-1', s.id);
    expect(saved?.turns.map((t) => t.kind)).toEqual(['premise', 'prose']);
  });

  it('「更多」里的重写这一段：要确认，确认后丢掉重写', async () => {
    let n = 0;
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
    const u = setupRoleplay({ reply: (req) => (kindOf(req) === 'write' ? `第${(n += 1)}版正文。` : defaultReply(req)) });
    await startStory(u);
    await waitFor(() => expect(page(u)).toHaveTextContent('第1版正文。', { exact: false }));
    await u.findByTestId('rp-card-0');
    fireEvent.press(u.getByTestId('rp-more'));
    fireEvent.press(await u.findByTestId('rp-more-rewrite'));
    await waitFor(() => expect(alert).toHaveBeenCalled());
    expect(alert.mock.calls[0][0]).toBe('重写这一段？');
    expect(writes(u)).toHaveLength(1); // 还没确认：不发
    (alert.mock.calls[0][2] ?? []).find((b) => b.style === 'destructive')?.onPress?.();
    await waitFor(() => expect(page(u)).toHaveTextContent('第2版正文。', { exact: false }));
    expect(page(u)).not.toHaveTextContent('第1版正文。', { exact: false });
    alert.mockRestore();
  });

  it('「更多」里删除这一档：要确认，删完回首页、列表里没有它', async () => {
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
    const u = setupRoleplay({ reply: (req) => (kindOf(req) === 'write' ? '正文一段。' : defaultReply(req)) });
    await startStory(u);
    await u.findByTestId('rp-card-0');
    fireEvent.press(u.getByTestId('rp-more'));
    fireEvent.press(await u.findByTestId('rp-more-delete'));
    await waitFor(() => expect(alert).toHaveBeenCalled());
    expect(await u.store.listSessions('book-1')).toHaveLength(1);
    (alert.mock.calls[0][2] ?? []).find((b) => b.style === 'destructive')?.onPress?.();
    expect(await u.findByTestId('rp-sessions-empty')).toBeTruthy();
    expect(await u.store.listSessions('book-1')).toHaveLength(0);
    alert.mockRestore();
  });
});
