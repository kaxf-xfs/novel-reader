import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { Text } from 'react-native';

import { THEME_IDS } from '../../lib/settings/settings';
import { InMemorySettingsGateway } from '../../lib/settings/store';
import { resolveTheme } from '../../lib/settings/styles';
import { HOME_LAN_URL, sanitizeWriterConfig } from '../../lib/writer/config';
import { memoryCacheFactory } from '../../lib/writer/cache';
import { createFakeTransport } from '../../lib/writer/testing/fakeTransport';
import { MockBackend } from '../../lib/writer/testing/mockBackend';
import type { ActionOption } from '../../lib/writer/types';
import { SettingsProvider } from '../../settings/SettingsContext';
import { HomeTabs } from '../HomeTabs';
import type { Route } from '../Stack';
import { splitHeading } from '../story/parts';
import { SHELL, contrastRatio, paletteFromTheme } from '../theme';
import type { WriterServices } from '../WriterContext';
import { WriterRoot } from '../WriterRoot';

describe('配色：从 6 个阅读主题推出来的每一套都要看得清', () => {
  const palettes = [...THEME_IDS.map((id) => [id, paletteFromTheme(resolveTheme(id))] as const), ['shell', SHELL] as const];

  it.each(palettes)('%s：正文、标题在页面和卡片上对比度 ≥ 4.5', (_, p) => {
    for (const bg of [p.bg, p.surface, p.surfaceRaised, p.field]) {
      expect(contrastRatio(p.text, bg)).toBeGreaterThanOrEqual(4.5);
      expect(contrastRatio(p.heading, bg)).toBeGreaterThanOrEqual(4.5);
    }
  });

  it.each(palettes)('%s：主按钮上的字对比度 ≥ 4.5，次要文字 ≥ 3', (_, p) => {
    expect(contrastRatio(p.onAccent, p.accent)).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(p.muted, p.bg)).toBeGreaterThanOrEqual(3);
    expect(contrastRatio(p.muted, p.surface)).toBeGreaterThanOrEqual(3);
  });

  it.each(palettes)('%s：卡片描边、报错文字在底色上分得出来', (_, p) => {
    expect(contrastRatio(p.outline, p.bg)).toBeGreaterThanOrEqual(1.25);
    expect(contrastRatio(p.danger, p.dangerSoft)).toBeGreaterThanOrEqual(4);
    expect(contrastRatio(p.warn, p.surface)).toBeGreaterThanOrEqual(3.5);
  });

  it('深浅判断正确', () => {
    expect(paletteFromTheme(resolveTheme('dark')).dark).toBe(true);
    expect(paletteFromTheme(resolveTheme('black')).dark).toBe(true);
    expect(paletteFromTheme(resolveTheme('paper')).dark).toBe(false);
    expect(paletteFromTheme(resolveTheme('green')).dark).toBe(false);
  });
});

describe('章名的排法', () => {
  it('「第几回」提成小字，对仗的回目断成两行', () => {
    expect(splitHeading('第一回 · 清谈未尽玉莲酿，麈尾先拂林下春', 1)).toEqual({ eyebrow: '第一回', lines: ['清谈未尽玉莲酿', '麈尾先拂林下春'] });
    expect(splitHeading('第十二章 雨夜', 12)).toEqual({ eyebrow: '第十二章', lines: ['雨夜'] });
  });
  it('没有序号时用章号；只有序号时序号就是标题', () => {
    expect(splitHeading('席下论有情', 2)).toEqual({ eyebrow: '第 2 章', lines: ['席下论有情'] });
    expect(splitHeading('第6章', 6)).toEqual({ eyebrow: '', lines: ['第6章'] });
    expect(splitHeading('', 3)).toEqual({ eyebrow: '', lines: ['第 3 章'] });
  });
  it('不对仗的长标题不硬拆', () => {
    expect(splitHeading('第三回 她说，好', 3).lines).toEqual(['她说，好']);
  });
});

// ── 整个功能区走一遍 ───────────────────────────────────────────────────────

