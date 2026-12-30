/**
 * 阅读页里的「入戏」端到端（假网络）：底栏「AI」→ 问书顶栏的入口、人物卡入口、整个入戏过程不外发未读内容。
 */
import { configure, fireEvent, waitFor } from '@testing-library/react-native';

import { sanitizeAiConfig, saveAiConfig } from '../../lib/ai/config';
import { CODEX_PROMPT_VERSION, __resetCodexLocks } from '../../lib/ai/ensureCodex';
import { InMemoryBookRepository } from '../../lib/import/repository';
import { resetStreamState } from '../../lib/roleplay/engine';
import { createMemoryRoleplayStore } from '../../lib/roleplay/store';
import { dossierReply } from '../../lib/roleplay/testing/fixtures';
import { InMemorySettingsGateway } from '../../lib/settings/store';
import { AiConfigProvider } from '../../settings/AiConfigContext';
import { FakeFileGateway, seedReader } from '../../test-utils/fakes';
import { renderWithSettings } from '../../test-utils/render';
import { ReaderScreen } from '../ReaderScreen';

jest.mock('expo-battery', () => ({
  getBatteryLevelAsync: jest.fn(() => Promise.resolve(0.9)),
  addBatteryLevelListener: jest.fn(() => ({ remove: jest.fn() })),
}));
// 流式在真机上走 expo/fetch；测试里让它落到同一个被打桩的 global.fetch。
jest.mock('expo/fetch', () => ({
  fetch: (...args: unknown[]) => (global.fetch as unknown as (...a: unknown[]) => unknown)(...args),
}));

configure({ asyncUtilTimeout: 8000 });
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
function fakeAi() {
  const bodies: Body[] = [];
  const fetchMock = jest.fn(async (_url: unknown, init: RequestInit) => {
    const body = JSON.parse(init.body as string) as Body;
    bodies.push(body);
    const sys = body.messages[0]?.content ?? '';
    if (body.stream) {
      const answer = sys.includes('墨大夫') ? '墨大夫捻着胡须：“来了。”' : '好。';
      const sse =
        `data: ${JSON.stringify({ choices: [{ delta: { content: answer } }] })}\n\n` +
        `data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }] })}\n\ndata: [DONE]\n\n`;
      return { ok: true, status: 200, text: async () => sse } as unknown as Response;
    }
    let content = '{}';
    if (sys.includes('写一份人物小传')) content = dossierReply(sys.includes('人物「墨大夫」') ? '墨大夫' : '韩立');
    else if (sys.includes('"cards"')) content = '{"summary":"师徒说了话","cards":[{"title":"韩立奉茶","desc":"茶是凉的"}]}';
    else if (sys.includes('摘要助手')) content = '本章梗概';
    return { ok: true, status: 200, json: async () => ({ choices: [{ message: { content }, finish_reason: 'stop' }] }) } as unknown as Response;
  });
  return { fetchMock, bodies };
}

async function aiGateway(over: Record<string, unknown> = {}) {
  const gw = new InMemorySettingsGateway();
  await saveAiConfig(gw, sanitizeAiConfig({ enabled: true, apiKey: 'sk-test', model: 'deepseek-chat', consentAt: 1, ...over }));
  return gw;
}

function tapSurface(surface: Parameters<typeof fireEvent>[0]) {
  fireEvent(surface, 'touchStart', { nativeEvent: { touches: [{ pageX: 50, pageY: 300 }] } });
  fireEvent(surface, 'touchEnd', { nativeEvent: { changedTouches: [{ pageX: 50, pageY: 300 }] } });
}

