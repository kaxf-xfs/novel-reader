/**
 * 2026-12-25 追加 2 / 追加 3：存档页的滚动和切章。
 *
 * - 章末往下翻行动卡时，页面绝不能被自动拉回：列表不带 maintainVisibleContentPosition（iOS 上
 *   它在每次界面提交后按「第一个露出来的子视图」挪滚动位置，是唯一一个不经 JS 就能改滚动位置的
 *   机制），刷新 / 回前台 / 不是读者发起的状态变化都不许调滚动；只有读者刚点完「写」才滚到底。
 * - 多章存档：一眼看到第几章、一步跳任意章、上一章 / 下一章、看完前文一步回到最新章末尾。
 */

import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { FlatList, StyleSheet } from 'react-native';

import { InMemorySettingsGateway } from '../../lib/settings/store';
import { sanitizeWriterConfig } from '../../lib/writer/config';
import { createFakeTransport } from '../../lib/writer/testing/fakeTransport';
import { MockBackend } from '../../lib/writer/testing/mockBackend';
import type { Chapter } from '../../lib/writer/types';
import { SettingsProvider } from '../../settings/SettingsContext';
import type { Route } from '../Stack';
import { chapterItems, draftItems, type StoryItem } from '../story/parts';
import type { WriterServices } from '../WriterContext';
import { WriterRoot } from '../WriterRoot';

// 全量并行跑时机器很忙，第一个用例还要等模块加载：等得宽一点
const LONG = { timeout: 15000 };
jest.setTimeout(40000);

function setup(chapters = 1) {
  const backend = new MockBackend({ stepMs: 0, chunkChars: 40 });
  backend.seedSession('n1', 's1', '存档 #2', chapters, '2026-12-01T00:00:00Z');
  const configGateway = new InMemorySettingsGateway();
  void configGateway.write(JSON.stringify(sanitizeWriterConfig({ servers: [{ id: 'a', label: '家里（局域网）', url: 'http://10.0.0.1:3000' }] })));
  const services: WriterServices = {
    transport: createFakeTransport(backend.handler),
    configGateway,
    memoryGateway: new InMemorySettingsGateway(),
    checkInternet: async () => true,
    retryDelaysMs: [0, 0],
  };
  return { backend, services };
}

const STORY: Route = { name: 'story', ctx: { novelId: 'n1', sessionId: 's1' }, novelName: '江山美人赋', sessionName: '存档 #2' };

function renderStory(services: WriterServices) {
  return render(
    <SettingsProvider gateway={new InMemorySettingsGateway()}>
      <WriterRoot services={services} initialRoute={STORY} />
    </SettingsProvider>,
  );
}

/** 列表现在的内容（key 列表）。 */
function listKeys(): string[] {
  const list = screen.UNSAFE_getByProps({ testID: 'story-list' });
  // testID 落在 ScrollView 上；往上找到 FlatList 拿 data
  let node: typeof list | null = list;
  while (node && !(node.type === FlatList)) node = node.parent;
  const data = (node?.props.data ?? []) as StoryItem[];
  return data.map((d) => d.key);
}

function scrollSpies() {
  return {
    end: jest.spyOn(FlatList.prototype, 'scrollToEnd'),
    offset: jest.spyOn(FlatList.prototype, 'scrollToOffset'),
    index: jest.spyOn(FlatList.prototype, 'scrollToIndex'),
  };
}

afterEach(() => jest.restoreAllMocks());

