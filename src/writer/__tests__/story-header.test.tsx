/**
 * 2026-12-26：创作区章节页顶栏的「本章字数」和「本章阅读进度」。
 *
 * - 字数按中文习惯（汉字 + 字母数字，不算空白、标点；和章名下面那一行同一个数）；
 * - 阅读进度按本章正文的滚动位置算：顶部 0%，正文最后一行到屏幕底 100%，
 *   章末行动卡不算正文；切章 / 滑到下一章后重新按那一章算；
 * - 正在写的草稿章（正文还在流式变长）在屏幕顶上时，字数跟着草稿走。
 */

import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { FlatList, StyleSheet } from 'react-native';

import { InMemorySettingsGateway } from '../../lib/settings/store';
import { sanitizeWriterConfig } from '../../lib/writer/config';
import { formatCharCount } from '../../lib/writer/format';
import { countChars } from '../../lib/writer/markdown';
import { createFakeTransport } from '../../lib/writer/testing/fakeTransport';
import { MockBackend } from '../../lib/writer/testing/mockBackend';
import { SettingsProvider } from '../../settings/SettingsContext';
import type { Route } from '../Stack';
import type { StoryItem } from '../story/parts';
import type { WriterServices } from '../WriterContext';
import { WriterRoot } from '../WriterRoot';

const LONG = { timeout: 15000 };
jest.setTimeout(40000);

const TEXT: Record<number, string> = {
  1: '**第一回 · 旧信**\n\n第一章的正文短一点。',
  2: '**第二回 · 夜雨**\n\n第二章的正文写得更长一些，用来区分顶栏上的字数。',
  3: '**第三回 · 长夜**\n\n新写出来的这一章，正在一个字一个字地往下写。',
};

const TEXT_FOR_ESTIMATE: Record<number, string> = {
  1: '**第一回 · 旧信**\n\n第一章的正文写得长一点。\n\n第二段也写在这里，让最后一截还没排出来。',
  2: '**第二回 · 夜雨**\n\n第二章的正文。',
};