function setup(opts: { configured?: boolean; backend?: MockBackend } = {}) {
  const backend = opts.backend ?? new MockBackend({ stepMs: 0, chunkChars: 40 });
  if (!opts.backend) {
    backend.seedSession('n1', 'old', '存档 #1', 0, '2026-10-01T00:00:00Z');
    backend.seedSession('n1', 's1', '存档 #2', 1, '2026-12-01T00:00:00Z');
  }
  const configGateway = new InMemorySettingsGateway();
  if (opts.configured !== false) {
    void configGateway.write(JSON.stringify(sanitizeWriterConfig({ servers: [{ id: 'a', label: '家里（局域网）', url: 'http://10.0.0.1:3000' }] })));
  }
  const services: WriterServices = {
    transport: createFakeTransport(backend.handler),
    configGateway,
    memoryGateway: new InMemorySettingsGateway(),
    // 测试里手机「有网」：连不上时报的是「电脑没回应」
    checkInternet: async () => true,
    retryDelaysMs: [0, 0],
  };
  return { backend, services, configGateway };
}

function renderTabs(services: WriterServices) {
  return render(
    <SettingsProvider gateway={new InMemorySettingsGateway()}>
      <HomeTabs library={<Text>书架内容</Text>} services={services} />
    </SettingsProvider>,
  );
}

function renderRoute(services: WriterServices, route: Route) {
  return render(
    <SettingsProvider gateway={new InMemorySettingsGateway()}>
      <WriterRoot services={services} initialRoute={route} />
    </SettingsProvider>,
  );
}

const STORY: Route = { name: 'story', ctx: { novelId: 'n1', sessionId: 's1' }, novelName: '江山美人赋', sessionName: '存档 #2' };
const LONG = { timeout: 8000 };

describe('入口和连接', () => {
  it('不点「创作」就不碰网络；第一次点开时直接用预填的家里地址去连，不用先手填', async () => {
    const { backend, services } = setup({ configured: false });
    renderTabs(services);
    expect(screen.getByText('书架内容')).toBeTruthy();
    expect(backend.log).toHaveLength(0);
    fireEvent.press(screen.getByTestId('tab-writer'));
    expect(await screen.findByText('江山美人赋', {}, LONG)).toBeTruthy();
    expect(screen.queryByText('连接写作电脑')).toBeNull();
    expect(new Set(backend.log.map((r) => r.baseUrl))).toEqual(new Set([HOME_LAN_URL]));
  });

  it('填地址：乱填的给出原因；填对了自动连上并列出小说，配置落盘', async () => {
    const { services, configGateway } = setup({ configured: false });
    renderTabs(services);
    fireEvent.press(screen.getByTestId('tab-writer'));
    fireEvent.press(await screen.findByTestId('conn-pill', {}, LONG));
    expect(await screen.findByText(HOME_LAN_URL.replace('http://', ''), {}, LONG)).toBeTruthy();
    const input = await screen.findByTestId('server-input');
    fireEvent.changeText(input, 'ftp://nope');
    fireEvent.press(screen.getByTestId('server-add'));
    expect(await screen.findByText('地址要以 http:// 或 https:// 开头')).toBeTruthy();
    fireEvent.changeText(input, '10.0.0.1:3000');
    fireEvent.press(screen.getByTestId('server-add'));
    expect(await screen.findByText('10.0.0.1:3000', {}, LONG)).toBeTruthy();
    expect(await screen.findByText('江山美人赋', {}, LONG)).toBeTruthy();
    await waitFor(async () =>
      expect(JSON.parse((await configGateway.read()) ?? '{}').servers.map((s: { url: string }) => s.url)).toEqual([HOME_LAN_URL, 'http://10.0.0.1:3000']),
    );
  });

  it('电脑没开：首页说明原因并给出去连接设置的入口，不是一片空白', async () => {
    const { backend, services } = setup();
    backend.offline = true;
    renderTabs(services);
    fireEvent.press(screen.getByTestId('tab-writer'));
    // 手机网络是好的：说清楚是电脑那边没回应
    expect(await screen.findByText('电脑没回应', {}, LONG)).toBeTruthy();
    expect(screen.getByText(/手机网络是好的/)).toBeTruthy();
    expect(screen.getByText('打开连接设置')).toBeTruthy();
    expect(screen.getByText('没连上')).toBeTruthy();
  });
});

