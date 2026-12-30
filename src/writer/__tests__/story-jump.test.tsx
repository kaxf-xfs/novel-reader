/**
 * 2026-12-26 晚：章节页的「到章末」「本章开头」「回到刚才」和去掉「这一章写完了」胶囊。
 *
 * 用户原话：到章末跳到了整个存档的最末，而不是当前章节的最末；误点了到章末，想回章节开头
 * 或者回到点之前读到的地方，没有办法很好地点到。
 *
 * - 底栏的上一章 / 下一章 / 到章末按屏幕上正在读的这一章算；正在写 / 待点头的草稿排在最新一章
 *   后面，也算一章（以前「到章末」只看是不是最后一个已存章节，会跳过下面整章草稿）；
 * - 中间的「第 n / N 章」点开：本章开头、本章末尾；
 * - 读者点出来的跳转之后，底部短暂出现「回到刚才」，一点回到跳之前的位置；连着跳只记第一次之前的。
 */

import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { FlatList, StyleSheet } from 'react-native';

import { InMemorySettingsGateway } from '../../lib/settings/store';
import { sanitizeWriterConfig } from '../../lib/writer/config';
import { createFakeTransport } from '../../lib/writer/testing/fakeTransport';
import { MockBackend } from '../../lib/writer/testing/mockBackend';
import { TOOLBAR_LIFT } from '../../reader/toolbar/ReadingToolbar';
import { SettingsProvider } from '../../settings/SettingsContext';
import type { Route } from '../Stack';
import type { StoryItem } from '../story/parts';
import type { WriterServices } from '../WriterContext';
import { WriterRoot } from '../WriterRoot';

const LONG = { timeout: 15000 };
jest.setTimeout(40000);