function setup(chapters = 2, text: Record<number, string> = TEXT) {
  const backend = new MockBackend({ stepMs: 0, chunkChars: 40, chapterText: (n) => text[n] ?? text[1] });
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

/** 把 Text 的 children（可能是数组 / 嵌套 Text）拼成一行字。 */
function textOf(node: { props: { children?: unknown } }): string {
  const c = node.props.children;
  if (Array.isArray(c)) return c.map((x) => (typeof x === 'string' || typeof x === 'number' ? String(x) : typeof x === 'object' && x ? textOf(x as never) : '')).join('');
  return typeof c === 'string' || typeof c === 'number' ? String(c) : '';
}

function charsLabel(chars: number): string {
  return formatCharCount(chars);
}

function flatList() {
  let node: ReturnType<typeof screen.getByTestId> | null = screen.getByTestId('story-list');
  while (node && node.type !== FlatList) node = node.parent;
  return node!;
}

function layout(testID: string, y: number, height: number) {
  fireEvent(screen.getByTestId(testID), 'layout', { nativeEvent: { layout: { x: 0, y, width: 390, height } } });
}

function scrollList(list: ReturnType<typeof screen.getByTestId>, y: number, viewportH = 700, contentH = 2000) {
  fireEvent.scroll(list, {
    nativeEvent: { contentOffset: { x: 0, y }, contentSize: { width: 390, height: contentH }, layoutMeasurement: { width: 390, height: viewportH } },
  });
}

describe('创作区章节页顶栏：本章字数 + 本章阅读进度', () => {
  it('显示当前章的字数；进度随滚动从 0% 到 50% 再到 100%，翻到章末行动卡保持 100%', async () => {
    const { backend, services } = setup(2);
    renderStory(services);
    await screen.findByTestId('card-0', {}, LONG);

    const ch2 = backend.session('n1', 's1').chapters[1];
    expect(textOf(screen.getByTestId('story-meta-chars'))).toBe(charsLabel(countChars(ch2.body)));
    expect(textOf(screen.getByTestId('story-meta-percent'))).toBe('0%');

    const list = screen.getByTestId('story-list');
    fireEvent(list, 'layout', { nativeEvent: { layout: { x: 0, y: 0, width: 390, height: 700 } } });
    layout('story-cell-c2-head', 20, 80);
    fireEvent(list, 'contentSizeChange', 390, 2000);
    layout('story-footer', 0, 300);
    const pad = Number((StyleSheet.flatten(list.props.contentContainerStyle) as { paddingBottom?: number }).paddingBottom ?? 0);
    const bodyEnd = 2000 - pad - 300; // 正文最后一行的底部（行动卡不算正文）
    const maxScroll = bodyEnd - 700;
    expect(maxScroll).toBeGreaterThan(20);

    const half = Math.round(20 + (maxScroll - 20) / 2);
    scrollList(list, half, 700, 2000);
    expect(textOf(screen.getByTestId('story-meta-percent'))).toBe('50%');

    // 滚到正文最后一行贴到屏幕底 = 100%
    scrollList(list, maxScroll, 700, 2000);
    expect(textOf(screen.getByTestId('story-meta-percent'))).toBe('100%');
    // 继续往下翻行动卡，不再涨也不降
    scrollList(list, maxScroll + 600, 700, 2000);
    expect(textOf(screen.getByTestId('story-meta-percent'))).toBe('100%');
  });

  it('切到别的章：字数和进度都按那一章重新算；滑到下一章顶上时换成下一章', async () => {
    const { backend, services } = setup(2);
    renderStory(services);
    await screen.findByTestId('card-0', {}, LONG);
    const session = backend.session('n1', 's1');
    const ch1 = session.chapters[0];
    const ch2 = session.chapters[1];

    fireEvent.press(screen.getByTestId('open-toc'));
    fireEvent.press(await screen.findByTestId('toc-0', {}, LONG));
    await waitFor(() => expect(screen.getByTestId('story-cell-c1-head')).toBeTruthy(), LONG);

    // 切章后从第 1 章开头重排：字数是第 1 章的，进度从 0% 重新开始
    expect(textOf(screen.getByTestId('story-meta-chars'))).toBe(charsLabel(countChars(ch1.body)));
    expect(textOf(screen.getByTestId('story-meta-percent'))).toBe('0%');

    const list = screen.getByTestId('story-list');
    layout('story-cell-c1-head', 20, 80);
    layout('story-cell-c2-head', 820, 80);
    fireEvent(list, 'contentSizeChange', 390, 3000);
    layout('story-footer', 0, 500);

    // 第 1 章正文从 20 到下一章章名 820；可视 700，可滚 120 → y = 70 正好一半
    scrollList(list, 70, 700, 3000);
    expect(textOf(screen.getByTestId('story-meta-percent'))).toBe('50%');

    // 滑到第 2 章开头：顶栏换成第 2 章的字数，进度按第 2 章算（还没往下滚 = 0%）
    const data = flatList().props.data as StoryItem[];
    const head = data.find((d) => d.key === 'c2-head')!;
    act(() => {
      flatList().props.onViewableItemsChanged({ viewableItems: [{ item: head, key: 'c2-head', index: data.indexOf(head), isViewable: true }], changed: [] });
    });
    await waitFor(() => expect(textOf(screen.getByTestId('story-meta-chars'))).toBe(charsLabel(countChars(ch2.body))), LONG);
    expect(textOf(screen.getByTestId('story-meta-percent'))).toBe('0%');
  });

  it('读前文的长章、下一章还没排出来时：先按已排出的段落估正文终点，不会一直卡在 0%；量到下一章后换成精确值', async () => {
    const { services } = setup(2, TEXT_FOR_ESTIMATE);
    renderStory(services);
    await screen.findByTestId('card-0', {}, LONG);
    fireEvent.press(screen.getByTestId('open-toc'));
    fireEvent.press(await screen.findByTestId('toc-0', {}, LONG));
    await waitFor(() => expect(screen.getByTestId('story-cell-c1-head')).toBeTruthy(), LONG);

    const list = screen.getByTestId('story-list');
    layout('story-cell-c1-head', 20, 80);
    layout('story-cell-c1-0', 100, 1000); // 第一段排出来了；最后一段和下一章还没有
    const pad = Number((StyleSheet.flatten(list.props.contentContainerStyle) as { paddingBottom?: number }).paddingBottom ?? 0);
    const w0 = countChars('第一章的正文写得长一点。');
    const totalW = w0 + countChars('第二段也写在这里，让最后一截还没排出来。');
    const estH = 80 + (totalW * 1000) / w0; // 已量到的段落：每字 1000/w0
    const halfY = Math.round(20 + (estH - 700) / 2);
    fireEvent(list, 'contentSizeChange', 390, 3000);
    layout('story-footer', 0, 500);
    scrollList(list, halfY, 700, 3000);
    expect(textOf(screen.getByTestId('story-meta-percent'))).toMatch(/^(49|50|51)%$/);

    // 下一章章名排出来量到了：改用精确的正文终点
    layout('story-cell-c2-head', 1200, 80);
    scrollList(list, 260, 700, 3000); // (260-20)/(1200-700-20)=240/480=50%
    expect(textOf(screen.getByTestId('story-meta-percent'))).toBe('50%');
    expect(pad).toBeGreaterThan(0);
  });

  it('正在生成的新一章在屏幕顶上（草稿）时：顶栏字数跟着草稿正文走', async () => {
    const { backend, services } = setup(1);
    backend.holdBefore('critic');
    renderStory(services);
    fireEvent.press(await screen.findByTestId('card-0', {}, LONG));
    fireEvent.press(await screen.findByTestId('card-0-go'));

    // 正文写完（停在 critic 前），草稿以第 2 章（c2-*）的 key 排在列表里
    await waitFor(() => expect(screen.getByTestId('story-cell-c2-head')).toBeTruthy(), LONG);
    const data = flatList().props.data as StoryItem[];
    const head = data.find((d) => d.key === 'c2-head')!;
    act(() => {
      flatList().props.onViewableItemsChanged({ viewableItems: [{ item: head, key: 'c2-head', index: data.indexOf(head), isViewable: true }], changed: [] });
    });
    await waitFor(() => expect(textOf(screen.getByTestId('story-meta-chars'))).toBe(charsLabel(countChars(TEXT[2]))), LONG);
    // 草稿这章在列表最下面，章末是进度卡（不算正文）——顶栏有字数，进度也正常显示着
    expect(textOf(screen.getByTestId('story-meta-percent'))).toMatch(/^\d+%$/);
  });

  it('字数、百分比并进副标题那一行：「存档 · 第 n 章 · 字数 · 百分比」，不再单独占一行；无障碍标签写全「已读」', async () => {
    const { backend, services } = setup(2);
    renderStory(services);
    await screen.findByTestId('card-0', {}, LONG);
    const ch2 = backend.session('n1', 's1').chapters[1];
    const meta = screen.getByTestId('story-meta');
    // 「·」是单独一段、靠左右留白隔开（不靠空格字符），拼起来的文字里没有空格
    expect(meta).toHaveTextContent(`存档 #2·第 2 章·${formatCharCount(countChars(ch2.body))}·0%`);
    expect(meta.props.accessibilityLabel).toBe(`存档 #2，第 2 章，本章 ${formatCharCount(countChars(ch2.body))}，已读 0%`);
    // 只有存档名那一段可以被截断；章号、字数、百分比那一段不截
    expect(StyleSheet.flatten(screen.getByTestId('story-meta-lead').props.style).flexShrink).toBe(1);
    // 细进度条贴在导航栏底边（绝对定位，不占高度）
    expect(StyleSheet.flatten(screen.getByTestId('story-progress').props.style).position).toBe('absolute');
    expect(screen.queryByText(/第 2 \/ 2 章/)).toBeNull();
  });
});
