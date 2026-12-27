/**
 * 2026-12-26：边写边看。
 *
 * - 写正文的时候屏幕不自动锁（一锁屏 iOS 就掐实时流，正文就不往下长了），写完恢复。
 * - 正文往下长时：读者停在最底下就跟着往下走；往上翻了就不跟；不在写的时候（翻行动卡）绝不自己滚
 *   （12-25「章末不被拉回」不能坏）。
 */

import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { FlatList } from 'react-native';

import { setKeepAwake } from '../../lib/keepAwake';
import { InMemorySettingsGateway } from '../../lib/settings/store';
import { sanitizeWriterConfig } from '../../lib/writer/config';
import { createFakeTransport } from '../../lib/writer/testing/fakeTransport';
import { MockBackend } from '../../lib/writer/testing/mockBackend';
import { SettingsProvider } from '../../settings/SettingsContext';
import type { Route } from '../Stack';
import type { WriterServices } from '../WriterContext';
import { WriterRoot } from '../WriterRoot';

jest.mock('../../lib/keepAwake', () => ({ setKeepAwake: jest.fn() }));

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

const VIEW_H = 760;
/** 模拟读者把列表停在某个位置（contentH = 内容总高）。 */
function scrollTo(y: number, contentH: number) {
  fireEvent.scroll(screen.getByTestId('story-list'), {
    nativeEvent: { contentOffset: { y }, contentSize: { height: contentH, width: 390 }, layoutMeasurement: { height: VIEW_H, width: 390 } },
  });
}
function grow(h: number) {
  fireEvent(screen.getByTestId('story-list'), 'contentSizeChange', 390, h);
}

const keep = setKeepAwake as jest.Mock;

beforeEach(() => keep.mockClear());
afterEach(() => jest.restoreAllMocks());

/** 点第一张卡、写这一章，停在写正文的中途（审读前卡住）。 */
async function startWriting() {
  const { backend, services } = setup(2);
  const release = backend.holdBefore('critic');
  renderStory(services);
  fireEvent.press(await screen.findByTestId('card-0', {}, LONG));
  fireEvent.press(await screen.findByTestId('card-0-go'));
  await screen.findByTestId('story-tracker', {}, LONG);
  return { backend, release };
}

describe('写正文的时候屏幕不自动锁', () => {
  it('开始写就打开，写完（出待点头）就关掉', async () => {
    const { release } = await startWriting();
    await waitFor(() => expect(keep).toHaveBeenCalledWith(expect.any(String), true), LONG);
    expect(keep).not.toHaveBeenCalledWith(expect.any(String), false);
    release();
    await screen.findByTestId('review-approve', {}, LONG);
    await waitFor(() => expect(keep).toHaveBeenLastCalledWith(expect.any(String), false), LONG);
  });

  it('停在行动卡上（不在写）：不碰屏幕锁', async () => {
    const { services } = setup(2);
    renderStory(services);
    await screen.findByTestId('card-0', {}, LONG);
    await act(async () => {
      await new Promise((r) => setTimeout(r, 200));
    });
    expect(keep).not.toHaveBeenCalledWith(expect.any(String), true);
  });
});

describe('正文往下长：在最底下才跟着走', () => {
  it('读者停在最底下：内容变高就跟到新的底部', async () => {
    await startWriting();
    scrollTo(3000 - VIEW_H, 3000);
    const offset = jest.spyOn(FlatList.prototype, 'scrollToOffset');
    grow(3120);
    expect(offset).toHaveBeenCalledWith({ offset: 3120 - VIEW_H, animated: false });
  });

  it('读者往上翻了：内容变高也不动', async () => {
    await startWriting();
    scrollTo(1200, 3000);
    const offset = jest.spyOn(FlatList.prototype, 'scrollToOffset');
    const end = jest.spyOn(FlatList.prototype, 'scrollToEnd');
    grow(3120);
    expect(offset).not.toHaveBeenCalled();
    expect(end).not.toHaveBeenCalled();
  });

  it('手指还按在屏幕上（正在拖）：不跟，松手以后再跟', async () => {
    await startWriting();
    scrollTo(3000 - VIEW_H, 3000);
    const list = screen.getByTestId('story-list');
    fireEvent(list, 'scrollBeginDrag', { nativeEvent: { contentOffset: { y: 3000 - VIEW_H }, contentSize: { height: 3000, width: 390 }, layoutMeasurement: { height: VIEW_H, width: 390 } } });
    const offset = jest.spyOn(FlatList.prototype, 'scrollToOffset');
    grow(3120);
    expect(offset).not.toHaveBeenCalled();
    const ev = { nativeEvent: { contentOffset: { y: 3000 - VIEW_H }, contentSize: { height: 3120, width: 390 }, layoutMeasurement: { height: VIEW_H, width: 390 }, velocity: { x: 0, y: 0 } } };
    fireEvent(list, 'scrollEndDrag', ev);
    scrollTo(3120 - VIEW_H, 3120);
    grow(3200);
    expect(offset).toHaveBeenCalledWith({ offset: 3200 - VIEW_H, animated: false });
  });

  it('不在写（停在行动卡上）：就算在最底下、内容变高，也绝不自己滚（12-25 不被拉回）', async () => {
    const { services } = setup(2);
    renderStory(services);
    await screen.findByTestId('card-0', {}, LONG);
    scrollTo(3000 - VIEW_H, 3000);
    const offset = jest.spyOn(FlatList.prototype, 'scrollToOffset');
    const end = jest.spyOn(FlatList.prototype, 'scrollToEnd');
    grow(3300);
    expect(offset).not.toHaveBeenCalled();
    expect(end).not.toHaveBeenCalled();
  });
});

