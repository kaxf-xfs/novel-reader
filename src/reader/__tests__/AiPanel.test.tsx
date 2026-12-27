/** AiPanel + useAiChat：一条持续的问书对话（流式、追问、出处、停止/重试、持久化）。 */
import { act, configure, fireEvent, waitFor } from '@testing-library/react-native';

import { AiError } from '../../lib/ai/client';
import { InMemoryChatStore, type ChatStore } from '../../lib/ai/chatThread';
import { SettingsProvider } from '../../settings/SettingsContext';
import { renderWithSettings } from '../../test-utils/render';
import { AiPanel, type AiPanelProps, type AiSuggestion } from '../AiPanel';
import { useAiChat, type AiChatRunParams, type AiChatRunResult } from '../useAiChat';

// 默认 1 秒的异步等待在忙的机器上会误报（回答其实出来了，只是渲染排队超过 1 秒）。
configure({ asyncUtilTimeout: 8000 });
// 全量并发、机器又忙的时候，这个文件里一条用例可能要几十秒（实测过 30 秒超时的误报）。
jest.setTimeout(90_000);

const SUGGESTIONS: AiSuggestion[] = [
  { label: '前情提要', text: '前情提要', kind: 'recap' },
  { label: '韩立是谁？', text: '韩立是谁？到目前为止做过哪些事？', kind: 'ask' },
];

type Run = (p: AiChatRunParams) => Promise<AiChatRunResult>;

function Harness({ run, store, panel = {} }: { run: Run; store: ChatStore; panel?: Partial<AiPanelProps> }) {
  const chat = useAiChat({ store, bookId: 'b1', getChapterIdx: () => 5, run });
  return (
    <AiPanel
      visible
      onClose={() => {}}
      configured
      consented
      onOpenSettings={() => {}}
      onConsent={() => {}}
      chat={chat}
      scopeLabel="第六章 夜袭"
      suggestions={SUGGESTIONS}
      currentChapterIdx={5}
      chapterTitleOf={(i) => `第${i + 1}章 标题${i + 1}`}
      {...panel}
    />
  );
}

const setup = (run: Run, panel?: Partial<AiPanelProps>, store: ChatStore = new InMemoryChatStore()) => ({
  store,
  ...renderWithSettings(<Harness run={run} store={store} panel={panel} />),
});

/** 可手动放行/拒绝的 run：测试自己控制「回答什么时候来」。 */
function deferredRun() {
  const calls: AiChatRunParams[] = [];
  const settle: { resolve: (r: AiChatRunResult) => void; reject: (e: unknown) => void }[] = [];
  const run = jest.fn((p: AiChatRunParams) => {
    calls.push(p);
    return new Promise<AiChatRunResult>((resolve, reject) => {
      settle.push({ resolve, reject });
      p.signal.addEventListener('abort', () => reject(new AiError('cancelled', 'x')));
    });
  });
  return { run, calls, settle };
}

async function ask(utils: ReturnType<typeof setup>, text: string) {
  fireEvent.changeText(await utils.findByTestId('ai-ask-input'), text);
  fireEvent.press(utils.getByTestId('ai-submit'));
}

describe('AiPanel gates', () => {
  const run: Run = async () => ({ text: '答' });

  it('shows the config gate (and nothing else) when not configured', async () => {
    const onOpenSettings = jest.fn();
    const u = setup(run, { configured: false, onOpenSettings });
    fireEvent.press(await u.findByTestId('ai-open-settings'));
    expect(onOpenSettings).toHaveBeenCalled();
    expect(u.queryByTestId('ai-ask-input')).toBeNull();
    expect(u.queryByTestId('ai-scope')).toBeNull();
  });

  it('shows the consent gate when configured but not consented', async () => {
    const onConsent = jest.fn();
    const u = setup(run, { consented: false, onConsent });
    expect(await u.findByTestId('ai-consent-gate')).toHaveTextContent('还没读到的内容不会被发送', { exact: false });
    fireEvent.press(u.getByTestId('ai-consent'));
    expect(onConsent).toHaveBeenCalled();
    expect(u.queryByTestId('ai-ask-input')).toBeNull();
  });

  it('keeps settings + close reachable from the header once configured', async () => {
    const onOpenSettings = jest.fn();
    const onClose = jest.fn();
    const u = setup(run, { onOpenSettings, onClose });
    fireEvent.press(await u.findByTestId('ai-open-settings-top'));
    fireEvent.press(u.getByTestId('ai-close'));
    fireEvent.press(u.getByTestId('ai-backdrop'));
    expect(onOpenSettings).toHaveBeenCalledTimes(1);
    expect(onClose).toHaveBeenCalledTimes(2);
  });

  it('states the spoiler scope with the chapter being read', async () => {
    const u = setup(run);
    expect(await u.findByTestId('ai-scope')).toHaveTextContent('只参考读过的内容 · 读到 第六章 夜袭');
  });
});