describe('从首页一路走到写完一章', () => {
  it('小说 → 存档 → 读章节 → 选卡确认 → 看着写出来 → 点头 → 新的行动卡', async () => {
    const { backend, services } = setup();
    renderTabs(services);
    fireEvent.press(screen.getByTestId('tab-writer'));
    fireEvent.press(await screen.findByTestId('novel-n1', {}, LONG));
    // 存档列表：新的在前
    fireEvent.press(await screen.findByTestId('save-s1', {}, LONG));

    // 故事页：上一章的正文和行动卡
    expect(await screen.findByText(/雨是后半夜落下来的/, {}, LONG)).toBeTruthy();
    const card = await screen.findByTestId('card-0', {}, LONG);
    // 点卡只是选中，不会直接开写
    fireEvent.press(card);
    expect(backend.log.some((r) => r.path === '/api/workflow')).toBe(false);
    fireEvent.press(await screen.findByTestId('card-0-go'));

    // 写完 → 待点头
    fireEvent.press(await screen.findByTestId('review-approve', {}, LONG));
    // 出卡 → 回到选择，章节进了列表
    await waitFor(() => expect(backend.session('n1', 's1').chapters).toHaveLength(2), LONG);
    expect(await screen.findByTestId('card-0', {}, LONG)).toBeTruthy();
    const sent = backend.log.find((r) => r.path === '/api/workflow')!.body as Record<string, unknown>;
    expect(String(sent.user_action_choice)).toMatch(/^1 夜探书房/);
    expect(sent.scene_continuity).toBe('continue');
  }, 30000);

  it('在卡上打开「可以收尾」：发出去的走向是 complete', async () => {
    const { backend, services } = setup();
    renderRoute(services, STORY);
    fireEvent.press(await screen.findByTestId('card-1', {}, LONG));
    fireEvent.press(await screen.findByTestId('card-1-end'));
    fireEvent.press(screen.getByTestId('card-1-go'));
    await waitFor(() => expect(backend.log.some((r) => r.path === '/api/workflow')).toBe(true), LONG);
    const sent = backend.log.find((r) => r.path === '/api/workflow')!.body as Record<string, unknown>;
    expect(sent.scene_continuity).toBe('complete');
    await screen.findByTestId('review-approve', {}, LONG);
  }, 20000);

  it('自己写一句：没写内容不能发；写了按自定义行动发出去', async () => {
    const { backend, services } = setup();
    renderRoute(services, STORY);
    fireEvent.press(await screen.findByTestId('alt-custom', {}, LONG));
    const submit = await screen.findByTestId('compose-submit');
    fireEvent.press(submit);
    expect(backend.log.some((r) => r.path === '/api/workflow')).toBe(false);
    fireEvent.changeText(screen.getByTestId('compose-input'), '让她先开口');
    fireEvent.press(submit);
    await waitFor(() => expect(backend.log.some((r) => r.path === '/api/workflow')).toBe(true), LONG);
    const sent = backend.log.find((r) => r.path === '/api/workflow')!.body as Record<string, unknown>;
    expect(sent.user_action_choice).toBe('0 【自定义】 自定义行动\n让她先开口');
    await screen.findByTestId('review-approve', {}, LONG);
  }, 20000);
});