async function mount(bookId: string, gateway: InMemorySettingsGateway) {
  const repo = new InMemoryBookRepository();
  const fs = new FakeFileGateway();
  await seedReader(repo, fs, { bookId, chapters: CHAPTERS, progressChapterIndex: 2 });
  // 图鉴：读完前两章整理出来的两个人，外加一个还没读到的（绝不能出现在选角色里）
  await repo.putCodex({
    bookId,
    coveredUptoIdx: 1,
    model: 'deepseek-chat',
    promptVersion: CODEX_PROMPT_VERSION,
    updatedAt: 1,
    json: JSON.stringify({
      characters: [
        { name: '韩立', aliases: [], identity: [{ text: '七玄门弟子', idx: 0 }], groups: [], firstChapterIdx: 0, events: [{ text: '拜入七玄门', idx: 0 }] },
        { name: '墨大夫', aliases: [], identity: [{ text: '大夫', idx: 1 }], groups: [], firstChapterIdx: 1, events: [] },
        { name: '未读之人', aliases: [], identity: [{ text: 'x', idx: 3 }], groups: [], firstChapterIdx: 3, events: [] },
      ],
      terms: [],
      relations: [{ from: '墨大夫', to: '韩立', kind: '师徒', idx: 1 }],
    }),
  });
  const store = createMemoryRoleplayStore();
  const utils = renderWithSettings(
    <AiConfigProvider gateway={gateway}>
      <ReaderScreen repo={repo} fs={fs} bookId={bookId} onBack={() => {}} roleplayStore={store} />
    </AiConfigProvider>,
  );
  await utils.findByText(/内容三还没读到这里/); // 打开即在第三章（idx 2）
  tapSurface(utils.getByTestId('reader-surface'));
  return { ...utils, repo, store };
}

/** 底栏「AI」→ 问书面板顶栏「入戏」。 */
async function openRoleplay(u: Awaited<ReturnType<typeof mount>>) {
  // 工具栏收起的那 0.19 秒里按钮还留在树里，但整条 pointerEvents=None——点不响。
  // 只看按钮在不在会踩这个窗口（CI 上时快时慢），所以连「能不能点」一起看。
  const bar = u.queryByTestId('reader-bottombar');
  const usable = u.queryByTestId('reader-bar-ai') !== null && bar?.props.pointerEvents !== 'none';
  if (!usable) tapSurface(u.getByTestId('reader-surface'));
  fireEvent.press(await u.findByTestId('reader-bar-ai'));
  fireEvent.press(await u.findByTestId('ai-open-roleplay'));
}