describe('AiPanel conversation', () => {
  it('opening the panel sends nothing; the empty state offers suggestions', async () => {
    const d = deferredRun();
    const u = setup(d.run);
    expect(await u.findByTestId('ai-empty')).toBeTruthy();
    expect(u.getByTestId('ai-suggestion-0')).toHaveTextContent('前情提要', { exact: false });
    expect(d.run).not.toHaveBeenCalled();
  });

  it('tapping a suggestion sends it with its kind', async () => {
    const d = deferredRun();
    const u = setup(d.run);
    fireEvent.press(await u.findByTestId('ai-suggestion-0'));
    await waitFor(() => expect(d.calls).toHaveLength(1));
    expect(d.calls[0]).toMatchObject({ kind: 'recap', question: '前情提要', history: [] });
  });

  it('asks, shows progress stages, streams the answer in, then settles', async () => {
    const d = deferredRun();
    const u = setup(d.run);
    await ask(u, '  墨大夫是谁？ ');
    await waitFor(() => expect(d.calls).toHaveLength(1));
    expect(d.calls[0]).toMatchObject({ kind: 'ask', question: '墨大夫是谁？' });
    expect(u.getByTestId('ai-ask-input').props.value).toBe(''); // 发出后清空输入
    expect(u.getByText('墨大夫是谁？')).toBeTruthy(); // 问题气泡
    expect(u.getByTestId('ai-stage')).toHaveTextContent('准备中');
    expect(u.queryByTestId('ai-submit')).toBeNull(); // 生成中发送键换成停止键
    expect(u.getByTestId('ai-cancel')).toBeTruthy();

    act(() => d.calls[0].onStage({ kind: 'summarize', done: 3, total: 12 }));
    expect(u.getByTestId('ai-stage')).toHaveTextContent('正在回忆最近的剧情 3/12');
    act(() => d.calls[0].onStage({ kind: 'search' }));
    expect(u.getByTestId('ai-stage')).toHaveTextContent('正在翻找读过的内容');
    act(() => d.calls[0].onStage({ kind: 'think' }));
    expect(u.getByTestId('ai-stage')).toHaveTextContent('正在思考');

    act(() => {
      d.calls[0].onDelta('他是七玄门');
      d.calls[0].onDelta('的大夫');
    });
    expect((await u.findAllByTestId(/^ai-answer-/))[0]).toHaveTextContent('他是七玄门的大夫');
    expect(u.queryByTestId('ai-stage')).toBeNull(); // 有字之后不再显示阶段文案

    await act(async () => d.settle[0].resolve({ text: '他是七玄门的大夫，收韩立为徒。', coverage: 'full' }));
    expect(u.getAllByTestId(/^ai-answer-/)[0]).toHaveTextContent('他是七玄门的大夫，收韩立为徒。');
    expect(u.getByTestId('ai-submit')).toBeTruthy();
    expect(u.queryByTestId('ai-partial')).toBeNull();
  });

  it('a follow-up carries the previous turn as history', async () => {
    const d = deferredRun();
    const u = setup(d.run);
    await ask(u, '墨大夫是谁？');
    await waitFor(() => expect(d.calls).toHaveLength(1));
    await act(async () => d.settle[0].resolve({ text: '七玄门的大夫。' }));
    await ask(u, '那他后来呢？');
    await waitFor(() => expect(d.calls).toHaveLength(2));
    expect(d.calls[1].history).toEqual([{ question: '墨大夫是谁？', answer: '七玄门的大夫。' }]);
  });

  it('does not send empty input, and cannot send while an answer is in flight', async () => {
    const d = deferredRun();
    const u = setup(d.run);
    await ask(u, '   ');
    expect(d.run).not.toHaveBeenCalled();
    await ask(u, '一');
    await waitFor(() => expect(d.calls).toHaveLength(1));
    fireEvent(u.getByTestId('ai-ask-input'), 'submitEditing');
    fireEvent.changeText(u.getByTestId('ai-ask-input'), '二');
    fireEvent(u.getByTestId('ai-ask-input'), 'submitEditing');
    expect(d.run).toHaveBeenCalledTimes(1);
    expect(u.getByTestId('ai-ask-input').props.value).toBe('二'); // 草稿留着，等回答完再发
  });

  it('stop aborts the request, keeps what was already shown, and offers a retry that does not repeat the question', async () => {
    const d = deferredRun();
    const u = setup(d.run);
    await ask(u, '韩立的师父是谁？');
    await waitFor(() => expect(d.calls).toHaveLength(1));
    act(() => d.calls[0].onDelta('是墨'));
    await u.findAllByTestId(/^ai-answer-/);
    await act(async () => {
      fireEvent.press(u.getByTestId('ai-cancel'));
    });
    expect(d.calls[0].signal.aborted).toBe(true);
    expect(await u.findByText('已停止')).toBeTruthy();
    expect(u.getAllByTestId(/^ai-answer-/)[0]).toHaveTextContent('是墨');

    fireEvent.press(u.getByTestId('ai-retry'));
    await waitFor(() => expect(d.calls).toHaveLength(2));
    expect(d.calls[1]).toMatchObject({ kind: 'ask', question: '韩立的师父是谁？', history: [] });
    expect(u.getAllByText('韩立的师父是谁？')).toHaveLength(1);
  });

  it('shows a human error in the dedicated red-tinted card and retries', async () => {
    let n = 0;
    const run: Run = jest.fn(async () => {
      n += 1;
      if (n === 1) throw new AiError('insufficient-balance', 'HTTP 402 raw detail', 402);
      return { text: '这次好了' };
    });
    const u = setup(run);
    await ask(u, '问题');
    const err = await u.findByTestId('ai-error');
    expect(err).toHaveTextContent('AI 服务的账户余额不足，充值后再试。');
    expect(err).not.toHaveTextContent('402', { exact: false });
    expect(u.queryByTestId('ai-error-settings')).toBeNull();
    fireEvent.press(u.getByTestId('ai-retry'));
    expect((await u.findAllByTestId(/^ai-answer-/))[0]).toHaveTextContent('这次好了');
    expect(u.queryByTestId('ai-error')).toBeNull();
  });

  it('keeps the redacted diagnostic behind a collapsed 详情, persists it, and drops it on retry', async () => {
    let n = 0;
    const detail = 'HTTP 200 · 类型 text/html · 地址 https://x.example/chat/completions · 返回开头：<html>';
    const run: Run = jest.fn(async () => {
      n += 1;
      if (n === 1) throw new AiError('not-ai-endpoint', 'page', 200, detail);
      return { text: '好了' };
    });
    const store = new InMemoryChatStore();
    const u = setup(run, {}, store);
    await ask(u, '问题');
    const err = await u.findByTestId('ai-error');
    expect(err).toHaveTextContent('返回的是网页', { exact: false });
    expect(u.queryByTestId('ai-error-detail')).toBeNull(); // 默认收起
    expect(u.getByTestId('ai-error-settings')).toBeTruthy();
    fireEvent.press(u.getByTestId('ai-error-detail-toggle'));
    expect(u.getByTestId('ai-error-detail')).toHaveTextContent('text/html', { exact: false });
    await waitFor(async () => {
      const saved = await store.load('b1');
      expect(saved[saved.length - 1].errorDetail).toBe(detail);
    });
    fireEvent.press(u.getByTestId('ai-retry'));
    expect((await u.findAllByTestId(/^ai-answer-/))[0]).toHaveTextContent('好了');
    expect(u.queryByTestId('ai-error-detail-toggle')).toBeNull();
    await waitFor(async () => {
      const saved = await store.load('b1');
      expect(saved[saved.length - 1].errorDetail).toBeUndefined();
    });
  });

  it('errors only fixable in settings offer 去设置', async () => {
    const onOpenSettings = jest.fn();
    const run: Run = async () => {
      throw new AiError('auth', 'bad key', 401);
    };
    const u = setup(run, { onOpenSettings });
    await ask(u, '问题');
    expect(await u.findByTestId('ai-error')).toHaveTextContent('API Key 不对或已经失效', { exact: false });
    fireEvent.press(u.getByTestId('ai-error-settings'));
    expect(onOpenSettings).toHaveBeenCalled();
  });

  it('renders sources as tappable chapter chips and never shows an out-of-range one', async () => {
    const onOpenCitation = jest.fn();
    const run: Run = async () => ({ text: '他拜入七玄门〔2〕，后来的事〔99〕。\n- **墨大夫**收他为徒〔4〕' });
    const u = setup(run, { onOpenCitation });
    await ask(u, '问题');
    const chip = await u.findByTestId('ai-cite-1');
    expect(chip).toHaveTextContent('第2章 标题2', { exact: false });
    expect(u.getByTestId('ai-cite-3')).toBeTruthy();
    expect(u.queryByTestId('ai-cite-98')).toBeNull(); // 读者才读到第 6 章
    const answer = u.getAllByTestId(/^ai-answer-/)[0];
    expect(answer).not.toHaveTextContent('99', { exact: false });
    expect(answer).not.toHaveTextContent('**', { exact: false });
    fireEvent.press(chip);
    expect(onOpenCitation).toHaveBeenCalledWith(1);
  });

  it('partial coverage is disclosed with a one-tap "organize everything" that reports progress', async () => {
    const d = deferredRun();
    const u = setup(d.run);
    await ask(u, '问题');
    await waitFor(() => expect(d.calls).toHaveLength(1));
    await act(async () => d.settle[0].resolve({ text: '回答', coverage: 'partial', missingChapters: 480 }));
    expect(await u.findByTestId('ai-partial')).toHaveTextContent('还有 480 章读过的内容没整理', { exact: false });

    fireEvent.press(u.getByTestId('ai-backfill'));
    await waitFor(() => expect(d.calls).toHaveLength(2));
    expect(d.calls[1]).toMatchObject({ kind: 'backfill' });
    act(() => d.calls[1].onStage({ kind: 'summarize', done: 40, total: 480 }));
    expect(u.getByTestId('ai-stage')).toHaveTextContent('正在整理已读章节 40/480');
    await act(async () => d.settle[1].resolve({ text: '已整理完全部读过的章节。' }));
    expect(await u.findByText('已整理完全部读过的章节。')).toBeTruthy();
    expect(u.queryByTestId('ai-partial')).toBeNull(); // 不再挂着「没整理」的提示
  });

  it('clearing the conversation needs a confirmation', async () => {
    const run: Run = async () => ({ text: '回答' });
    const u = setup(run);
    await ask(u, '问题一');
    await u.findAllByTestId(/^ai-answer-/);
    expect(u.queryByTestId('ai-clear')).toBeNull(); // 只有一问一答时不摆清空入口
    await ask(u, '问题二');
    await waitFor(() => expect(u.getAllByTestId(/^ai-answer-/)).toHaveLength(2));
    fireEvent.press(u.getByTestId('ai-clear'));
    expect(u.getByText('问题一')).toBeTruthy(); // 还没清
    fireEvent.press(u.getByTestId('ai-clear-cancel'));
    fireEvent.press(u.getByTestId('ai-clear'));
    fireEvent.press(u.getByTestId('ai-clear-confirm'));
    expect(await u.findByTestId('ai-empty')).toBeTruthy();
    expect(await u.store.load('b1')).toEqual([]);
  });
});

