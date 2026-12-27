/** 入戏 · 新开一档 ·「自己设一个」的设定框：「整理一下」修语音输入的错字，可以撤销。 */
import { act, configure, fireEvent, waitFor } from '@testing-library/react-native';

import { kindOf, requestText, type FakeReply, type FakeRequest } from '../../../lib/roleplay/testing/fixtures';
import { TIDIED_NOTE, defaultReply, setupRoleplay } from '../testing/harness';

configure({ asyncUtilTimeout: 8000 });
jest.setTimeout(90_000);

type U = ReturnType<typeof setupRoleplay>;

const RAW = '伙房的伙夫嗯那个和阿兰不熟 就是 就是见过几面';

/** 首页 → 新开一档（对话）→ 和阿岚 → 我是「自己设一个」。 */
async function openCustom(u: U) {
  fireEvent.press(await u.findByTestId('rp-entry-chat'));
  fireEvent.press(await u.findByTestId('rp-target-chip-阿岚'));
  fireEvent.press(u.getByTestId('rp-persona-extra-custom'));
  fireEvent.changeText(u.getByTestId('rp-custom-name'), '老伙夫');
}

const noteValue = (u: U) => u.getByTestId('rp-custom-note').props.value as string;
const tidyRequests = (u: U) => u.requests.filter((r) => kindOf(r) === 'tidy');

/** 整理请求先压着，release() 后才回 reply。 */
function gatedTidy(reply: FakeReply = TIDIED_NOTE) {
  let open: () => void = () => undefined;
  const gate = new Promise<void>((r) => (open = r));
  const fn = (req: FakeRequest) => (kindOf(req) === 'tidy' ? gate.then(() => reply) : defaultReply(req));
  return { reply: fn, release: () => open() };
}