describe('故事页的各种状态', () => {
  it('空存档：预设开头排在最前；点一个就收起成一行「已选：…」，开写按钮紧跟着露出来；点那一行重新展开换一个', async () => {
    const backend = new MockBackend({
      stepMs: 0,
      chunkChars: 40,
      presets: [
        { id: 'p1', label: '', content: '雨夜，她敲开了门。', sceneType: 'plot' },
        { id: 'p2', label: '茶铺', content: '清晨，沈策在城南的茶铺里等一个不会来的人。', sceneType: 'daily' },
        { id: 'p3', label: '', content: '大雪封山的第三天。', sceneType: 'plot' },
      ],
    });
    backend.seedSession('n1', 'old', '存档 #1', 0, '2026-10-01T00:00:00Z');
    const { services } = setup({ backend });
    renderRoute(services, { ...STORY, ctx: { novelId: 'n1', sessionId: 'old' }, sessionName: '存档 #1' } as Route);
    expect(await screen.findByText('挑一个开头', {}, LONG)).toBeTruthy();
    expect(screen.getByText('或者自己写一句')).toBeTruthy();
    expect(await screen.findByTestId('preset-2', {}, LONG)).toBeTruthy();
    expect(screen.queryByTestId('preset-go')).toBeNull();
    // 点一个：整个预设区收起成一行，写着选了哪个；开写按钮就在下面
    fireEvent.press(screen.getByTestId('preset-1'));
    expect(screen.queryByTestId('preset-0')).toBeNull();
    expect(screen.queryByTestId('preset-2')).toBeNull();
    expect(screen.getByTestId('preset-picked')).toBeTruthy();
    expect(screen.getByText('已选：茶铺')).toBeTruthy();
    expect(screen.getByText('清晨，沈策在城南的茶铺里等一个不会来的人。')).toBeTruthy();
    expect(screen.getByTestId('preset-go')).toBeTruthy();
    // 点「已选」那一行：重新展开，刚才选的那个标着选中；换一个又收起
    fireEvent.press(screen.getByTestId('preset-picked'));
    expect(screen.getByTestId('preset-1').props.accessibilityState).toMatchObject({ selected: true });
    expect(screen.queryByTestId('preset-go')).toBeNull();
    fireEvent.press(screen.getByTestId('preset-0'));
    expect(screen.queryByTestId('preset-1')).toBeNull();
    expect(screen.getByText('已选：雨夜，她敲开了门。')).toBeTruthy();
    fireEvent.press(screen.getByTestId('preset-go'));
    await screen.findByTestId('review-approve', {}, LONG);
    const sent = backend.log.find((r) => r.path === '/api/workflow')!.body as Record<string, unknown>;
    expect(sent).toMatchObject({ user_action_choice: '雨夜，她敲开了门。', initialSceneType: 'plot', sessionId: 'old' });
  }, 20000);

  it('空存档：没选的时候也能一键收起 / 展开预设区', async () => {
    const { services } = setup();
    renderRoute(services, { ...STORY, ctx: { novelId: 'n1', sessionId: 'old' }, sessionName: '存档 #1' } as Route);
    fireEvent.press(await screen.findByTestId('presets-toggle', {}, LONG));
    expect(screen.queryByTestId('preset-0')).toBeNull();
    expect(screen.getByTestId('presets-toggle').props.accessibilityState).toMatchObject({ expanded: false });
    fireEvent.press(screen.getByTestId('presets-toggle'));
    expect(screen.getByTestId('preset-0')).toBeTruthy();
  }, 20000);

  it('空存档、自己写一句：输入框下面的按钮照常能用', async () => {
    const { backend, services } = setup();
    renderRoute(services, { ...STORY, ctx: { novelId: 'n1', sessionId: 'old' }, sessionName: '存档 #1' } as Route);
    fireEvent.changeText(await screen.findByTestId('opening-input', {}, LONG), '雪夜，有人叩门。');
    expect(screen.getByText('按这句写第一章')).toBeTruthy();
    fireEvent.press(screen.getByTestId('opening-go'));
    await screen.findByTestId('review-approve', {}, LONG);
    const sent = backend.log.find((r) => r.path === '/api/workflow')!.body as Record<string, unknown>;
    expect(sent).toMatchObject({ user_action_choice: '雪夜，有人叩门。', sessionId: 'old' });
  }, 20000);

  it('连不上：整页说明 + 再试一次；连上后恢复', async () => {
    const { backend, services } = setup();
    backend.offline = true;
    renderRoute(services, STORY);
    expect(await screen.findByText('电脑没回应', {}, LONG)).toBeTruthy();
    backend.offline = false;
    fireEvent.press(screen.getByText('再试一次'));
    expect(await screen.findByTestId('card-0', {}, LONG)).toBeTruthy();
  }, 20000);

  it('写失败：显示原因，可以照原样再写', async () => {
    const { backend, services } = setup();
    backend.failWriterWith = '会员额度用完了';
    renderRoute(services, STORY);
    fireEvent.press(await screen.findByTestId('card-0', {}, LONG));
    fireEvent.press(await screen.findByTestId('card-0-go'));
    expect(await screen.findByText('这一章没写成', {}, LONG)).toBeTruthy();
    expect(screen.getByText('会员额度用完了')).toBeTruthy();
    fireEvent.press(screen.getByTestId('failed-retry'));
    await screen.findByTestId('review-approve', {}, LONG);
    expect(backend.log.filter((r) => r.path === '/api/workflow')).toHaveLength(2);
  }, 20000);

  it('过期的待审记录（正文已被清空）：只给「清掉」，清掉后回到行动卡', async () => {
    const { backend, services } = setup();
    backend.session('n1', 's1').pending = { runId: 'stale', chapter_text: '', chapter_number: 2, critic_result: { passed: false, issues: [] } };
    renderRoute(services, STORY);
    expect(await screen.findByText('有一条过期的待确认记录', {}, LONG)).toBeTruthy();
    expect(screen.queryByTestId('review-approve')).toBeNull();
    fireEvent.press(screen.getByTestId('review-discard-stale'));
    expect(await screen.findByTestId('card-0', {}, LONG)).toBeTruthy();
    expect(backend.session('n1', 's1').pending).toBeNull();
  }, 20000);

  it('生成中从「更多」里放弃：回到上一批行动卡', async () => {
    const { backend, services } = setup();
    backend.holdBefore('critic');
    renderRoute(services, STORY);
    fireEvent.press(await screen.findByTestId('card-0', {}, LONG));
    fireEvent.press(await screen.findByTestId('card-0-go'));
    await screen.findByText(/门外没有人应/, {}, LONG);
    fireEvent.press(screen.getByTestId('open-more'));
    fireEvent.press(await screen.findByTestId('more-abandon'));
    expect(await screen.findByTestId('card-0', {}, LONG)).toBeTruthy();
    expect(backend.log.some((r) => r.path === '/api/workflow/reset-session')).toBe(true);
  }, 20000);
});