describe('章末往下翻行动卡：页面不许被自动拉回（追加 2）', () => {
  it('列表不带 maintainVisibleContentPosition（iOS 上它会在每次提交后自己挪滚动位置）', async () => {
    const { services } = setup(2);
    renderStory(services);
    await screen.findByTestId('card-0', {}, LONG);
    expect(screen.getByTestId('story-list').props.maintainVisibleContentPosition).toBeUndefined();
  });

  it('停在行动卡上：刷新、和电脑对账都不调任何滚动', async () => {
    const { backend, services } = setup(2);
    renderStory(services);
    await screen.findByTestId('card-0', {}, LONG);
    const list = screen.getByTestId('story-list');
    fireEvent.scroll(list, { nativeEvent: { contentOffset: { y: 1800 }, contentSize: { height: 2600, width: 390 }, layoutMeasurement: { height: 760, width: 390 } } });
    const spies = scrollSpies();
    const before = backend.log.filter((r) => r.path === '/api/chapters').length;
    fireEvent.press(screen.getByTestId('open-more'));
    fireEvent.press(await screen.findByTestId('more-refresh'));
    await waitFor(() => expect(backend.log.filter((r) => r.path === '/api/chapters').length).toBeGreaterThan(before), LONG);
    await act(async () => {
      await new Promise((r) => setTimeout(r, 400));
    });
    expect(screen.getByTestId('card-0')).toBeTruthy();
    expect(spies.end).not.toHaveBeenCalled();
    expect(spies.offset).not.toHaveBeenCalled();
    expect(spies.index).not.toHaveBeenCalled();
  });

  it('不是读者点的（电脑那边开始写了，对账时发现）：不滚；读者自己点了「写这一章」才滚到底', async () => {
    const { backend, services } = setup(2);
    renderStory(services);
    await screen.findByTestId('card-0', {}, LONG);
    const spies = scrollSpies();
    // 网页端那边开始写了：后台有一轮新鲜的运行记录
    const s = backend.session('n1', 's1');
    s.live = { runId: 'web-1', startedAt: new Date().toISOString(), trigger: '网页端', steps: [{ stepId: 'worldkeeper', status: 'running', label: '世界观校验' }] };
    fireEvent.press(screen.getByTestId('open-more'));
    fireEvent.press(await screen.findByTestId('more-refresh'));
    await screen.findByTestId('story-tracker', {}, LONG);
    await act(async () => {
      await new Promise((r) => setTimeout(r, 300));
    });
    expect(spies.end).not.toHaveBeenCalled();
    s.live = null;
  });

  it('读者点了「写这一章」：滚到底一次', async () => {
    const { backend, services } = setup(2);
    backend.holdBefore('critic');
    renderStory(services);
    fireEvent.press(await screen.findByTestId('card-0', {}, LONG));
    const spies = scrollSpies();
    fireEvent.press(await screen.findByTestId('card-0-go'));
    await waitFor(() => expect(spies.end).toHaveBeenCalledTimes(1), LONG);
  });

  it('打开「修改」编辑框、输入、取消、再打开：一次滚动都不调（浮层不碰列表）', async () => {
    const { services } = setup(2);
    renderStory(services);
    await screen.findByTestId('card-0', {}, LONG);
    const spies = scrollSpies();
    fireEvent.press(screen.getByTestId('card-edit-0'));
    fireEvent.changeText(await screen.findByTestId('card-edit-input', {}, LONG), '改过的标题\n\n改过的描述');
    fireEvent.press(screen.getByTestId('card-edit-cancel'));
    // 等消失用 not.toBeOnTheScreen()，别写 toBeNull()：东西还在时 jest 会把整棵树打印一遍（几秒、同步），堵住定时器。见 docs/reports/2026-12-30-roleplay-layers-flake.md
    await waitFor(() => expect(screen.queryByTestId('card-edit-input')).not.toBeOnTheScreen(), LONG);
    fireEvent.press(screen.getByTestId('card-edit-0'));
    expect(await screen.findByTestId('card-edit-input', {}, LONG)).toBeTruthy();
    await act(async () => {
      await new Promise((r) => setTimeout(r, 300));
    });
    expect(spies.end).not.toHaveBeenCalled();
    expect(spies.offset).not.toHaveBeenCalled();
    expect(spies.index).not.toHaveBeenCalled();
  });

  it('在编辑框里改完提交：和点卡一样开始写，滚到底一次', async () => {
    const { backend, services } = setup(2);
    backend.holdBefore('critic');
    renderStory(services);
    fireEvent.press(await screen.findByTestId('card-edit-0', {}, LONG));
    fireEvent.changeText(await screen.findByTestId('card-edit-input', {}, LONG), '夜探书房·改\n\n新描述');
    const spies = scrollSpies();
    fireEvent.press(screen.getByTestId('card-edit-submit'));
    await waitFor(() => expect(spies.end).toHaveBeenCalledTimes(1), LONG);
  });

  it('写的时候：进度卡在正文下面（列表里没有它），正文的 key 从一开始就是存好之后的那一套', async () => {
    const { backend, services } = setup(1);
    const release = backend.holdBefore('critic');
    renderStory(services);
    fireEvent.press(await screen.findByTestId('card-0', {}, LONG));
    fireEvent.press(await screen.findByTestId('card-0-go'));
    await waitFor(() => expect(listKeys().some((k) => k.startsWith('c2-'))).toBe(true), LONG);
    const keys = listKeys();
    expect(keys.some((k) => k.startsWith('draft'))).toBe(false);
    expect(keys).not.toContain('tracker');
    expect(screen.getByTestId('story-tracker')).toBeTruthy();
    release();
    // 写完点头 → 出卡：「这一章的走向」留在新的一章前面，不从列表里突然抽走
    fireEvent.press(await screen.findByTestId('review-approve', {}, LONG));
    await waitFor(() => expect(screen.queryByTestId('review-approve')).not.toBeOnTheScreen(), LONG);
    await screen.findByTestId('card-0', {}, LONG);
    const after = listKeys();
    expect(after).toContain('intent');
    expect(after.indexOf('intent')).toBe(after.indexOf('c2-head') - 1);
  });
});

