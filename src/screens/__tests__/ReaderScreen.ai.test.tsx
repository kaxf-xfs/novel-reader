/**
 * 阅读页里的 AI 端到端（假网络）：问书不外发未读内容、出处跳转与回位、图鉴即开即看、人物卡问 AI。
 */
import { configure, fireEvent, waitFor } from '@testing-library/react-native';

import { InMemoryChatStore } from '../../lib/ai/chatThread';
import { sanitizeAiConfig, saveAiConfig } from '../../lib/ai/config';
import { CODEX_PROMPT_VERSION, __resetCodexLocks } from '../../lib/ai/ensureCodex';
import { InMemoryBookRepository } from '../../lib/import/repository';
import { InMemorySettingsGateway } from '../../lib/settings/store';
import { AiConfigProvider } from '../../settings/AiConfigContext';
import { FakeFileGateway, seedReader } from '../../test-utils/fakes';
import { renderWithSettings } from '../../test-utils/render';
import { ReaderScreen } from '../ReaderScreen';

jest.mock('expo-battery', () => ({
  getBatteryLevelAsync: jest.fn(() => Promise.resolve(0.9)),
  addBatteryLevelListener: jest.fn(() => ({ remove: jest.fn() })),
}));
// 流式回答在真机上走 expo/fetch；测试里让它落到同一个被打桩的 global.fetch。
jest.mock('expo/fetch', () => ({
  fetch: (...args: unknown[]) => (global.fetch as unknown as (...a: unknown[]) => unknown)(...args),
}));

// 默认 1 秒的异步等待在忙的机器上会误报。
configure({ asyncUtilTimeout: 8000 });
// 全量并发、机器又忙的时候，这个文件里一条用例可能要几十秒（实测过 30 秒超时的误报）。
jest.setTimeout(90_000);

const UNREAD = 'UNREAD_SPOILER_MARKER';
const CHAPTERS = [
  { title: '第一章 入门', body: '韩立拜入七玄门。' },
  { title: '第二章 学医', body: '墨大夫收韩立为徒。' },
  { title: '第三章 下山', body: '内容三还没读到这里。' },
  { title: '第四章 真相', body: `${UNREAD} 墨大夫的真面目。` },
];

type Body = { stream?: boolean; messages: { role: string; content: string }[] };

/** 按请求类型路由的假 AI 服务；记录所有请求体。 */
function fakeAi(answer: string) {
  const bodies: Body[] = [];
  const fetchMock = jest.fn(async (_url: unknown, init: RequestInit) => {
    const body = JSON.parse(init.body as string) as Body;
    bodies.push(body);
    const sys = body.messages[0]?.content ?? '';
    if (body.stream) {
      const sse =
        `data: ${JSON.stringify({ choices: [{ delta: { content: answer } }] })}\n\n` +
        `data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }] })}\n\ndata: [DONE]\n\n`;
      return { ok: true, status: 200, text: async () => sse } as unknown as Response;
    }
    const content = sys.includes('提取用于检索的关键词') ? '墨大夫, 韩立' : sys.includes('摘要助手') ? '本章梗概' : '{}';
    return { ok: true, status: 200, json: async () => ({ choices: [{ message: { content }, finish_reason: 'stop' }] }) } as unknown as Response;
  });
  return { fetchMock, bodies };
}

async function readyAiGateway(over: Record<string, unknown> = {}) {
  const gw = new InMemorySettingsGateway();
  await saveAiConfig(gw, sanitizeAiConfig({ enabled: true, apiKey: 'sk-test', model: 'deepseek-chat', consentAt: 1, ...over }));
  return gw;
}

function tapSurface(surface: Parameters<typeof fireEvent>[0]) {
  fireEvent(surface, 'touchStart', { nativeEvent: { touches: [{ pageX: 50, pageY: 300 }] } });
  fireEvent(surface, 'touchEnd', { nativeEvent: { changedTouches: [{ pageX: 50, pageY: 300 }] } });
}

async function mount(bookId: string, aiGateway: InMemorySettingsGateway, repo = new InMemoryBookRepository()) {
  const fs = new FakeFileGateway();
  await seedReader(repo, fs, { bookId, chapters: CHAPTERS, progressChapterIndex: 2 });
  const utils = renderWithSettings(
    <AiConfigProvider gateway={aiGateway}>
      <ReaderScreen repo={repo} fs={fs} bookId={bookId} onBack={() => {}} chatStore={new InMemoryChatStore()} />
    </AiConfigProvider>,
  );
  await utils.findByText(/内容三还没读到这里/); // 打开即在第三章（idx 2）
  tapSurface(utils.getByTestId('reader-surface'));
  return { ...utils, repo };
}