function setup(chapters = 3) {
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

function flatList() {
  let node: ReturnType<typeof screen.getByTestId> | null = screen.getByTestId('story-list');
  while (node && node.type !== FlatList) node = node.parent;
  return node!;
}
const listKeys = () => (flatList().props.data as StoryItem[]).map((d) => d.key);
const hidden = () => StyleSheet.flatten(screen.getByTestId('story-list').props.style)?.opacity === 0;

/** 让列表认为屏幕顶上是某一章（真机上由 onViewableItemsChanged 报）。 */
function topIs(key: string) {
  const data = flatList().props.data as StoryItem[];
  const item = data.find((d) => d.key === key)!;
  act(() => flatList().props.onViewableItemsChanged({ viewableItems: [{ item, key, index: data.indexOf(item), isViewable: true }], changed: [] }));
}
function layoutList(height = 700) {
  fireEvent(screen.getByTestId('story-list'), 'layout', { nativeEvent: { layout: { x: 0, y: 0, width: 390, height } } });
}
function layoutCell(key: string, y: number, height: number) {
  fireEvent(screen.getByTestId(`story-cell-${key}`), 'layout', { nativeEvent: { layout: { x: 0, y, width: 390, height } } });
}
function scrollTo(y: number, contentH = 4000) {
  fireEvent.scroll(screen.getByTestId('story-list'), {
    nativeEvent: { contentOffset: { x: 0, y }, contentSize: { width: 390, height: contentH }, layoutMeasurement: { width: 390, height: 700 } },
  });
}
function openBar(key: string) {
  fireEvent.press(screen.getByTestId(`story-block-${key}`));
  expect(screen.getByTestId('chapter-bar')).toBeTruthy();
}
const lastOffset = (spy: jest.SpyInstance) => (spy.mock.calls[spy.mock.calls.length - 1][0] as { offset: number }).offset;

afterEach(() => jest.restoreAllMocks());

describe('到章末：到屏幕上这一章的末尾', () => {
  it('不是最新一章（第 1 / 3 章）：本章末尾落在第 1 章最后几行（离屏幕底留出底栏 + 胶囊的高度），不是整个存档的最末', async () => {
    const { services } = setup(3);
    renderStory(services);
    await screen.findByTestId('card-0', {}, LONG);
    fireEvent.press(screen.getByTestId('open-toc'));
    fireEvent.press(await screen.findByTestId('toc-0'));
    await waitFor(() => expect(listKeys()[0]).toBe('c1-head'));

    openBar('c1-0');
    expect(screen.getByTestId('bar-next')).toHaveTextContent('下一章');
    fireEvent.press(screen.getByTestId('bar-position'));
    const offset = jest.spyOn(FlatList.prototype, 'scrollToOffset');
    fireEvent.press(screen.getByTestId('menu-chapter-end'));
    await waitFor(() => expect(hidden()).toBe(true)); // 量好再落，期间藏住
    expect(listKeys()[0]).toBe('c1-head');

    layoutList(700);
    layoutCell('c1-head', 64, 90);
    ['c1-0', 'c1-1', 'c1-2', 'c1-3'].forEach((k, i) => layoutCell(k, 154 + i * 336.5, 336.5)); // 第 1 章正文一直排到 1500
    layoutCell('c2-head', 1500, 90);
    fireEvent(screen.getByTestId('story-list'), 'contentSizeChange', 390, 6000);
    fireEvent(screen.getByTestId('story-footer'), 'layout', { nativeEvent: { layout: { x: 0, y: 0, width: 390, height: 900 } } });
    await waitFor(() => expect(offset).toHaveBeenCalled(), LONG);
    expect(lastOffset(offset)).toBe(1500 - 700 + TOOLBAR_LIFT + 38 + 20);
    await waitFor(() => expect(hidden()).toBe(false), LONG);
    // 落下去之后顶栏就是 100%
    fireEvent.scroll(screen.getByTestId('story-list'), {
      nativeEvent: { contentOffset: { x: 0, y: 950 }, contentSize: { width: 390, height: 6000 }, layoutMeasurement: { width: 390, height: 700 } },
    });
    expect(screen.getByTestId('story-meta-percent')).toHaveTextContent('100%');
  });

  it('最新一章（第 3 / 3 章）：「到章末」落在这一章末尾的行动卡上面', async () => {
    const { services } = setup(3);
    renderStory(services);
    await screen.findByTestId('card-0', {}, LONG);
    openBar('c3-0');
    expect(screen.getByTestId('bar-next')).toHaveTextContent('到章末');
    const offset = jest.spyOn(FlatList.prototype, 'scrollToOffset');
    fireEvent.press(screen.getByTestId('bar-next'));
    await waitFor(() => expect(listKeys()[0]).toBe('c3-head'));
    fireEvent(screen.getByTestId('story-list'), 'contentSizeChange', 390, 5000);
    fireEvent(screen.getByTestId('story-footer'), 'layout', { nativeEvent: { layout: { x: 0, y: 0, width: 390, height: 900 } } });
    await waitFor(() => expect(offset).toHaveBeenCalled(), LONG);
    const pad = Number(StyleSheet.flatten(screen.getByTestId('story-list').props.contentContainerStyle).paddingBottom);
    expect(lastOffset(offset)).toBe(5000 - pad - 900 - 150);
  });

  it('最新一章下面还有正在写的草稿：按钮是「下一章」（到草稿开头），在草稿里才是「到章末」——不再跳过整章草稿', async () => {
    const { backend, services } = setup(2);
    backend.holdBefore('critic');
    renderStory(services);
    fireEvent.press(await screen.findByTestId('card-0', {}, LONG));
    fireEvent.press(await screen.findByTestId('card-0-go'));
    await waitFor(() => expect(listKeys().some((k) => k.startsWith('c3-'))).toBe(true), LONG);

    topIs('c2-head');
    openBar('c2-head');
    expect(screen.getByTestId('bar-position')).toHaveTextContent('第 2 / 3 章');
    expect(screen.getByTestId('bar-next')).toHaveTextContent('下一章');
    const offset = jest.spyOn(FlatList.prototype, 'scrollToOffset');
    fireEvent.press(screen.getByTestId('bar-next'));
    await waitFor(() => expect(hidden()).toBe(true));
    expect(listKeys()[0]).toBe('c2-head');
    layoutCell('c2-head', 64, 90);
    layoutCell('c3-head', 1300, 90);
    await waitFor(() => expect(offset).toHaveBeenCalled(), LONG);
    expect(lastOffset(offset)).toBe(1300);

    topIs('c3-head');
    expect(screen.getByTestId('bar-position')).toHaveTextContent('第 3 / 3 章');
    expect(screen.getByTestId('bar-next')).toHaveTextContent('到章末');
  });
});

describe('本章开头', () => {
  it('读到最新一章中间：点「第 n / N 章」→ 本章开头，从这一章开头排起（不用滚）', async () => {
    const { services } = setup(3);
    renderStory(services);
    await screen.findByTestId('card-0', {}, LONG);
    scrollTo(900);
    openBar('c3-0');
    fireEvent.press(screen.getByTestId('bar-position'));
    expect(screen.getByTestId('chapter-menu')).toBeTruthy();
    const offset = jest.spyOn(FlatList.prototype, 'scrollToOffset');
    const before = flatList();
    fireEvent.press(screen.getByTestId('menu-chapter-start'));
    await waitFor(() => expect(flatList()).not.toBe(before)); // 换 key 重排：从这一章开头排起
    expect(listKeys()[0]).toBe('c3-head');
    expect(screen.queryByTestId('chapter-menu')).toBeNull();
    expect(hidden()).toBe(false);
    expect(offset).not.toHaveBeenCalled();
    expect(screen.getByTestId('jump-back')).toBeTruthy();
  });
});

describe('跳了能回去：「回到刚才」', () => {
  it('读到第 3 章 900 处误点「上一章」：底部出现「回到刚才 · 第 3 章」，一点回到第 3 章原来的位置', async () => {
    const { services } = setup(3);
    renderStory(services);
    await screen.findByTestId('card-0', {}, LONG);
    expect(screen.queryByTestId('jump-back')).toBeNull();
    scrollTo(900);
    openBar('c3-0');
    fireEvent.press(screen.getByTestId('bar-prev'));
    await waitFor(() => expect(listKeys()[0]).toBe('c2-head'));
    // 新列表从第 2 章开头排起：顶栏从 0% 算（不能拿旧列表的滚动位置 900 去算第 2 章）
    layoutList(700);
    layoutCell('c2-head', 64, 90);
    layoutCell('c3-head', 2000, 90);
    expect(screen.getByTestId('story-meta-percent')).toHaveTextContent('0%');
    const chip = await screen.findByTestId('jump-back');
    expect(chip).toHaveTextContent(/回到刚才 · 第 3 章/);

    const offset = jest.spyOn(FlatList.prototype, 'scrollToOffset');
    fireEvent.press(chip);
    await waitFor(() => expect(listKeys()[0]).toBe('c3-head'));
    expect(screen.queryByTestId('jump-back')).toBeNull();
    expect(hidden()).toBe(true);
    fireEvent(screen.getByTestId('story-list'), 'contentSizeChange', 390, 4000);
    await waitFor(() => expect(offset).toHaveBeenCalled(), LONG);
    expect(lastOffset(offset)).toBe(900);
    await waitFor(() => expect(hidden()).toBe(false), LONG);
  });

  it('连着点两次「上一章」再点「回到刚才」：回到第一次跳之前的位置（第 3 章），不是中间那一章', async () => {
    const { services } = setup(3);
    renderStory(services);
    await screen.findByTestId('card-0', {}, LONG);
    scrollTo(1200);
    openBar('c3-0');
    fireEvent.press(screen.getByTestId('bar-prev'));
    await waitFor(() => expect(listKeys()[0]).toBe('c2-head'));
    scrollTo(300); // 跳过去之后的这点滚动不是读者拖的（没有 scrollBeginDrag），「回到刚才」还在
    fireEvent.press(screen.getByTestId('bar-prev'));
    await waitFor(() => expect(listKeys()[0]).toBe('c1-head'));
    const offset = jest.spyOn(FlatList.prototype, 'scrollToOffset');
    fireEvent.press(await screen.findByTestId('jump-back'));
    await waitFor(() => expect(listKeys()[0]).toBe('c3-head'));
    fireEvent(screen.getByTestId('story-list'), 'contentSizeChange', 390, 4000);
    await waitFor(() => expect(offset).toHaveBeenCalled(), LONG);
    expect(lastOffset(offset)).toBe(1200);
  });

  it('误点「到章末」之后能回到点之前读的地方', async () => {
    const { services } = setup(3);
    renderStory(services);
    await screen.findByTestId('card-0', {}, LONG);
    scrollTo(500);
    openBar('c3-0');
    fireEvent.press(screen.getByTestId('bar-next')); // 到章末
    fireEvent(screen.getByTestId('story-list'), 'contentSizeChange', 390, 5000);
    const offset = jest.spyOn(FlatList.prototype, 'scrollToOffset');
    fireEvent.press(await screen.findByTestId('jump-back'));
    fireEvent(screen.getByTestId('story-list'), 'contentSizeChange', 390, 5000);
    await waitFor(() => expect(offset).toHaveBeenCalledWith(expect.objectContaining({ offset: 500 })), LONG);
  });

  it('读者自己往下读出一屏：「回到刚才」收起，不常驻', async () => {
    const { services } = setup(3);
    renderStory(services);
    await screen.findByTestId('card-0', {}, LONG);
    fireEvent.press(screen.getByTestId('prev-chapter'));
    await waitFor(() => expect(listKeys()[0]).toBe('c2-head'));
    expect(await screen.findByTestId('jump-back')).toBeTruthy();
    fireEvent(screen.getByTestId('story-list'), 'scrollBeginDrag');
    scrollTo(400);
    expect(screen.getByTestId('jump-back')).toBeTruthy(); // 还不到一屏
    scrollTo(800);
    // 等消失用 not.toBeOnTheScreen()，别写 toBeNull()：东西还在时 jest 会把整棵树打印一遍（几秒、同步），堵住定时器。见 docs/reports/2026-12-30-roleplay-layers-flake.md
    await waitFor(() => expect(screen.queryByTestId('jump-back')).not.toBeOnTheScreen());
  });

  it('跳过去后读者拖了一下（没满一屏）再连着跳：「回到刚才」不会被新列表落下的第一下滚动误收（评审第 1 条）', async () => {
    const { services } = setup(3);
    renderStory(services);
    await screen.findByTestId('card-0', {}, LONG);
    openBar('c3-0');
    fireEvent.press(screen.getByTestId('bar-prev'));
    await waitFor(() => expect(listKeys()[0]).toBe('c2-head'));
    scrollTo(600);
    fireEvent(screen.getByTestId('story-list'), 'scrollBeginDrag'); // 从 600 开始量读者拖了多远
    scrollTo(700); // 没满一屏，「回到刚才」还在
    expect(screen.getByTestId('jump-back')).toBeTruthy();
    openBar('c2-0');
    fireEvent.press(screen.getByTestId('bar-position'));
    fireEvent.press(screen.getByTestId('menu-chapter-end'));
    await waitFor(() => expect(hidden()).toBe(true));
    scrollTo(2400); // 落到本章末尾的那一下（程序滚的，不是读者拖的）
    expect(screen.getByTestId('jump-back')).toBeTruthy();
  });

  it('读者刚点了「写」、自动滚到正在写的末尾：不算跳转，不出「回到刚才」', async () => {
    const { backend, services } = setup(2);
    backend.holdBefore('critic');
    renderStory(services);
    fireEvent.press(await screen.findByTestId('card-0', {}, LONG));
    fireEvent.press(await screen.findByTestId('card-0-go'));
    await screen.findByTestId('story-tracker', {}, LONG);
    await act(async () => {
      await new Promise((r) => setTimeout(r, 200));
    });
    expect(screen.queryByTestId('jump-back')).toBeNull();
  });
});

describe('「这一章写完了」胶囊不再弹', () => {
  it('写完待点头、读者不在章末：底部不出胶囊（底栏的「到章末」就能到待审面板）', async () => {
    const { backend, services } = setup(1);
    const release = backend.holdBefore('critic');
    renderStory(services);
    fireEvent.press(await screen.findByTestId('card-0', {}, LONG));
    fireEvent.press(await screen.findByTestId('card-0-go'));
    await screen.findByTestId('story-tracker', {}, LONG);
    release();
    await screen.findByTestId('review-approve', {}, LONG);
    scrollTo(0, 6000); // 离章末很远
    expect(screen.queryByTestId('float-pill')).toBeNull();
    expect(screen.queryByTestId('back-to-latest')).toBeNull();
  });

  it('还在写时离开章末：「正在写」胶囊照旧在', async () => {
    const { backend, services } = setup(1);
    backend.holdBefore('critic');
    renderStory(services);
    fireEvent.press(await screen.findByTestId('card-0', {}, LONG));
    fireEvent.press(await screen.findByTestId('card-0-go'));
    await screen.findByTestId('story-tracker', {}, LONG);
    scrollTo(0, 6000);
    expect(await screen.findByTestId('float-pill')).toHaveTextContent(/正在写/);
  });
});