describe('ReaderScreen · 入戏', () => {
  const originalFetch = global.fetch;
  beforeEach(() => {
    __resetCodexLocks();
    resetStreamState();
  });
  afterEach(() => {
    global.fetch = originalFetch;
  });

  it('底栏功能行仍是 5 个（入戏不另占一格），入戏在「AI」点开的问书面板顶栏；点了先关问书再开入戏', async () => {
    global.fetch = fakeAi().fetchMock as unknown as typeof fetch;
    const u = await mount('bar1', await aiGateway());
    const bar = await u.findByTestId('reader-bottombar');
    expect(bar).toHaveTextContent(/目录书签AI图鉴排版$/);
    expect(bar).not.toHaveTextContent(/入戏/);

    fireEvent.press(u.getByTestId('reader-bar-ai'));
    expect(await u.findByTestId('ai-panel')).toBeTruthy();
    fireEvent.press(u.getByTestId('ai-open-roleplay'));
    expect(await u.findByTestId('rp-modal')).toBeTruthy();
    expect(u.queryByTestId('ai-panel')).toBeNull(); // 两个弹窗不同时可见
  });

  it('对话和番外走一遍：发往模型的所有请求里都没有未读章节的字，也没有当前章还没读到的正文', async () => {
    const { fetchMock, bodies } = fakeAi();
    global.fetch = fetchMock as unknown as typeof fetch;
    const u = await mount('rp1', await aiGateway());

    await openRoleplay(u);
    expect(await u.findByTestId('rp-scope')).toHaveTextContent('读到 第三章 下山', { exact: false });
    expect(fetchMock).not.toHaveBeenCalled(); // 打开入戏不发请求
    // 「读到过的最远的地方」不在这里记：刚打开书 / 跳过来的位置要待够一阵才算（furthest.ts，单测在 progress.test）

    // 对话：选角色时看不到还没读到的人
    fireEvent.press(u.getByTestId('rp-entry-chat'));
    fireEvent.press(await u.findByTestId('rp-target-chip-墨大夫'));
    expect(u.queryByTestId('rp-target-chip-未读之人')).toBeNull();
    expect(u.getByTestId('rp-persona-chip-韩立').props.accessibilityState.selected).toBe(true);
    fireEvent.press(u.getByTestId('rp-start'));
    fireEvent.changeText(await u.findByTestId('rp-chat-input'), '师父，弟子来了');
    fireEvent.press(u.getByTestId('rp-send'));
    await waitFor(() => expect(u.getByTestId('rp-chat-list')).toHaveTextContent('墨大夫捻着胡须：“来了。”', { exact: false }));

    // 立传用的是读过的原文
    const dossierCall = bodies.find((b) => b.messages[0].content.includes('人物「墨大夫」'));
    expect(dossierCall!.messages.map((m) => m.content).join('\n')).toContain('墨大夫收韩立为徒');

    // 番外：由头 → 正文 → 行动卡
    fireEvent.press(u.getByTestId('nav-back'));
    fireEvent.press(await u.findByTestId('rp-entry-story'));
    fireEvent.press(await u.findByTestId('rp-target-chip-墨大夫'));
    fireEvent.changeText(u.getByTestId('rp-premise'), '药庐，夜里');
    fireEvent.press(u.getByTestId('rp-start'));
    await waitFor(() => expect(u.getByTestId('rp-story-list')).toHaveTextContent('墨大夫捻着胡须', { exact: false }));
    expect(await u.findByTestId('rp-card-0')).toHaveTextContent('韩立奉茶', { exact: false });

    // 红线
    expect(bodies.length).toBeGreaterThanOrEqual(5);
    const everything = JSON.stringify(bodies);
    expect(everything).not.toContain(UNREAD);
    expect(everything).not.toContain('墨大夫的真面目');
    expect(everything).not.toContain('内容三还没读到这里');
    expect(everything).not.toContain('未读之人');
  });

  it('人物卡上的「和 TA 入戏」：关掉图鉴，落在新开一档，这个人已经选成对方', async () => {
    const { fetchMock } = fakeAi();
    global.fetch = fetchMock as unknown as typeof fetch;
    const u = await mount('rp2', await aiGateway());

    fireEvent.press(await u.findByText('图鉴'));
    fireEvent.press(await u.findByTestId('codex-character-墨大夫'));
    fireEvent.press(await u.findByTestId('codex-roleplay'));

    expect(await u.findByTestId('rp-new')).toBeTruthy();
    expect(u.queryByTestId('codex-modal')).toBeNull(); // 两个弹窗不同时可见
    expect((await u.findByTestId('rp-target-chip-墨大夫')).props.accessibilityState.selected).toBe(true);
    expect(u.getByTestId('rp-start').props.accessibilityState.disabled).toBe(false);

    // 从这里返回是入戏的首页；关掉之后从底栏再进，不再带着预选
    fireEvent.press(u.getByTestId('nav-back'));
    fireEvent.press(await u.findByTestId('rp-close'));
    // 等消失用 not.toBeOnTheScreen()，别写 toBeNull()：东西还在时 jest 会把整棵树打印一遍（几秒、同步），堵住定时器。见 docs/reports/2026-12-30-roleplay-layers-flake.md
    await waitFor(() => expect(u.queryByTestId('rp-modal')).not.toBeOnTheScreen());
    await openRoleplay(u);
    expect(await u.findByTestId('rp-home')).toBeTruthy();
  });

  it('没同意外发之前，从底栏进入戏不发任何请求', async () => {
    const fetchMock = jest.fn(() => new Promise(() => {}));
    global.fetch = fetchMock as unknown as typeof fetch;
    const u = await mount('rp3', await aiGateway({ consentAt: null }));
    await openRoleplay(u);
    expect(await u.findByTestId('rp-consent-gate')).toBeTruthy();
    expect(u.queryByTestId('rp-entry-chat')).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