describe('修改行动卡（2026-12-26：和网页端「编辑此选项」一样）', () => {
  const PLAN = { scene_continuity: 'continue', core_event: '原核心事件', 看点: '原看点', writing_suggestions: ['一条'], chapter_endpoint: '停在门外' };
  const CARD: ActionOption = {
    id: 1,
    type: 'plot',
    tag: '试探',
    title: '夜探书房',
    description: '趁夜色摸进书房，找那封没烧完的信。',
    foreshadowing_hint: '那封信',
    arc_character: '沈策',
    pov_character: '林晚',
    scene_continuity: 'continue',
    candidate_id: 'opus-1',
    mini_plan: PLAN,
  };
  const withCard = () => {
    const backend = new MockBackend({ stepMs: 0, chunkChars: 40, cards: () => [{ ...CARD }] });
    backend.seedSession('n1', 's1', '存档 #2', 1, '2026-12-01T00:00:00Z');
    return setup({ backend });
  };

  it('每张卡都有「修改」入口：点开预填「标题 + 空行 + 描述」；取消回到原卡，不选中也不开写', async () => {
    const { backend, services } = setup();
    renderRoute(services, STORY);
    expect(await screen.findByTestId('card-edit-0', {}, LONG)).toBeTruthy();
    expect(screen.getByTestId('card-edit-1')).toBeTruthy();
    expect(screen.getByTestId('card-edit-2')).toBeTruthy();
    fireEvent.press(screen.getByTestId('card-edit-0'));
    const input = await screen.findByTestId('card-edit-input', {}, LONG);
    expect(input.props.value).toBe('夜探书房\n\n第 1 章之后：趁夜色摸进书房，找那封没烧完的信。');
    expect(screen.getByText('修改这个选项')).toBeTruthy();
    fireEvent.changeText(input, '改过的标题\n\n改过的描述');
    fireEvent.press(screen.getByTestId('card-edit-cancel'));
    // 等消失用 not.toBeOnTheScreen()，别写 toBeNull()：东西还在时 jest 会把整棵树打印一遍（几秒、同步），堵住定时器。见 docs/reports/2026-12-30-roleplay-layers-flake.md
    await waitFor(() => expect(screen.queryByTestId('card-edit-input')).not.toBeOnTheScreen(), LONG);
    // 原卡不动，没选中，也没发请求
    expect(screen.getByText('夜探书房')).toBeTruthy();
    expect(screen.getByTestId('card-0').props.accessibilityState).toMatchObject({ selected: false });
    expect(backend.log.some((r) => r.path === '/api/workflow')).toBe(false);
  }, 20000);

  it('收起后再打开草稿还在；提交后按改过的标题 / 描述开写，其余字段原样带上（和网页端 submitEdited 发给服务器的一致）', async () => {
    const { backend, services } = withCard();
    renderRoute(services, STORY);
    fireEvent.press(await screen.findByTestId('card-edit-0', {}, LONG));
    fireEvent.changeText(await screen.findByTestId('card-edit-input', {}, LONG), '夜探书房·改\n\n摸进书房，先找抽屉背板。\n第二段补一句。');
    fireEvent.press(screen.getByTestId('card-edit-cancel'));
    await waitFor(() => expect(screen.queryByTestId('card-edit-input')).not.toBeOnTheScreen(), LONG);
    // 同一批卡里再打开：草稿还在
    fireEvent.press(screen.getByTestId('card-edit-0'));
    const again = await screen.findByTestId('card-edit-input', {}, LONG);
    expect(again.props.value).toBe('夜探书房·改\n\n摸进书房，先找抽屉背板。\n第二段补一句。');
    fireEvent.press(screen.getByTestId('card-edit-submit'));
    await waitFor(() => expect(backend.log.some((r) => r.path === '/api/workflow')).toBe(true), LONG);
    const sent = backend.log.find((r) => r.path === '/api/workflow')!.body as Record<string, unknown>;
    expect(sent.user_action_choice).toBe(
      '1 【试探】 夜探书房·改\n摸进书房，先找抽屉背板。\n第二段补一句。\n[伏笔提示：那封信] [弧线角色：沈策]',
    );
    expect(sent.selected_option).toEqual({
      type: 'plot',
      tag: '试探',
      title: '夜探书房·改',
      foreshadowing_hint: '那封信',
      arc_character: '沈策',
      scene_continuity: 'continue',
      mini_plan: PLAN,
    });
    expect(sent.pov_character).toBe('林晚');
    expect(sent.scene_continuity).toBe('continue');
    expect(sent.initialSceneType).toBeUndefined();
    // 和点一张卡一样：开始写下一章
    expect(await screen.findByTestId('review-approve', {}, LONG)).toBeTruthy();
  }, 20000);

  it('先在卡上打开「可以收尾」再修改提交：走向用读者拨的 complete', async () => {
    const { backend, services } = setup();
    renderRoute(services, STORY);
    fireEvent.press(await screen.findByTestId('card-0', {}, LONG));
    fireEvent.press(screen.getByTestId('card-0-end'));
    fireEvent.press(screen.getByTestId('card-edit-0'));
    fireEvent.changeText(await screen.findByTestId('card-edit-input', {}, LONG), '夜探书房·改\n\n新描述');
    fireEvent.press(screen.getByTestId('card-edit-submit'));
    await waitFor(() => expect(backend.log.some((r) => r.path === '/api/workflow')).toBe(true), LONG);
    const sent = backend.log.find((r) => r.path === '/api/workflow')!.body as Record<string, unknown>;
    expect(sent.scene_continuity).toBe('complete');
    expect(sent.selected_option).toMatchObject({ title: '夜探书房·改', scene_continuity: 'complete', mini_plan: null });
    await screen.findByTestId('review-approve', {}, LONG);
  }, 20000);

  it('换了一批行动卡：上一批没提交的草稿不会带到新卡上', async () => {
    const { backend, services } = setup();
    renderRoute(services, STORY);
    fireEvent.press(await screen.findByTestId('card-edit-0', {}, LONG));
    fireEvent.changeText(await screen.findByTestId('card-edit-input', {}, LONG), '改过的草稿\n\n不该带到下一批');
    fireEvent.press(screen.getByTestId('card-edit-cancel'));
    await waitFor(() => expect(screen.queryByTestId('card-edit-input')).not.toBeOnTheScreen(), LONG);
    fireEvent.press(screen.getByTestId('regen'));
    fireEvent.press(await screen.findByTestId('compose-submit', {}, LONG));
    expect(await screen.findByText('夜探书房·新', {}, LONG)).toBeTruthy();
    fireEvent.press(screen.getByTestId('card-edit-0'));
    const input = await screen.findByTestId('card-edit-input', {}, LONG);
    expect(input.props.value).toBe('夜探书房·新\n\n第 1 章之后：趁夜色摸进书房，找那封没烧完的信。');
  }, 20000);
});