describe('草稿变成章节时一个块都不变（追加 2）', () => {
  it('同一段正文：草稿和存好的章节给出同样的 key 和内容', () => {
    const body = '**第2回 · 灯下**\n\n雨是后半夜落下来的。\n\n“你早就知道了。”她说。\n\n---\n\n（本章完）';
    const chapter: Chapter = { number: 2, title: '第2回', body };
    const fromChapter = chapterItems(chapter, false);
    const fromDraft = draftItems({ text: body, number: 2, title: '第2回', thinkingChars: 0 }, false);
    expect(fromDraft.map((i) => i.key)).toEqual(fromChapter.map((i) => i.key));
    const strip = (i: StoryItem) => (i.kind === 'head' ? { ...i, live: undefined, afterIntent: i.afterIntent || undefined } : i);
    expect(fromDraft.map(strip)).toEqual(fromChapter.map(strip));
  });
});

describe('多章存档切章（追加 3）', () => {
  it('进来停在最新一章；点正文出底栏：第几章、上一章、下一章', async () => {
    const { services } = setup(3);
    renderStory(services);
    await screen.findByTestId('card-0', {}, LONG);
    expect(listKeys()[0]).toBe('c3-head');
    expect(screen.queryByTestId('chapter-bar')).toBeNull();
    fireEvent.press(screen.getByTestId('story-block-c3-0'));
    expect(screen.getByTestId('chapter-bar')).toBeTruthy();
    expect(screen.getByTestId('bar-position')).toHaveTextContent('第 3 / 3 章');
    // 上一章：列表从第 2 章的开头排起
    fireEvent.press(screen.getByTestId('bar-prev'));
    await waitFor(() => expect(listKeys()[0]).toBe('c2-head'));
    // 底栏留着，可以连着点；下一章：回到第 3 章
    expect(screen.getByTestId('chapter-bar')).toBeTruthy();
    fireEvent.press(screen.getByTestId('bar-next'));
    await waitFor(() => expect(listKeys()[0]).toBe('c3-head'));
  });

  it('工具栏下面一行：目录、排版各开各的面板，点开后工具栏收起；读者一滑也收起', async () => {
    const settle = () =>
      act(async () => {
        await new Promise((r) => setTimeout(r, 300));
      });
    const { services } = setup(3);
    renderStory(services);
    await screen.findByTestId('card-0', {}, LONG);

    fireEvent.press(screen.getByTestId('story-block-c3-0'));
    expect(screen.getByTestId('chapter-bar').props.accessibilityRole).toBe('toolbar');
    // 在最新一章：右边是「到章末」；功能行是图标 + 两字
    expect(screen.getByTestId('bar-next')).toHaveTextContent('到章末');
    expect(screen.getByTestId('bar-toc')).toHaveTextContent('目录');
    expect(screen.getByTestId('bar-typography')).toHaveTextContent('排版');

    fireEvent.press(screen.getByTestId('bar-toc'));
    expect(await screen.findByTestId('toc-sheet')).toBeTruthy();
    await settle();
    expect(screen.queryByTestId('chapter-bar')).toBeNull();
    fireEvent.press(screen.getByTestId('sheet-scrim'));
    await settle();

    fireEvent.press(screen.getByTestId('story-block-c3-0'));
    fireEvent.press(screen.getByTestId('bar-typography'));
    expect(await screen.findByText('字号')).toBeTruthy();
    await settle();
    expect(screen.queryByTestId('chapter-bar')).toBeNull();
  });

  it('读者一滑，工具栏收起；不在最新一章时右边是「下一章」', async () => {
    const { services } = setup(3);
    renderStory(services);
    await screen.findByTestId('card-0', {}, LONG);
    fireEvent.press(screen.getByTestId('story-block-c3-0'));
    fireEvent.press(screen.getByTestId('bar-prev'));
    await waitFor(() => expect(listKeys()[0]).toBe('c2-head'));
    expect(screen.getByTestId('bar-next')).toHaveTextContent('下一章');
    expect(screen.getByTestId('bar-position')).toHaveTextContent('第 2 / 3 章');

    fireEvent(screen.getByTestId('story-list'), 'scrollBeginDrag');
    await act(async () => {
      await new Promise((r) => setTimeout(r, 300));
    });
    expect(screen.queryByTestId('chapter-bar')).toBeNull();
  });

  it('点了「回到最新」马上又点「上一章」：列表照样露出来，不会一直藏着（评审第 1 条）', async () => {
    const { services } = setup(3);
    renderStory(services);
    await screen.findByTestId('card-0', {}, LONG);
    fireEvent.press(screen.getByTestId('story-block-c3-0'));
    fireEvent.press(screen.getByTestId('bar-next')); // 最新一章：「到章末」→ 藏住列表等量好
    fireEvent.press(screen.getByTestId('bar-prev')); // 还没落下就跳上一章
    await waitFor(() => expect(listKeys()[0]).toBe('c2-head'));
    await waitFor(() => expect(StyleSheet.flatten(screen.getByTestId('story-list').props.style)?.opacity).not.toBe(0), LONG);
  });

  it('读者在藏着的列表上一拖：回到上次位置作废，列表也露出来（评审第 1 条）', async () => {
    const { services } = setup(3);
    renderStory(services);
    await screen.findByTestId('card-0', {}, LONG);
    fireEvent.press(screen.getByTestId('story-block-c3-0'));
    fireEvent.press(screen.getByTestId('bar-next'));
    fireEvent(screen.getByTestId('story-list'), 'scrollBeginDrag');
    await waitFor(() => expect(StyleSheet.flatten(screen.getByTestId('story-list').props.style)?.opacity).not.toBe(0), LONG);
  });

  it('正在写的那一章（还没进章节列表）在屏幕顶上：底栏算它是最新的一章，「上一章」回到最后一章（评审第 2 条）', async () => {
    const { backend, services } = setup(2);
    backend.holdBefore('critic');
    renderStory(services);
    fireEvent.press(await screen.findByTestId('card-0', {}, LONG));
    fireEvent.press(await screen.findByTestId('card-0-go'));
    await waitFor(() => expect(listKeys().some((k) => k.startsWith('c3-'))).toBe(true), LONG);
    // 屏幕顶上是草稿那一章
    const list = screen.getByTestId('story-list');
    let node: typeof list | null = list;
    while (node && node.type !== FlatList) node = node.parent;
    const data = node!.props.data as StoryItem[];
    const draftHead = data.find((d) => d.key === 'c3-head')!;
    act(() => node!.props.onViewableItemsChanged({ viewableItems: [{ item: draftHead, key: draftHead.key, index: data.indexOf(draftHead), isViewable: true }], changed: [] }));
    fireEvent.press(screen.getByTestId('story-block-c3-head'));
    expect(screen.getByTestId('bar-position')).toHaveTextContent('第 3 / 3 章');
    fireEvent.press(screen.getByTestId('bar-prev'));
    await waitFor(() => expect(listKeys()[0]).toBe('c2-head'));
  });

  it('列表顶上的「上一章」是跳过去，不是在上面拼一章', async () => {
    const { services } = setup(3);
    renderStory(services);
    await screen.findByTestId('card-0', {}, LONG);
    fireEvent.press(screen.getByTestId('prev-chapter'));
    await waitFor(() => expect(listKeys()[0]).toBe('c2-head'));
  });

  it('目录一步跳到任意章；看前文时有「回到最新」，一点就回到最新一章末尾的行动卡', async () => {
    const { services } = setup(3);
    renderStory(services);
    await screen.findByTestId('card-0', {}, LONG);
    expect(screen.queryByTestId('back-to-latest')).toBeNull();
    fireEvent.press(screen.getByTestId('open-toc'));
    fireEvent.press(await screen.findByTestId('toc-0'));
    await waitFor(() => expect(listKeys()[0]).toBe('c1-head'));
    // 刚跳完，底部那个位置先给「回到刚才」；读者自己往下读出一屏后它收起，换回「回到最新」
    expect(await screen.findByTestId('jump-back')).toBeTruthy();
    expect(screen.queryByTestId('back-to-latest')).toBeNull();
    fireEvent(screen.getByTestId('story-list'), 'scrollBeginDrag');
    fireEvent.scroll(screen.getByTestId('story-list'), {
      nativeEvent: { contentOffset: { x: 0, y: 900 }, contentSize: { width: 390, height: 3000 }, layoutMeasurement: { width: 390, height: 700 } },
    });
    await waitFor(() => expect(screen.queryByTestId('jump-back')).not.toBeOnTheScreen());
    const pill = await screen.findByTestId('back-to-latest');
    const spies = scrollSpies();
    fireEvent.press(pill);
    await waitFor(() => expect(listKeys()[0]).toBe('c3-head'));
    // 排好之后落到「接下来」上面一点（内容高 - 底部留白 - 收尾面板高 - 一点正文）
    const list = screen.getByTestId('story-list');
    fireEvent(list, 'contentSizeChange', 390, 5000);
    fireEvent(screen.getByTestId('story-footer'), 'layout', { nativeEvent: { layout: { x: 0, y: 0, width: 390, height: 900 } } });
    await waitFor(() => expect(spies.offset).toHaveBeenCalled(), LONG);
    const { offset, animated } = spies.offset.mock.calls[spies.offset.mock.calls.length - 1][0] as { offset: number; animated: boolean };
    expect(animated).toBe(false);
    const pad = Number(StyleSheet.flatten(list.props.contentContainerStyle).paddingBottom);
    expect(offset).toBeGreaterThan(5000 - pad - 900 - 400);
    expect(offset).toBeLessThan(5000 - pad - 900);
    await waitFor(() => expect(screen.queryByTestId('back-to-latest')).not.toBeOnTheScreen());
  });
});