describe('AiPanel persistence', () => {
  it('closing and reopening the panel keeps the conversation and the in-flight answer', async () => {
    const d = deferredRun();
    const store = new InMemoryChatStore();
    const u = setup(d.run, undefined, store);
    await ask(u, '问题');
    await waitFor(() => expect(d.calls).toHaveLength(1));

    u.rerender(
      <SettingsProvider gateway={u.gateway}>
        <Harness run={d.run} store={store} panel={{ visible: false }} />
      </SettingsProvider>,
    );
    expect(d.calls[0].signal.aborted).toBe(false); // 关面板不打断回答
    await act(async () => d.settle[0].resolve({ text: '关着的时候答完了' }));

    u.rerender(
      <SettingsProvider gateway={u.gateway}>
        <Harness run={d.run} store={store} />
      </SettingsProvider>,
    );
    expect((await u.findAllByTestId(/^ai-answer-/))[0]).toHaveTextContent('关着的时候答完了');
    expect(u.getByText('问题')).toBeTruthy();
  });

  it('restores the saved conversation for the book on a fresh mount, and aborts on unmount', async () => {
    const store = new InMemoryChatStore();
    const first = setup(async () => ({ text: '上次的回答' }), undefined, store);
    await ask(first, '上次的问题');
    await first.findAllByTestId(/^ai-answer-/);
    await waitFor(async () => expect(await store.load('b1')).toHaveLength(2));
    first.unmount();

    const d = deferredRun();
    const second = setup(d.run, undefined, store);
    expect(await second.findByText('上次的问题')).toBeTruthy();
    expect(second.getAllByTestId(/^ai-answer-/)[0]).toHaveTextContent('上次的回答');
    expect(d.run).not.toHaveBeenCalled(); // 恢复历史不发请求

    await ask(second, '新问题');
    await waitFor(() => expect(d.calls).toHaveLength(1));
    expect(d.calls[0].history).toEqual([{ question: '上次的问题', answer: '上次的回答' }]);
    second.unmount();
    expect(d.calls[0].signal.aborted).toBe(true); // 离开阅读页才中止
  });
});