describe('整理一下', () => {
  it('设定空着不出按钮，也照样能开始（名字一填就行）', async () => {
    const u = setupRoleplay();
    await openCustom(u);
    expect(u.queryByTestId('rp-custom-tidy')).toBeNull();
    fireEvent.changeText(u.getByTestId('rp-custom-note'), '   ');
    expect(u.queryByTestId('rp-custom-tidy')).toBeNull();
    expect(u.getByTestId('rp-start').props.accessibilityState.disabled).toBe(false);
    expect(tidyRequests(u)).toHaveLength(0);
  });

  it('点了：发一次整理请求（带着原文和整理要求），设定换成整理后的；撤销回到原文', async () => {
    const u = setupRoleplay();
    await openCustom(u);
    fireEvent.changeText(u.getByTestId('rp-custom-note'), RAW);
    fireEvent.press(u.getByTestId('rp-custom-tidy'));
    await waitFor(() => expect(noteValue(u)).toBe(TIDIED_NOTE));
    expect(tidyRequests(u)).toHaveLength(1);
    const text = requestText(tidyRequests(u)[0]);
    expect(text).toContain(RAW);
    expect(text).toContain('同音');
    expect(text).toContain('事实');
    // 书里的人名一起带上，好认出「阿兰」其实是「阿岚」
    expect(text).toContain('阿岚');

    fireEvent.press(u.getByTestId('rp-custom-undo'));
    expect(noteValue(u)).toBe(RAW);
    expect(u.queryByTestId('rp-custom-undo')).toBeNull();
    expect(u.getByTestId('rp-custom-tidy')).toBeTruthy();
  });

  it('整理完又自己改了字：撤销就不留了（不拿旧原文盖掉新改的）', async () => {
    const u = setupRoleplay();
    await openCustom(u);
    fireEvent.changeText(u.getByTestId('rp-custom-note'), RAW);
    fireEvent.press(u.getByTestId('rp-custom-tidy'));
    await waitFor(() => expect(u.getByTestId('rp-custom-undo')).toBeTruthy());
    fireEvent.changeText(u.getByTestId('rp-custom-note'), `${TIDIED_NOTE}他怕狗。`);
    expect(u.queryByTestId('rp-custom-undo')).toBeNull();
  });

  it('失败：原文一个字不动，给一句人话', async () => {
    const u = setupRoleplay({ reply: (req) => (kindOf(req) === 'tidy' ? new TypeError('Network request failed') : defaultReply(req)) });
    await openCustom(u);
    fireEvent.changeText(u.getByTestId('rp-custom-note'), RAW);
    fireEvent.press(u.getByTestId('rp-custom-tidy'));
    const err = await u.findByTestId('rp-custom-tidy-error');
    expect(err).toHaveTextContent('原文没动', { exact: false });
    expect(err).toHaveTextContent('连不上 AI 服务', { exact: false });
    expect(noteValue(u)).toBe(RAW);
    expect(u.queryByTestId('rp-custom-undo')).toBeNull();
  });

  it('回来是空的：原文不动，提示再点一次', async () => {
    const u = setupRoleplay({ reply: (req) => (kindOf(req) === 'tidy' ? '  ' : defaultReply(req)) });
    await openCustom(u);
    fireEvent.changeText(u.getByTestId('rp-custom-note'), RAW);
    fireEvent.press(u.getByTestId('rp-custom-tidy'));
    expect(await u.findByTestId('rp-custom-tidy-error')).toHaveTextContent('再点一次', { exact: false });
    expect(noteValue(u)).toBe(RAW);
  });

  it('整理中：按钮换成「整理中…」、点不动，只发一次请求', async () => {
    const g = gatedTidy();
    const u = setupRoleplay({ reply: g.reply });
    await openCustom(u);
    fireEvent.changeText(u.getByTestId('rp-custom-note'), RAW);
    // 同一帧里连点两下（界面还没来得及变成「整理中」）
    const btn = u.getByTestId('rp-custom-tidy');
    act(() => {
      fireEvent.press(btn);
      fireEvent.press(btn);
    });
    await waitFor(() => expect(u.getByTestId('rp-custom-tidy')).toHaveTextContent('整理中…', { exact: false }));
    expect(u.getByTestId('rp-custom-tidy').props.accessibilityState.disabled).toBe(true);
    fireEvent.press(u.getByTestId('rp-custom-tidy'));
    fireEvent.press(u.getByTestId('rp-custom-tidy'));
    await act(async () => g.release());
    await waitFor(() => expect(noteValue(u)).toBe(TIDIED_NOTE));
    expect(tidyRequests(u)).toHaveLength(1);
  });

  it('整理期间读者自己改了设定：回来的结果不盖掉读者的字，说一声', async () => {
    const g = gatedTidy();
    const u = setupRoleplay({ reply: g.reply });
    await openCustom(u);
    fireEvent.changeText(u.getByTestId('rp-custom-note'), RAW);
    fireEvent.press(u.getByTestId('rp-custom-tidy'));
    await waitFor(() => expect(tidyRequests(u)).toHaveLength(1));
    fireEvent.changeText(u.getByTestId('rp-custom-note'), `${RAW}，他怕狗`);
    await act(async () => g.release());
    expect(await u.findByTestId('rp-custom-tidy-stale')).toHaveTextContent('没换上', { exact: false });
    expect(noteValue(u)).toBe(`${RAW}，他怕狗`);
    expect(u.queryByTestId('rp-custom-undo')).toBeNull();
  });

  it('整理好的设定就是开始时用的设定', async () => {
    const u = setupRoleplay();
    await openCustom(u);
    fireEvent.changeText(u.getByTestId('rp-custom-note'), RAW);
    fireEvent.press(u.getByTestId('rp-custom-tidy'));
    await waitFor(() => expect(noteValue(u)).toBe(TIDIED_NOTE));
    fireEvent.press(u.getByTestId('rp-start'));
    await u.findByTestId('rp-session-chat');
    expect((await u.store.loadPrefs()).lastPersona).toMatchObject({ kind: 'custom', name: '老伙夫', note: TIDIED_NOTE });
  });
});