describe('旧版直写', () => {
  it('新开一档 → 自动发开局 → 写完出选项 → 选一个确认 → 写下一轮', async () => {
    const { backend, services } = setup();
    renderRoute(services, { name: 'directHome' });
    expect(await screen.findByText('还没有直写的存档', {}, LONG)).toBeTruthy();
    fireEvent.press(screen.getByTestId('direct-new'));
    fireEvent.press(await screen.findByTestId('direct-start'));
    // 进了游玩页，开局自动发出
    const opt = await screen.findByTestId('direct-opt-1', {}, LONG);
    const save = [...backend.directSaves.values()][0];
    expect(save.turns).toHaveLength(1);
    expect(save.turns[0].userKind).toBe('opening');
    fireEvent.press(opt);
    fireEvent.press(await screen.findByTestId('direct-opt-1-go'));
    await waitFor(() => expect(save.turns).toHaveLength(2), LONG);
    expect(save.turns[1].userKind).toBe('option');
    expect(save.turns[1].user).toContain('【起身】');
  }, 30000);
});

afterEach(async () => {
  // 让挂着的定时器（落盘防抖、轮询）跑完，避免串到下一个用例
  await act(async () => {
    await new Promise((r) => setTimeout(r, 30));
  });
});

describe('加载慢、连接不稳时（2026-12-25 真机反馈）', () => {
  it('存档列表默认只露最近 5 个，其余收进「更早的存档」，点开全露；搜索时在全部里找', async () => {
    const backend = new MockBackend({ stepMs: 0, chunkChars: 40 });
    for (let i = 1; i <= 9; i++) backend.seedSession('n1', `s${i}`, `存档 #${i}`, 0, `2026-12-0${i}T00:00:00Z`);
    const { services } = setup({ backend });
    renderRoute(services, { name: 'saves', novel: { id: 'n1', name: '江山美人赋' } } as Route);
    expect(await screen.findByTestId('save-s9', {}, LONG)).toBeTruthy();
    for (const id of ['s9', 's8', 's7', 's6', 's5']) expect(screen.getByTestId(`save-${id}`)).toBeTruthy();
    expect(screen.queryByTestId('save-s4')).toBeNull();
    expect(screen.getByText('更早的存档（4 个）')).toBeTruthy();
    fireEvent.changeText(screen.getByTestId('save-search'), '#2');
    expect(await screen.findByTestId('save-s2')).toBeTruthy();
    expect(screen.queryByTestId('saves-more')).toBeNull();
    fireEvent.changeText(screen.getByTestId('save-search'), '');
    fireEvent.press(await screen.findByTestId('saves-more'));
    expect(await screen.findByTestId('save-s1')).toBeTruthy();
    expect(screen.queryByTestId('saves-more')).toBeNull();
  }, 20000);

  it('再进同一个存档时电脑连不上：照样显示上次的章节和行动卡，提示一行原因，核对上之前不能开写', async () => {
    const { backend, services } = setup();
    const withCache = { ...services, cacheGateway: memoryCacheFactory() };
    const first = renderRoute(withCache, STORY);
    expect(await screen.findByTestId('card-0', {}, LONG)).toBeTruthy();
    first.unmount();

    backend.offline = true;
    renderRoute(withCache, STORY);
    // 不出整页报错：章节和卡片都在
    expect(await screen.findByText('雨是后半夜落下来的。', {}, LONG)).toBeTruthy();
    expect(await screen.findByText('电脑没回应，先显示上次的内容', {}, LONG)).toBeTruthy();
    expect(screen.getByText(/手机网络是好的/)).toBeTruthy();
    expect(screen.getByTestId('card-0').props.accessibilityState).toMatchObject({ disabled: true });
    expect(screen.getByTestId('card-edit-0').props.accessibilityState).toMatchObject({ disabled: true });
    expect(screen.queryByText('再试一次')).toBeTruthy();

    backend.offline = false;
    fireEvent.press(screen.getByText('再试一次'));
    await waitFor(() => expect(screen.getByTestId('card-0').props.accessibilityState).toMatchObject({ disabled: false }), LONG);
    expect(screen.queryByText(/电脑没回应/)).toBeNull();
  }, 20000);
});
