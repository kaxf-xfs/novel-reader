/**
 * 入戏 · 合并进新 main 后补的几件事：
 *  - 左边缘右滑 / 返回键按层退（浮层 → 小传 → 存档页 → 首页 → 关）；
 *  - 入戏这个全屏 Modal 里不再套原生 Modal；
 *  - 写的时候屏幕不自动锁（keep-awake），写完放开；
 *  - 写到一半断了：已经写出来的字留着，「接着写」带着半截续写，「重写」从头来。
 */
import { act, configure, fireEvent, waitFor } from '@testing-library/react-native';
import { AppState, Modal } from 'react-native';

import { setKeepAwake } from '../../../lib/keepAwake';
import { INTERRUPTED_TEXT } from '../../../lib/roleplay/controller';
import { CONTINUE_NOTE } from '../../../lib/roleplay/run';
import { kindOf, type FakeRequest } from '../../../lib/roleplay/testing/fixtures';
import { EdgeBackSwipe } from '../../../components/EdgeBackSwipe';
import { KEEP_AWAKE_TAG } from '../liveSessions';
import { gatedWrites, hangingWrites, setupRoleplay } from '../testing/harness';

jest.mock('../../../lib/keepAwake', () => ({ setKeepAwake: jest.fn() }));

configure({ asyncUtilTimeout: 8000 });
jest.setTimeout(90_000);

type U = ReturnType<typeof setupRoleplay>;

async function startChat(u: U) {
  fireEvent.press(await u.findByTestId('rp-entry-chat'));
  fireEvent.press(await u.findByTestId('rp-target-chip-阿岚'));
  fireEvent.press(u.getByTestId('rp-start'));
  await u.findByTestId('rp-session-chat');
}

async function startStory(u: U) {
  fireEvent.press(await u.findByTestId('rp-entry-story'));
  fireEvent.press(await u.findByTestId('rp-target-chip-阿岚'));
  fireEvent.changeText(u.getByTestId('rp-premise'), '夜里，帐中');
  fireEvent.press(u.getByTestId('rp-start'));
  await u.findByTestId('rp-session-story');
}

async function say(u: U, text: string) {
  fireEvent.changeText(await u.findByTestId('rp-chat-input'), text);
  fireEvent.press(u.getByTestId('rp-send'));
}

/** 左边缘右滑松手达标时 EdgeBackSwipe 调的就是 onBack。 */
function edgeBack(u: U) {
  const swipe = u.UNSAFE_getByType(EdgeBackSwipe);
  act(() => swipe.props.onBack());
}

/**
 * 等某个东西从屏幕上消失。不要写成 `waitFor(() => expect(query()).toBeNull())`：东西还在的时候，
 * jest 为了拼报错信息会把整棵 fiber 树打印一遍，一次要两三秒，而且是同步的——这期间定时器全被堵住，
 * 浮层的收起动画（16ms 就该回来）根本没机会跑完，查两次就超过 8 秒。`not.toBeOnTheScreen()` 只打印那一个节点，查一次几毫秒。
 * 见 docs/reports/2026-12-30-roleplay-layers-flake.md。
 */
const gone = (query: () => unknown) => waitFor(() => expect(query()).not.toBeOnTheScreen());

const modalCount = (u: U) => u.UNSAFE_getAllByType(Modal).length;

/** 第一次写正文：先出半截，然后连接断掉；之后的照常回。 */
function cutFirstWrite(base: typeof fetch): typeof fetch {
  let n = 0;
  const f = (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
    const body = JSON.parse(String(init?.body ?? '{}')) as FakeRequest['body'];
    if (kindOf({ url: '', body }) !== 'write' || (n += 1) > 1) return base(input, init);
    const enc = new TextEncoder();
    let i = 0;
    const reader = {
      read: async () => {
        if (i++ === 0) return { done: false, value: enc.encode(`data: ${JSON.stringify({ choices: [{ delta: { content: '阿岚抬起眼' } }] })}\n\n`) };
        throw new Error('connection lost');
      },
      cancel: async () => undefined,
    };
    return Promise.resolve({ ok: true, status: 200, headers: { get: () => 'text/event-stream' }, body: { getReader: () => reader } } as unknown as Response);
  };
  return f as typeof fetch;
}

beforeEach(() => (setKeepAwake as jest.Mock).mockClear());