describe('ReaderScreen · AI', () => {
  const originalFetch = global.fetch;
  beforeEach(() => __resetCodexLocks());
  afterEach(() => {
    global.fetch = originalFetch;
  });

  it('asking sends only what has been read, streams the answer, and offers the source chapter', async () => {
    const { fetchMock, bodies } = fakeAi('墨大夫是韩立的师父〔2〕。');
    global.fetch = fetchMock as unknown as typeof fetch;
    const u = await mount('ask1', await readyAiGateway());

    fireEvent.press(await u.findByText('AI'));
    expect(await u.findByTestId('ai-scope')).toHaveTextContent('读到 第三章 下山', { exact: false });
    expect(fetchMock).not.toHaveBeenCalled(); // 打开面板不发请求

    fireEvent.changeText(await u.findByTestId('ai-ask-input'), '墨大夫是谁？');
    fireEvent.press(u.getByTestId('ai-submit'));

    expect((await u.findAllByTestId(/^ai-answer-/))[0]).toHaveTextContent('墨大夫是韩立的师父', { exact: false });
    expect(await u.findByTestId('ai-cite-1')).toHaveTextContent('第二章 学医', { exact: false });

    // 最终回答走流式；带着已读原文作依据
    const answerCall = bodies.find((b) => b.stream);
    expect(answerCall).toBeTruthy();
    const sent = answerCall!.messages.map((m) => m.content).join('\n');
    expect(sent).toContain('墨大夫收韩立为徒'); // 第二章（已读）的原文被检索到
    expect(sent).toContain('【问题】墨大夫是谁？');

    // 红线：任何一个请求里都没有未读章的内容，也没有当前章还没读到的正文
    const everything = JSON.stringify(bodies);
    expect(everything).not.toContain(UNREAD);
    expect(everything).not.toContain('墨大夫的真面目');
    expect(everything).not.toContain('内容三还没读到这里');
  });

  it('tapping a source jumps there and leaves a way back; leaving without deciding restores the real position', async () => {
    const { fetchMock } = fakeAi('他在七玄门入门〔1〕。');
    global.fetch = fetchMock as unknown as typeof fetch;
    const u = await mount('cite1', await readyAiGateway());

    fireEvent.press(await u.findByText('AI'));
    fireEvent.changeText(await u.findByTestId('ai-ask-input'), '韩立在哪入门？');
    fireEvent.press(u.getByTestId('ai-submit'));
    fireEvent.press(await u.findByTestId('ai-cite-0'));

    // 面板关掉、落在第一章、出现「回去」胶囊
    // 等消失用 not.toBeOnTheScreen()，别写 toBeNull()：东西还在时 jest 会把整棵树打印一遍（几秒、同步），堵住定时器。见 docs/reports/2026-12-30-roleplay-layers-flake.md
    await waitFor(() => expect(u.queryByTestId('ai-panel')).not.toBeOnTheScreen());
    expect(await u.findByText(/韩立拜入七玄门/)).toBeTruthy();
    expect(await u.findByTestId('reader-return')).toHaveTextContent('回到刚才读的位置', { exact: false });
    await waitFor(async () => expect((await u.repo.getProgress('cite1'))?.chapterIndex).toBe(0));

    // 回去
    fireEvent.press(u.getByTestId('reader-return'));
    expect(await u.findByText(/内容三还没读到这里/)).toBeTruthy();
    await waitFor(() => expect(u.queryByTestId('reader-return-pill')).not.toBeOnTheScreen());
    await waitFor(async () => expect((await u.repo.getProgress('cite1'))?.chapterIndex).toBe(2));

    // 再跳一次，这回不点「回去」直接退出：进度不能停在第一章
    // （点开面板时工具栏已经收起：再点一下正文把它叫出来）
    tapSurface(u.getByTestId('reader-surface'));
    fireEvent.press(await u.findByText('AI'));
    fireEvent.press(await u.findByTestId('ai-cite-0'));
    expect(await u.findByTestId('reader-return')).toBeTruthy();
    await waitFor(async () => expect((await u.repo.getProgress('cite1'))?.chapterIndex).toBe(0));
    u.unmount();
    await waitFor(async () => expect((await u.repo.getProgress('cite1'))?.chapterIndex).toBe(2));
  });

  it('「留在这」 keeps the jumped-to position as the real progress', async () => {
    const { fetchMock } = fakeAi('见〔1〕。');
    global.fetch = fetchMock as unknown as typeof fetch;
    const u = await mount('cite2', await readyAiGateway());
    fireEvent.press(await u.findByText('AI'));
    fireEvent.changeText(await u.findByTestId('ai-ask-input'), '问');
    fireEvent.press(u.getByTestId('ai-submit'));
    fireEvent.press(await u.findByTestId('ai-cite-0'));
    fireEvent.press(await u.findByTestId('reader-return-dismiss'));
    await waitFor(() => expect(u.queryByTestId('reader-return-pill')).not.toBeOnTheScreen());
    u.unmount();
    expect((await u.repo.getProgress('cite2'))?.chapterIndex).toBe(0);
  });

  it('the codex shows the cached entries instantly, before any network reply', async () => {
    const repo = new InMemoryBookRepository();
    await repo.putCodex({
      bookId: 'codex1',
      coveredUptoIdx: 1,
      model: 'deepseek-chat',
      promptVersion: CODEX_PROMPT_VERSION,
      updatedAt: 1,
      json: JSON.stringify({
        characters: [
          { name: '韩立', aliases: [], identity: [{ text: '七玄门弟子', idx: 0 }], groups: [], firstChapterIdx: 0, events: [] },
          { name: '墨大夫', aliases: [], identity: [{ text: '大夫', idx: 1 }], groups: [], firstChapterIdx: 1, events: [] },
          // 读者还没读到的人物（idx 3 > cutoff 1）：绝不能显示
          { name: '未读之人', aliases: [], identity: [{ text: 'x', idx: 3 }], groups: [], firstChapterIdx: 3, events: [] },
        ],
        terms: [],
        relations: [{ from: '墨大夫', to: '韩立', kind: '师徒', idx: 1 }],
      }),
    });
    const fetchMock = jest.fn(() => new Promise(() => {})); // 网络永远不回
    global.fetch = fetchMock as unknown as typeof fetch;
    const u = await mount('codex1', await readyAiGateway(), repo);

    fireEvent.press(await u.findByText('图鉴'));
    expect(await u.findByTestId('codex-character-韩立')).toBeTruthy();
    expect(u.getByTestId('codex-character-墨大夫')).toBeTruthy();
    expect(u.queryByTestId('codex-character-未读之人')).toBeNull();
    expect(u.queryByTestId('codex-loading')).toBeNull();
  });

  it('「问 AI」 on a character card closes the codex, opens the chat and asks about that character', async () => {
    const repo = new InMemoryBookRepository();
    await repo.putCodex({
      bookId: 'codex2',
      coveredUptoIdx: 1,
      model: 'deepseek-chat',
      promptVersion: CODEX_PROMPT_VERSION,
      updatedAt: 1,
      json: JSON.stringify({
        characters: [
          { name: '墨大夫', aliases: [], identity: [{ text: '大夫', idx: 1 }], groups: [], firstChapterIdx: 1, events: [], bio: [{ text: '七玄门的大夫。', idx: 1 }], bioHash: 'x' },
        ],
        terms: [],
        relations: [],
      }),
    });
    const { fetchMock, bodies } = fakeAi('他是七玄门的大夫。');
    global.fetch = fetchMock as unknown as typeof fetch;
    const u = await mount('codex2', await readyAiGateway(), repo);

    fireEvent.press(await u.findByText('图鉴'));
    fireEvent.press(await u.findByTestId('codex-character-墨大夫'));
    fireEvent.press(await u.findByTestId('codex-ask-about'));

    expect(await u.findByTestId('ai-panel')).toBeTruthy();
    expect(u.queryByTestId('codex-modal')).toBeNull(); // 两个弹窗不同时可见
    expect((await u.findAllByTestId(/^ai-answer-/))[0]).toHaveTextContent('他是七玄门的大夫。');
    const answerCall = bodies.find((b) => b.stream);
    expect(answerCall!.messages[answerCall!.messages.length - 1].content).toContain('【问题】墨大夫是谁？');
  });

  it('nothing is sent before consent, from either entry', async () => {
    const fetchMock = jest.fn(() => new Promise(() => {}));
    global.fetch = fetchMock as unknown as typeof fetch;
    const u = await mount('gate1', await readyAiGateway({ consentAt: null, autoSummarize: true }));
    fireEvent.press(await u.findByText('AI'));
    expect(await u.findByTestId('ai-consent-gate')).toBeTruthy();
    expect(u.queryByTestId('ai-ask-input')).toBeNull();
    fireEvent.press(u.getByTestId('ai-close'));
    await waitFor(() => expect(u.queryByTestId('ai-panel')).not.toBeOnTheScreen());
    tapSurface(u.getByTestId('reader-surface')); // 工具栏在点开面板时收起了，再叫出来
    fireEvent.press(await u.findByText('图鉴'));
    expect(await u.findByTestId('codex-consent-gate')).toBeTruthy();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