/**
 * 2026-12-27 合并 nr-story-nav：边写边跟和读者点出来的跳转（本章开头 / 回到刚才）不能互相触发。
 * - 停在最底下看着写时点了「本章开头」：新列表排出来会变高，不能被当成「停在最底下」又跟回末尾；
 * - 跟着往下长不算读者跳转，不出「回到刚才」；
 * - 已经有「回到刚才」时跟着往下长，不能被当成读者翻了一屏把它收掉。
 */
describe('边写边跟 × 跳转', () => {
  function openPositionMenu() {
    fireEvent.press(screen.getAllByTestId(/^story-block-c\d+-0$/)[0]);
    fireEvent.press(screen.getByTestId('bar-position'));
  }

  it('跟着往下长不出「回到刚才」', async () => {
    await startWriting();
    scrollTo(3000 - VIEW_H, 3000);
    grow(3120);
    scrollTo(3120 - VIEW_H, 3120);
    grow(3300);
    expect(screen.queryByTestId('jump-back')).toBeNull();
  });

  it('停在最底下时点「本章开头」：跳过去以后新列表变高也不跟回末尾，出「回到刚才」', async () => {
    await startWriting();
    scrollTo(3000 - VIEW_H, 3000);
    openPositionMenu();
    fireEvent.press(screen.getByTestId('menu-chapter-start'));
    expect(screen.getByTestId('jump-back')).toBeTruthy();
    const offset = jest.spyOn(FlatList.prototype, 'scrollToOffset');
    const end = jest.spyOn(FlatList.prototype, 'scrollToEnd');
    grow(1800);
    grow(3200);
    expect(offset).not.toHaveBeenCalled();
    expect(end).not.toHaveBeenCalled();
  });

  it('有「回到刚才」时读者拖到底、再跟着往下长好几屏：不把它当成读者翻走而收掉', async () => {
    await startWriting();
    scrollTo(3000 - VIEW_H, 3000);
    openPositionMenu();
    fireEvent.press(screen.getByTestId('menu-chapter-start'));
    expect(screen.getByTestId('jump-back')).toBeTruthy();
    // 读者在新列表里轻轻往下拖到底（不满一屏）
    const list = screen.getByTestId('story-list');
    const at = (y: number, h: number) => ({ nativeEvent: { contentOffset: { y }, contentSize: { height: h, width: 390 }, layoutMeasurement: { height: VIEW_H, width: 390 }, velocity: { x: 0, y: 0 } } });
    fireEvent(list, 'scrollBeginDrag', at(0, 1000));
    scrollTo(1000 - VIEW_H, 1000);
    fireEvent(list, 'scrollEndDrag', at(1000 - VIEW_H, 1000));
    // 正文接着往下长，每次都跟到新的底部（真机上 scrollToOffset 之后会来一次滚动事件）
    const offset = jest.spyOn(FlatList.prototype, 'scrollToOffset');
    for (const h of [1600, 2200, 2800]) {
      grow(h);
      expect(offset).toHaveBeenLastCalledWith({ offset: h - VIEW_H, animated: false });
      scrollTo(h - VIEW_H, h);
    }
    expect(screen.getByTestId('jump-back')).toBeTruthy();
  });
});