describe('左边缘右滑：一层一层退，最外层才关', () => {
  it('首页右滑就关掉入戏（这时不留在原处）', async () => {
    const u = setupRoleplay();
    await u.findByTestId('rp-home');
    expect(u.UNSAFE_getByType(EdgeBackSwipe).props.stayAfterBack).toBe(false);
    edgeBack(u);
    expect(u.onClose).toHaveBeenCalledTimes(1);
  });

  it('新开一档 → 首页；存档页里：「更多」浮层 → 收起，小传 → 存档页，存档页 → 首页', async () => {
    const u = setupRoleplay();
    fireEvent.press(await u.findByTestId('rp-entry-chat'));
    await u.findByTestId('rp-new');
    expect(u.UNSAFE_getByType(EdgeBackSwipe).props.stayAfterBack).toBe(true);
    edgeBack(u);
    expect(await u.findByTestId('rp-home')).toBeTruthy();

    await startChat(u);
    fireEvent.press(u.getByTestId('rp-more'));
    expect(await u.findByTestId('rp-more-sheet')).toBeTruthy();
    edgeBack(u);
    await gone(() => u.queryByTestId('rp-more-sheet'));
    expect(u.getByTestId('rp-session-chat')).toBeTruthy();

    fireEvent.press(u.getByTestId('rp-more'));
    fireEvent.press(await u.findByTestId('rp-more-dossier'));
    expect(await u.findByText('人物小传')).toBeTruthy();
    edgeBack(u);
    await gone(() => u.queryByText('人物小传'));
    expect(u.getByTestId('rp-session-chat')).toBeTruthy();

    edgeBack(u);
    expect(await u.findByTestId('rp-home')).toBeTruthy();
    expect(u.onClose).not.toHaveBeenCalled();
  });

  it('番外里「自己写一句」的浮层开着：右滑先收起它', async () => {
    const u = setupRoleplay();
    await startStory(u);
    fireEvent.press(await u.findByTestId('rp-story-compose'));
    expect(await u.findByTestId('rp-step-sheet')).toBeTruthy();
    edgeBack(u);
    await gone(() => u.queryByTestId('rp-step-sheet'));
    expect(u.getByTestId('rp-session-story')).toBeTruthy();
  });

  it('安卓返回键（Modal 的 onRequestClose）走同一个退一层', async () => {
    const u = setupRoleplay();
    await startChat(u);
    act(() => u.UNSAFE_getAllByType(Modal)[0].props.onRequestClose());
    expect(await u.findByTestId('rp-home')).toBeTruthy();
    act(() => u.UNSAFE_getAllByType(Modal)[0].props.onRequestClose());
    expect(u.onClose).toHaveBeenCalledTimes(1);
  });

  it('入戏的 Modal 是透明的（右滑时露出底下的阅读页）', async () => {
    const u = setupRoleplay();
    await u.findByTestId('rp-home');
    expect(u.UNSAFE_getAllByType(Modal)[0].props.transparent).toBe(true);
  });
});

describe('入戏里不套原生 Modal', () => {
  it('「更多」、排版、写一句的浮层都画在同一层：整个树里始终只有入戏自己这一个 Modal', async () => {
    jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'] });
    try {
      const u = setupRoleplay();
      await startStory(u);
      expect(modalCount(u)).toBe(1);

      fireEvent.press(u.getByTestId('rp-more'));
      expect(await u.findByTestId('rp-more-sheet')).toBeTruthy();
      expect(modalCount(u)).toBe(1);

      fireEvent.press(u.getByTestId('rp-more-typography'));
      act(() => jest.advanceTimersByTime(400)); // 两个浮层之间的交接
      expect(await u.findByTestId('reader-settings-inline')).toBeTruthy();
      expect(modalCount(u)).toBe(1);
      edgeBack(u);
      await gone(() => u.queryByTestId('reader-settings-inline'));

      fireEvent.press(await u.findByTestId('rp-story-compose'));
      expect(await u.findByTestId('rp-step-sheet')).toBeTruthy();
      expect(modalCount(u)).toBe(1);
    } finally {
      jest.useRealTimers();
    }
  });
});

describe('写的时候不让屏幕自动锁', () => {
  it('开始写打开，写完放开；离开存档页还在写，就一直开着', async () => {
    const gate = gatedWrites();
    const u = setupRoleplay({ wrapFetch: gate.wrap });
    await startChat(u);
    expect(setKeepAwake).not.toHaveBeenCalledWith(KEEP_AWAKE_TAG, true);
    await say(u, '在吗');
    await waitFor(() => expect(setKeepAwake).toHaveBeenLastCalledWith(KEEP_AWAKE_TAG, true));

    fireEvent.press(u.getByTestId('nav-back'));
    await u.findByTestId('rp-home');
    expect(setKeepAwake).toHaveBeenLastCalledWith(KEEP_AWAKE_TAG, true);

    gate.release();
    await waitFor(() => expect(setKeepAwake).toHaveBeenLastCalledWith(KEEP_AWAKE_TAG, false));
  });

  it('停下也放开', async () => {
    const u = setupRoleplay({ wrapFetch: hangingWrites });
    await startChat(u);
    await say(u, '在吗');
    await waitFor(() => expect(setKeepAwake).toHaveBeenLastCalledWith(KEEP_AWAKE_TAG, true));
    fireEvent.press(u.getByTestId('rp-stop'));
    await waitFor(() => expect(setKeepAwake).toHaveBeenLastCalledWith(KEEP_AWAKE_TAG, false));
  });
});

describe('写到一半断了：字不丢，能接着写', () => {
  it('对话：断了留着半截，给「接着写」和「重写」；接着写带着半截续，接上后是完整的一句', async () => {
    const u = setupRoleplay({ wrapFetch: cutFirstWrite });
    await startChat(u);
    await say(u, '在吗');
    expect(await u.findByTestId('rp-chat-error')).toBeTruthy();
    expect(u.getByTestId('rp-chat-list')).toHaveTextContent('阿岚抬起眼', { exact: false });
    expect(u.getByTestId('rp-retry')).toBeTruthy();

    fireEvent.press(u.getByTestId('rp-resume'));
    await waitFor(() => expect(u.getByTestId('rp-chat-list')).toHaveTextContent('阿岚抬起眼：“坐。”', { exact: false }));
    // 模型把半截又抄了一遍开头，接的时候去掉了重叠：只出现一次
    expect(u.getByTestId('rp-chat-list')).not.toHaveTextContent('阿岚抬起眼阿岚抬起眼', { exact: false });
    const writes = u.requests.filter((r) => kindOf(r) === 'write');
    const lastMsgs = writes[writes.length - 1].body.messages;
    expect(lastMsgs[lastMsgs.length - 2]).toEqual({ role: 'assistant', content: '阿岚抬起眼' });
    expect(lastMsgs[lastMsgs.length - 1]).toEqual({ role: 'user', content: CONTINUE_NOTE });

    const metas = await u.store.listSessions('book-1');
    const saved = await u.store.loadSession('book-1', metas[0].id);
    expect(saved?.turns.map((t) => [t.status, t.text])).toEqual([
      ['done', '在吗'],
      ['done', '阿岚抬起眼：“坐。”'],
    ]);
  });

  it('写的途中 App 去过后台（锁屏 / 切走）再断：出错那句说清原因', async () => {
    let onChange: ((s: string) => void) | null = null;
    const spy = jest.spyOn(AppState, 'addEventListener').mockImplementation(((_t: string, fn: (s: string) => void) => {
      onChange = fn;
      return { remove: () => undefined };
    }) as unknown as typeof AppState.addEventListener);
    try {
      let fail: (e: Error) => void = () => undefined;
      const slowCut = (base: typeof fetch): typeof fetch =>
        ((input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
          const body = JSON.parse(String(init?.body ?? '{}')) as FakeRequest['body'];
          if (kindOf({ url: '', body }) !== 'write') return base(input, init);
          const enc = new TextEncoder();
          let i = 0;
          const reader = {
            read: () =>
              i++ === 0
                ? Promise.resolve({ done: false, value: enc.encode(`data: ${JSON.stringify({ choices: [{ delta: { content: '阿岚' } }] })}\n\n`) })
                : new Promise<never>((_, reject) => (fail = reject)),
            cancel: async () => undefined,
          };
          return Promise.resolve({ ok: true, status: 200, headers: { get: () => 'text/event-stream' }, body: { getReader: () => reader } } as unknown as Response);
        }) as typeof fetch;
      const u = setupRoleplay({ wrapFetch: slowCut });
      await startChat(u);
      await say(u, '在吗');
      await waitFor(() => expect(u.getByTestId('rp-chat-list')).toHaveTextContent('阿岚', { exact: false }));
      await waitFor(() => expect(onChange).not.toBeNull());
      act(() => onChange!('background'));
      act(() => fail(new Error('connection lost')));
      expect(await u.findByTestId('rp-chat-error')).toHaveTextContent(INTERRUPTED_TEXT, { exact: false });
      expect(u.getByTestId('rp-resume')).toBeTruthy();
    } finally {
      spy.mockRestore();
    }
  });

  it('番外：停下之后已经写出来的留着，「接着写」为主、「从头重写」为次', async () => {
    const u = setupRoleplay({ wrapFetch: cutFirstWrite });
    await startStory(u);
    expect(await u.findByText('这一段没写完')).toBeTruthy();
    expect(u.getByTestId('rp-story-list')).toHaveTextContent('阿岚抬起眼', { exact: false });
    expect(u.getByTestId('rp-retry')).toHaveTextContent('从头重写');
    fireEvent.press(u.getByTestId('rp-resume'));
    await waitFor(() => expect(u.getByTestId('rp-story-list')).toHaveTextContent('阿岚抬起眼：“坐。”', { exact: false }));
  });
});
