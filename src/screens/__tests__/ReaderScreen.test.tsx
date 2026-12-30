import { act, fireEvent, waitFor, within } from '@testing-library/react-native';
import { SUMMARY_PROMPT_VERSION } from '../../lib/ai/summarize';
import { Dimensions, FlatList } from 'react-native';

import { sanitizeAiConfig, saveAiConfig } from '../../lib/ai/config';
import { InMemoryBookRepository } from '../../lib/import/repository';
import { InMemorySettingsGateway } from '../../lib/settings/store';
import { resolveTheme } from '../../lib/settings/styles';
import { __resetCodexJobs } from '../../reader/codexJobs';
import { AiConfigProvider } from '../../settings/AiConfigContext';
import { FakeFileGateway, seedReader } from '../../test-utils/fakes';
import { renderWithSettings } from '../../test-utils/render';
import { ReaderScreen } from '../ReaderScreen';

jest.mock('expo-battery', () => ({
  getBatteryLevelAsync: jest.fn(() => Promise.resolve(0.9)),
  addBatteryLevelListener: jest.fn(() => ({ remove: jest.fn() })),
}));

const CHAPTERS = [
  { title: '第一章 开始', body: '内容一。' },
  { title: '第二章 发展', body: '内容二。' },
  { title: '第三章 结局', body: '内容三。' },
];

function setup() {
  const repo = new InMemoryBookRepository();
  const fs = new FakeFileGateway();
  return { repo, fs };
}

function renderReader(
  repo: InMemoryBookRepository,
  fs: FakeFileGateway,
  bookId: string,
  onBack: () => void = () => {},
) {
  return renderWithSettings(
    <AiConfigProvider gateway={new InMemorySettingsGateway()}>
      <ReaderScreen repo={repo} fs={fs} bookId={bookId} onBack={onBack} />
    </AiConfigProvider>,
  );
}

/** Simulate a center tap (touch start+end, no drag) to toggle the bottom bar. */
function tapSurface(surface: Parameters<typeof fireEvent>[0]) {
  fireEvent(surface, 'touchStart', { nativeEvent: { touches: [{ pageX: 50, pageY: 300 }] } });
  fireEvent(surface, 'touchEnd', { nativeEvent: { changedTouches: [{ pageX: 50, pageY: 300 }] } });
}

/** 等工具栏的收起动画走完（约 0.2 秒），它才从树里拿掉。 */
async function toolbarSettled() {
  await act(async () => {
    await new Promise((r) => setTimeout(r, 300));
  });
}

describe('ReaderScreen', () => {
  it('renders the first chapter body and shows the title in the top bar', async () => {
    const { repo, fs } = setup();
    await seedReader(repo, fs, { bookId: 'b1', chapters: CHAPTERS, progressChapterIndex: 0 });

    const { findByText, findAllByText } = renderReader(repo, fs, 'b1');

    expect(await findByText(/内容一。/)).toBeTruthy();
    // 顶栏显示完整章名；正文章首按精排版式拆成「序号小字 + 章名大字」。
    expect((await findAllByText('第一章 开始')).length).toBeGreaterThanOrEqual(1);
    expect(await findByText('开始')).toBeTruthy();
  });

  it('restores reading position at the saved progress chapter', async () => {
    const { repo, fs } = setup();
    await seedReader(repo, fs, { bookId: 'b2', chapters: CHAPTERS, progressChapterIndex: 2 });

    const { findAllByText, findByText } = renderReader(repo, fs, 'b2');

    expect((await findAllByText('第三章 结局')).length).toBeGreaterThanOrEqual(1);
    expect(await findByText('加载上一章')).toBeTruthy();
  });

  it('does not show "加载上一章" when starting at the first chapter', async () => {
    const { repo, fs } = setup();
    await seedReader(repo, fs, { bookId: 'b3', chapters: CHAPTERS, progressChapterIndex: 0 });

    const { findByText, queryByText } = renderReader(repo, fs, 'b3');

    await findByText(/内容一。/);
    expect(queryByText('加载上一章')).toBeNull();
  });

  it('reveals the bottom-bar controls after a tap', async () => {
    const { repo, fs } = setup();
    await seedReader(repo, fs, { bookId: 'b4', chapters: CHAPTERS, progressChapterIndex: 0 });

    const { findByText, getByText, queryByText, getByTestId } = renderReader(repo, fs, 'b4');

    await findByText(/内容一。/);
    expect(queryByText('目录')).toBeNull(); // controls hidden (immersive) by default
    tapSurface(getByTestId('reader-surface'));
    expect(getByText('目录')).toBeTruthy();
    expect(getByText('上一章')).toBeTruthy();
    expect(getByText('下一章')).toBeTruthy();
    expect(getByText('排版')).toBeTruthy();
  });

  it('renders the system clock and battery in the top bar', async () => {
    const { repo, fs } = setup();
    await seedReader(repo, fs, { bookId: 'b5', chapters: CHAPTERS, progressChapterIndex: 0 });

    const { findByText, getByText } = renderReader(repo, fs, 'b5');

    expect(await findByText('90%')).toBeTruthy(); // mocked battery
    expect(getByText(/^\d{2}:\d{2}$/)).toBeTruthy(); // clock HH:MM
    expect(getByText(/\d+\.\d%/)).toBeTruthy(); // book progress, one decimal, next to the title
  });

  it('keeps the slim top bar always visible and toggles the bottom bar on tap', async () => {
    const { repo, fs } = setup();
    await seedReader(repo, fs, { bookId: 'b6', chapters: CHAPTERS, progressChapterIndex: 0 });

    const { findByText, getByTestId, queryByTestId } = renderReader(repo, fs, 'b6');

    await findByText(/内容一。/);
    const surface = getByTestId('reader-surface');

    // Slim top bar is always present; bottom bar starts hidden.
    expect(queryByTestId('reader-topbar')).not.toBeNull();
    expect(queryByTestId('reader-bottombar')).toBeNull();

    tapSurface(surface);
    expect(queryByTestId('reader-bottombar')).not.toBeNull(); // shown
    expect(queryByTestId('reader-topbar')).not.toBeNull(); // still there
    tapSurface(surface);
    // hidden again（收起有一小段下滑动画，滑完才从树里拿掉）
    await toolbarSettled();
    expect(queryByTestId('reader-bottombar')).toBeNull();
  });

  it('does not reveal the bottom bar on a drag (scroll)', async () => {
    const { repo, fs } = setup();
    await seedReader(repo, fs, { bookId: 'b6b', chapters: CHAPTERS, progressChapterIndex: 0 });

    const { findByText, getByTestId, queryByTestId } = renderReader(repo, fs, 'b6b');

    await findByText(/内容一。/);
    const surface = getByTestId('reader-surface');

    fireEvent(surface, 'touchStart', { nativeEvent: { touches: [{ pageX: 50, pageY: 300 }] } });
    fireEvent(surface, 'touchMove', { nativeEvent: { touches: [{ pageX: 50, pageY: 120 }] } });
    fireEvent(surface, 'touchEnd', { nativeEvent: { changedTouches: [{ pageX: 50, pageY: 120 }] } });

    expect(queryByTestId('reader-bottombar')).toBeNull();
  });

  it('toolbar: two rows, nothing lost — 翻章 + 进度 on top, the five entries below; first/last chapter disable prev/next', async () => {
    const { repo, fs } = setup();
    await seedReader(repo, fs, { bookId: 'btb1', chapters: CHAPTERS, progressChapterIndex: 0 });
    const { findByText, getByTestId, getByText } = renderReader(repo, fs, 'btb1');
    await findByText(/内容一。/);
    tapSurface(getByTestId('reader-surface'));

    for (const label of ['上一章', '下一章', '目录', '书签', 'AI', '图鉴', '排版']) expect(getByText(label)).toBeTruthy();
    // 中间是「第几章 / 共几章」，点它开进度面板
    expect(getByTestId('progress-jump-open')).toHaveTextContent(`1 / ${CHAPTERS.length} 章`);
    expect(getByTestId('reader-bar-prev').props.accessibilityState).toMatchObject({ disabled: true });
    expect(getByTestId('reader-bar-next').props.accessibilityState).toMatchObject({ disabled: false });
    expect(getByTestId('reader-bottombar').props.accessibilityRole).toBe('toolbar');
  });

  it('toolbar: 上一章 / 下一章 move by one chapter and the toolbar stays up for the next tap', async () => {
    const { repo, fs } = setup();
    await seedReader(repo, fs, { bookId: 'btb3', chapters: CHAPTERS, progressChapterIndex: 0 });
    const { findByText, getByTestId, queryByTestId } = renderReader(repo, fs, 'btb3');
    await findByText(/内容一。/);
    tapSurface(getByTestId('reader-surface'));

    fireEvent.press(getByTestId('reader-bar-next'));
    await waitFor(() => expect(getByTestId('progress-jump-open')).toHaveTextContent('2 / 3 章'));
    await waitFor(async () => expect((await repo.getProgress('btb3'))?.chapterIndex).toBe(1));
    expect(queryByTestId('reader-bottombar')).not.toBeNull();

    fireEvent.press(getByTestId('reader-bar-next'));
    await waitFor(() => expect(getByTestId('progress-jump-open')).toHaveTextContent('3 / 3 章'));
    expect(getByTestId('reader-bar-next').props.accessibilityState).toMatchObject({ disabled: true });

    fireEvent.press(getByTestId('reader-bar-prev'));
    await waitFor(() => expect(getByTestId('progress-jump-open')).toHaveTextContent('2 / 3 章'));
    await waitFor(async () => expect((await repo.getProgress('btb3'))?.chapterIndex).toBe(1));
  });

  it('toolbar: opening a second-level panel puts the toolbar away; scrolling does too', async () => {
    const { repo, fs } = setup();
    await seedReader(repo, fs, { bookId: 'btb2', chapters: CHAPTERS, progressChapterIndex: 0 });
    const { findByText, getByTestId, getByText, queryByTestId, UNSAFE_getByType } = renderReader(repo, fs, 'btb2');
    await findByText(/内容一。/);
    const surface = getByTestId('reader-surface');

    tapSurface(surface);
    fireEvent.press(getByText('排版'));
    await toolbarSettled();
    expect(queryByTestId('reader-bottombar')).toBeNull();

    tapSurface(surface);
    expect(queryByTestId('reader-bottombar')).not.toBeNull();
    act(() => UNSAFE_getByType(FlatList).props.onScrollBeginDrag());
    await toolbarSettled();
    expect(queryByTestId('reader-bottombar')).toBeNull();
  });

  it('returns to the shelf on a left-edge rightward swipe', async () => {
    const { repo, fs } = setup();
    await seedReader(repo, fs, { bookId: 'bsw', chapters: CHAPTERS, progressChapterIndex: 0 });
    const onBack = jest.fn();

    const { findByText, getByTestId } = renderReader(repo, fs, 'bsw', onBack);

    await findByText(/内容一。/);
    const surface = getByTestId('reader-surface');
    fireEvent(surface, 'touchStart', { nativeEvent: { touches: [{ pageX: 10, pageY: 300 }] } });
    fireEvent(surface, 'touchMove', { nativeEvent: { touches: [{ pageX: 90, pageY: 305 }] } });
    fireEvent(surface, 'touchEnd', { nativeEvent: { changedTouches: [{ pageX: 90, pageY: 305 }] } });

    expect(onBack).toHaveBeenCalled();
  });

  it('右边缘往左划也回书架（右手拇指）', async () => {
    const { repo, fs } = setup();
    await seedReader(repo, fs, { bookId: 'bsw3', chapters: CHAPTERS, progressChapterIndex: 0 });
    const onBack = jest.fn();
    const w = Dimensions.get('window').width;

    const { findByText, getByTestId } = renderReader(repo, fs, 'bsw3', onBack);

    await findByText(/内容一。/);
    const surface = getByTestId('reader-surface');
    fireEvent(surface, 'touchStart', { nativeEvent: { touches: [{ pageX: w - 10, pageY: 300 }] } });
    fireEvent(surface, 'touchMove', { nativeEvent: { touches: [{ pageX: w - 90, pageY: 305 }] } });
    fireEvent(surface, 'touchEnd', { nativeEvent: { changedTouches: [{ pageX: w - 90, pageY: 305 }] } });

    expect(onBack).toHaveBeenCalled();
  });

  it('右边缘往右划、屏幕中间往左划都不回书架', async () => {
    const { repo, fs } = setup();
    await seedReader(repo, fs, { bookId: 'bsw4', chapters: CHAPTERS, progressChapterIndex: 0 });
    const onBack = jest.fn();
    const w = Dimensions.get('window').width;

    const { findByText, getByTestId } = renderReader(repo, fs, 'bsw4', onBack);

    await findByText(/内容一。/);
    const surface = getByTestId('reader-surface');
    fireEvent(surface, 'touchStart', { nativeEvent: { touches: [{ pageX: w / 2, pageY: 300 }] } });
    fireEvent(surface, 'touchMove', { nativeEvent: { touches: [{ pageX: w / 2 - 120, pageY: 305 }] } });
    fireEvent(surface, 'touchEnd', { nativeEvent: { changedTouches: [{ pageX: w / 2 - 120, pageY: 305 }] } });
    fireEvent(surface, 'touchStart', { nativeEvent: { touches: [{ pageX: w - 30, pageY: 300 }] } });
    fireEvent(surface, 'touchMove', { nativeEvent: { touches: [{ pageX: w - 5, pageY: 302 }] } });
    fireEvent(surface, 'touchEnd', { nativeEvent: { changedTouches: [{ pageX: w - 5, pageY: 302 }] } });

    expect(onBack).not.toHaveBeenCalled();
  });

  it('does not go back on a rightward swipe that starts away from the left edge', async () => {
    const { repo, fs } = setup();
    await seedReader(repo, fs, { bookId: 'bsw2', chapters: CHAPTERS, progressChapterIndex: 0 });
    const onBack = jest.fn();

    const { findByText, getByTestId } = renderReader(repo, fs, 'bsw2', onBack);

    await findByText(/内容一。/);
    const surface = getByTestId('reader-surface');
    fireEvent(surface, 'touchStart', { nativeEvent: { touches: [{ pageX: 200, pageY: 300 }] } });
    fireEvent(surface, 'touchMove', { nativeEvent: { touches: [{ pageX: 280, pageY: 305 }] } });
    fireEvent(surface, 'touchEnd', { nativeEvent: { changedTouches: [{ pageX: 280, pageY: 305 }] } });

    expect(onBack).not.toHaveBeenCalled();
  });

  it('opens the typography sheet from the bottom bar', async () => {
    const { repo, fs } = setup();
    await seedReader(repo, fs, { bookId: 'b7', chapters: CHAPTERS, progressChapterIndex: 0 });

    const { findByText, queryByText, getByTestId } = renderReader(repo, fs, 'b7');

    await findByText(/内容一。/);
    expect(queryByText('主题')).toBeNull();

    tapSurface(getByTestId('reader-surface')); // reveal bottom bar
    fireEvent.press(await findByText('排版'));
    expect(await findByText('主题')).toBeTruthy();
  });

  it('opens the TOC and jumps to a selected chapter', async () => {
    const { repo, fs } = setup();
    await seedReader(repo, fs, { bookId: 'b8', chapters: CHAPTERS, progressChapterIndex: 0 });

    const { findByText, getByText, getByTestId, queryByPlaceholderText, findAllByText } =
      renderReader(repo, fs, 'b8');

    await findByText(/内容一。/);
    tapSurface(getByTestId('reader-surface')); // reveal bottom bar
    fireEvent.press(getByText('目录'));

    // TOC is open (search box present); ch3 is not in the initial window, so
    // its title appears only in the TOC list.
    expect(queryByPlaceholderText('搜索章节')).not.toBeNull();
    fireEvent.press(getByText('第三章 结局'));

    // Sheet closes and the reader jumps to chapter 3.
    // 等消失用 not.toBeOnTheScreen()，别写 toBeNull()：东西还在时 jest 会把整棵树打印一遍（几秒、同步），堵住定时器。见 docs/reports/2026-12-30-roleplay-layers-flake.md
    await waitFor(() => expect(queryByPlaceholderText('搜索章节')).not.toBeOnTheScreen());
    expect((await findAllByText('第三章 结局')).length).toBeGreaterThanOrEqual(1);
  });

  it('saves the in-chapter block index (not always 0) as reading progress', async () => {
    // 纯逻辑保证：顶部 block 的 blockIndex 会被写入 progress.charOffset。
    // 这里用一个已知窗口断言 findBlockArrayIndex 的反向语义在 reader 中被采用。
    const { repo, fs } = setup();
    await seedReader(repo, fs, { bookId: 'bpos', chapters: CHAPTERS, progressChapterIndex: 1 });
    const saveSpy = jest.spyOn(repo, 'saveProgress');

    const { findByText, UNSAFE_getByType } = renderReader(repo, fs, 'bpos');
    await findByText(/内容二。/);

    // FlatList/VirtualizedList 的 viewability 计算依赖真实原生 onLayout 测得的
    // cell 尺寸，在 jsdom/RNTL 下不会真的跑起来——这一点已用探测确认：无论是
    // 什么都不做、还是手动对 FlatList 或其内部 ScrollView fireEvent.scroll，
    // onViewableItemsChanged 都不会被调用一次（不是「弱触发」，是完全不触发）。
    // 为了仍能对「保存路径引用 topItem.blockIndex 而非恒 0」做真实断言，且不
    // mock/替换 FlatList 或 VirtualizedList 的任何内部逻辑，这里直接拿到
    // ReaderScreen 传给 FlatList 的、真实的 onViewableItemsChanged 闭包本体，
    // 用一条从真实渲染出的 blocks 数据里取出的非 0 blockIndex 项调用它——
    // 等价于「模拟原生上报了这一项当前可见」，之后的保存路径完全是生产代码。
    const { FlatList } = require('react-native');
    const flatList = UNSAFE_getByType(FlatList);
    const topBlock = (flatList.props.data as { chapterIndex: number; blockIndex: number }[]).find(
      (b) => b.chapterIndex === 1 && b.blockIndex === 1,
    );
    expect(topBlock).toBeTruthy();
    act(() => {
      flatList.props.onViewableItemsChanged({
        viewableItems: [{ item: topBlock, key: 'probe', index: 0, isViewable: true }],
        changed: [],
      });
    });

    // 进入第 2 章、模拟其中段落被判定为可见后，会保存进度；chapterIndex 正确、
    // charOffset 是有效段序号（且非恒 0——见 topBlock.blockIndex === 1）。
    await waitFor(() => expect(saveSpy).toHaveBeenCalled());
    const last = saveSpy.mock.calls[saveSpy.mock.calls.length - 1][0];
    expect(last.chapterIndex).toBe(1);
    expect(typeof last.charOffset).toBe('number');
    expect(last.charOffset).toBe(1); // not always 0 — matches the probed blockIndex
  });

  it('does not crash when restoring a saved mid-chapter block position', async () => {
    const { repo, fs } = setup();
    await seedReader(repo, fs, { bookId: 'brestore', chapters: CHAPTERS, progressChapterIndex: 2 });
    await repo.saveProgress({ bookId: 'brestore', chapterIndex: 2, charOffset: 1, updatedAt: Date.now() });

    const { findAllByText } = renderReader(repo, fs, 'brestore');
    expect((await findAllByText('第三章 结局')).length).toBeGreaterThanOrEqual(1);
  });

  it('opens the progress jump sheet from the bottom bar', async () => {
    const { repo, fs } = setup();
    await seedReader(repo, fs, { bookId: 'bjump', chapters: CHAPTERS, progressChapterIndex: 0 });

    const { findByText, getByTestId, queryByTestId } = renderReader(repo, fs, 'bjump');
    await findByText(/内容一。/);

    tapSurface(getByTestId('reader-surface')); // reveal bottom bar
    expect(queryByTestId('progress-jump-sheet')).toBeNull();
    fireEvent.press(getByTestId('progress-jump-open'));
    expect(getByTestId('progress-jump-sheet')).toBeTruthy();
  });

  it('applies the theme background color to the reader container', async () => {
    const { repo, fs } = setup();
    await seedReader(repo, fs, { bookId: 'b9', chapters: CHAPTERS, progressChapterIndex: 0 });

    const { findByText, getByTestId } = renderReader(repo, fs, 'b9');

    await findByText(/内容一。/);
    expect(getByTestId('reader-root')).toHaveStyle({
      backgroundColor: resolveTheme('dark').background,
    });
  });

  it('adds a bookmark for the current position and lists it', async () => {
    const { repo, fs } = setup();
    await seedReader(repo, fs, { bookId: 'bbm', chapters: CHAPTERS, progressChapterIndex: 0 });
    const addSpy = jest.spyOn(repo, 'addBookmark');

    const { findByText, getByText, getByTestId } = renderReader(repo, fs, 'bbm');
    await findByText(/内容一。/);

    tapSurface(getByTestId('reader-surface'));   // reveal bottom bar
    fireEvent.press(getByText('书签'));           // open bookmarks sheet
    expect(getByTestId('bookmarks-sheet')).toBeTruthy();

    fireEvent.press(getByTestId('bookmark-add')); // 收藏当前位置
    await waitFor(() => expect(addSpy).toHaveBeenCalled());
    const added = addSpy.mock.calls[0][0];
    expect(added.bookId).toBe('bbm');
    expect(typeof added.chapterIndex).toBe('number');
    expect(typeof added.blockIndex).toBe('number');
  });

  it('jumps to a bookmarked chapter when its row is tapped', async () => {
    const { repo, fs } = setup();
    await seedReader(repo, fs, { bookId: 'bbm2', chapters: CHAPTERS, progressChapterIndex: 0 });
    await repo.addBookmark({
      id: 'x', bookId: 'bbm2', chapterIndex: 2, blockIndex: 0,
      snippet: '内容三。', createdAt: Date.now(),
    });

    const { findByText, getByText, getByTestId, findAllByText } = renderReader(repo, fs, 'bbm2');
    await findByText(/内容一。/);

    tapSurface(getByTestId('reader-surface'));
    fireEvent.press(getByText('书签'));
    fireEvent.press(await findByText('内容三。')); // the bookmark row snippet

    expect((await findAllByText('第三章 结局')).length).toBeGreaterThanOrEqual(1);
  });

  it('preserves the in-chapter block position when jumping to a bookmark', async () => {
    const { repo, fs } = setup();
    await seedReader(repo, fs, { bookId: 'bbm3', chapters: CHAPTERS, progressChapterIndex: 0 });
    // A bookmark deep in chapter 3 (block 1 = the body paragraph, not the title).
    await repo.addBookmark({
      id: 'y', bookId: 'bbm3', chapterIndex: 2, blockIndex: 1,
      snippet: '内容三。', createdAt: Date.now(),
    });
    const saveSpy = jest.spyOn(repo, 'saveProgress');

    const { findByText, getByText, getByTestId } = renderReader(repo, fs, 'bbm3');
    await findByText(/内容一。/);

    tapSurface(getByTestId('reader-surface'));
    fireEvent.press(getByText('书签'));
    fireEvent.press(await findByText('内容三。'));

    // The jump must persist the exact block (charOffset), not reset to 0,
    // so the position is remembered on next open.
    await waitFor(() => {
      const call = saveSpy.mock.calls.find(([p]) => p.chapterIndex === 2);
      expect(call?.[0].charOffset).toBe(1);
    });
  });

  it('highlights the search term in the body after selecting a result', async () => {
    const { repo, fs } = setup();
    await seedReader(repo, fs, {
      bookId: 'bft',
      chapters: [
        { title: '第一章 起', body: '他周身腾起一层剑气，直逼面门。' },
        { title: '第二章 承', body: '风平浪静。' },
      ],
      progressChapterIndex: 0,
    });

    const { findByText, getByText, getByTestId, getAllByText, findByTestId } = renderReader(
      repo,
      fs,
      'bft',
    );
    await findByText(/剑气/);

    // open TOC → 全文 tab → search → tap result
    tapSurface(getByTestId('reader-surface'));
    fireEvent.press(getByText('目录'));
    fireEvent.press(getByText('全文'));
    const input = within(getByTestId('toc-sheet')).getByPlaceholderText('搜索全文');
    fireEvent.changeText(input, '剑气');
    fireEvent(input, 'submitEditing');
    fireEvent.press(await findByTestId('ft-result'));

    // the body '剑气' now renders with the accent highlight background
    await waitFor(() => {
      const hit = getAllByText('剑气').find((n) =>
        JSON.stringify(n.props.style ?? {}).includes('rgba'),
      );
      expect(hit).toBeTruthy();
    });
  });

  it('shows the AI bottom-bar button after tapping to reveal chrome', async () => {
    const { repo, fs } = setup();
    await seedReader(repo, fs, { bookId: 'bai', chapters: CHAPTERS, progressChapterIndex: 0 });

    const { findByText, getByTestId } = renderReader(repo, fs, 'bai');

    await findByText(/内容一。/);
    tapSurface(getByTestId('reader-surface')); // reveal bottom bar
    expect(await findByText('AI')).toBeTruthy();
  });

  it('shows the 图鉴 bottom-bar button after tapping to reveal chrome', async () => {
    const { repo, fs } = setup();
    await seedReader(repo, fs, { bookId: 'bcodex', chapters: CHAPTERS, progressChapterIndex: 0 });

    const { findByText, getByTestId } = renderReader(repo, fs, 'bcodex');

    await findByText(/内容一。/);
    tapSurface(getByTestId('reader-surface')); // reveal bottom bar
    expect(await findByText('图鉴')).toBeTruthy();
  });

  it('opens CodexModal with the same config/consent gates as AiPanel', async () => {
    const { repo, fs } = setup();
    await seedReader(repo, fs, { bookId: 'bcodex2', chapters: CHAPTERS, progressChapterIndex: 0 });

    const { findByText, findByTestId, getByTestId } = renderReader(repo, fs, 'bcodex2');

    await findByText(/内容一。/);
    tapSurface(getByTestId('reader-surface')); // reveal bottom bar
    fireEvent.press(await findByText('图鉴'));
    expect(await findByTestId('codex-need-config')).toBeTruthy(); // 默认未配置 AI
  });

  // 行为变更（2026-12-30 用户：「开始了之后不要自己断掉，除非我主动按停」）：整理长篇要很久，
  // 关掉弹窗、离开阅读页（回书架）都照跑；回到这本书还看得到它在跑，按「停止」才真的停。
  it('keeps a codex extraction running when the modal is closed AND when the reader unmounts; only 停止 aborts it', async () => {
    const { repo, fs } = setup();
    // progressChapterIndex:1 → cutoff=0，才有章节可供 ensureCodex 处理（cutoff<0 会直接短路，不会调用 chat）。
    await seedReader(repo, fs, { bookId: 'bcodexabort', chapters: CHAPTERS, progressChapterIndex: 1 });

    const aiGateway = new InMemorySettingsGateway();
    await saveAiConfig(
      aiGateway,
      sanitizeAiConfig({
        enabled: true,
        apiKey: 'sk-test',
        model: 'deepseek-chat',
        consentAt: Date.now(),
        // 关着「自动整理」、摘要先备好：整理直接走到抽人物那一步。
        autoSummarize: false,
      }),
    );
    await repo.putSummary({ bookId: 'bcodexabort', level: 0, idx: 0, model: 'deepseek-chat', promptVersion: SUMMARY_PROMPT_VERSION, summary: '第一章的事', createdAt: 1 });

    let capturedSignal: AbortSignal | undefined;
    // 阅读页自己也会发请求（续读回顾等），那些跟着页面走、离开就取消；这里只认图鉴抽人物的请求。
    const isCodexRequest = (init: RequestInit) => String(init.body).includes('信息抽取助手');
    const codexCalls = () => fetchMock.mock.calls.filter(([, init]) => isCodexRequest(init)).length;
    const fetchMock = jest.fn((_url: string, init: RequestInit) => {
      if (isCodexRequest(init)) capturedSignal = init.signal as AbortSignal;
      // 一直在途的请求：不会自己回来，只有被取消才结束（和真的 fetch 一样，取消时报 AbortError）。
      return new Promise((_resolve, reject) => {
        init.signal?.addEventListener('abort', () => reject(Object.assign(new Error('Aborted'), { name: 'AbortError' })));
      });
    });
    const originalFetch = global.fetch;
    global.fetch = fetchMock as unknown as typeof fetch;

    try {
      const { findByText, findByTestId, getByTestId, queryByTestId, unmount } = renderWithSettings(
        <AiConfigProvider gateway={aiGateway}>
          <ReaderScreen repo={repo} fs={fs} bookId="bcodexabort" onBack={() => {}} />
        </AiConfigProvider>,
      );

      await findByText(/内容二。/); // progressChapterIndex:1 → 打开即在第二章
      tapSurface(getByTestId('reader-surface'));
      fireEvent.press(await findByText('图鉴'));

      await waitFor(() => expect(codexCalls()).toBe(1), { timeout: 10000 });
      expect(capturedSignal?.aborted).toBe(false);
      // 进行中要明说「关掉也会继续」，并给出停止键
      expect(await findByTestId('codex-busy', {}, { timeout: 10000 })).toHaveTextContent('离开这本书也接着整理', { exact: false });

      fireEvent.press(await findByTestId('codex-close'));
      await waitFor(() => expect(queryByTestId('codex-modal')).not.toBeOnTheScreen());
      expect(capturedSignal?.aborted).toBe(false);

      // 再打开：还在跑，进度条还在，没有另起一个重复的整理
      const callsBefore = codexCalls();
      // 点开面板时工具栏已经收起：再点一下正文把它叫出来
      tapSurface(getByTestId('reader-surface'));
      fireEvent.press(await findByText('图鉴'));
      expect(await findByTestId('codex-busy', {}, { timeout: 10000 })).toBeTruthy();
      expect(codexCalls()).toBe(callsBefore);

      // 离开阅读页：不停
      unmount();
      await new Promise((r) => setTimeout(r, 20));
      expect(capturedSignal?.aborted).toBe(false);

      // 回到这本书：还在跑（没有另起一个），这时按「停止」才停
      const back = renderWithSettings(
        <AiConfigProvider gateway={aiGateway}>
          <ReaderScreen repo={repo} fs={fs} bookId="bcodexabort" onBack={() => {}} />
        </AiConfigProvider>,
      );
      await back.findByText(/内容二。/);
      tapSurface(back.getByTestId('reader-surface'));
      fireEvent.press(await back.findByText('图鉴'));
      expect(await back.findByTestId('codex-busy', {}, { timeout: 10000 })).toBeTruthy();
      expect(codexCalls()).toBe(callsBefore);
      fireEvent.press(back.getByTestId('codex-cancel'));
      expect(capturedSignal?.aborted).toBe(true);
      await waitFor(() => expect(back.queryByTestId('codex-busy')).not.toBeOnTheScreen(), { timeout: 10000 });
      // 按了停就是停：不会因为图鉴还开着（缓存这时才读完）又自己开始
      await back.findByTestId('codex-empty-fresh', {}, { timeout: 10000 });
      await new Promise((r) => setTimeout(r, 50));
      expect(back.queryByTestId('codex-busy')).toBeNull();
      expect(codexCalls()).toBe(callsBefore);
      // 自己点「开始整理」才重新开始
      fireEvent.press(back.getByTestId('codex-empty-start'));
      await waitFor(() => expect(codexCalls()).toBe(callsBefore + 1), { timeout: 10000 });
      back.unmount();
    } finally {
      __resetCodexJobs();
      global.fetch = originalFetch;
    }
  });

  it('passes a polishChat function to ensureCodex so the polish pass can run', async () => {
    const { repo, fs } = setup();
    // progressChapterIndex:1 → cutoff=0，才有章节可供抽取（idx0）。抽出的新角色没有
    // bio → isCharacterDirty=true → 追上 cutoff 后 ensureCodex 会自动触发一次润色调用。
    await seedReader(repo, fs, { bookId: 'bcodexpolish', chapters: CHAPTERS, progressChapterIndex: 1 });

    const aiGateway = new InMemorySettingsGateway();
    await saveAiConfig(
      aiGateway,
      sanitizeAiConfig({
        enabled: true,
        apiKey: 'sk-test',
        model: 'deepseek-chat',
        consentAt: Date.now(),
        autoSummarize: true, // autoOn=true → ensureCodex 先走 ensureSummaries，真正打到 chatComplete/fetch
      }),
    );

    // 复用文件里已有的「aborts an in-flight codex extraction...」测试的 global.fetch
    // mock 惯例，但这里让请求真正 resolve：按 system prompt 内容路由到摘要/抽取/润色
    // 三种不同的桩响应，让流程真正跑到润色阶段，而不是像 abort 测试那样永不 resolve。
    const fetchMock = jest.fn((_url: string, init: RequestInit) => {
      const body = JSON.parse(init.body as string) as { messages: { role: string; content: string }[] };
      const systemContent = body.messages.find((m) => m.role === 'system')?.content ?? '';
      let content: string;
      if (systemContent.includes('信息抽取助手')) {
        content = JSON.stringify({ characters: [{ name: '主角', identity: ['少年'] }], terms: [], relations: [] });
      } else if (systemContent.includes('整合') && systemContent.includes('连贯')) {
        content = JSON.stringify({ bios: [{ name: '主角', bio: '整合后的简介' }] });
      } else {
        content = '摘要内容'; // 章摘要助手
      }
      return Promise.resolve({
        ok: true,
        json: () => Promise.resolve({ choices: [{ message: { content }, finish_reason: 'stop' }] }),
      } as unknown as Response);
    });
    const originalFetch = global.fetch;
    global.fetch = fetchMock as unknown as typeof fetch;

    try {
      const { findByText, getByTestId } = renderWithSettings(
        <AiConfigProvider gateway={aiGateway}>
          <ReaderScreen repo={repo} fs={fs} bookId="bcodexpolish" onBack={() => {}} />
        </AiConfigProvider>,
      );

      await findByText(/内容二。/); // progressChapterIndex:1 → 打开即在第二章
      tapSurface(getByTestId('reader-surface'));
      fireEvent.press(await findByText('图鉴'));

      // 断言：除了已有的抽取/摘要请求外，发往 AI 服务商的请求里至少应该出现一次
      // 请求体的 messages 匹配润色 prompt 的特征字样（"整合"、"连贯"）——证明
      // polishChat 确实被调用、并被传给了 ensureCodex。
      await waitFor(() => {
        const polishCall = fetchMock.mock.calls.find(([, init]) => {
          const body = JSON.parse((init as RequestInit).body as string) as {
            messages: { role: string; content: string }[];
          };
          const systemContent = body.messages.find((m) => m.role === 'system')?.content ?? '';
          return systemContent.includes('整合') && systemContent.includes('连贯');
        });
        expect(polishCall).toBeTruthy();
      });
    } finally {
      global.fetch = originalFetch;
    }
  });

  it('does not auto-load the codex before consent, even with autoSummarize on', async () => {
    const { repo, fs } = setup();
    // progressChapterIndex:1 → cutoff=0，才有章节可供 ensureCodex 处理（cutoff<0 会直接短路）。
    await seedReader(repo, fs, { bookId: 'bcodexconsent', chapters: CHAPTERS, progressChapterIndex: 1 });

    const aiGateway = new InMemorySettingsGateway();
    await saveAiConfig(
      aiGateway,
      sanitizeAiConfig({
        enabled: true,
        apiKey: 'sk-test',
        model: 'deepseek-chat',
        consentAt: null, // 尚未同意
        autoSummarize: true, // autoOn=true —— 若无 consent 门控，effect 会在同意页展示前就已发起真实请求
      }),
    );

    const fetchMock = jest.fn(() => new Promise(() => {})); // 永不 resolve
    const originalFetch = global.fetch;
    global.fetch = fetchMock as unknown as typeof fetch;

    try {
      const { findByText, findByTestId, getByTestId } = renderWithSettings(
        <AiConfigProvider gateway={aiGateway}>
          <ReaderScreen repo={repo} fs={fs} bookId="bcodexconsent" onBack={() => {}} />
        </AiConfigProvider>,
      );

      await findByText(/内容二。/); // progressChapterIndex:1 → 打开即在第二章
      tapSurface(getByTestId('reader-surface'));
      fireEvent.press(await findByText('图鉴'));

      // 弹窗应展示同意页——而不是直接开始加载。
      expect(await findByTestId('codex-consent-gate')).toBeTruthy();
      expect(fetchMock).not.toHaveBeenCalled();

      // 点击「同意并继续」后，加载应自动触发（无需关闭重开弹窗）。
      fireEvent.press(await findByTestId('codex-consent'));
      await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    } finally {
      global.fetch = originalFetch;
    }
  });

  // Real-device freeze fix: tapping "设置" inside AiPanel used to leave AiPanel
  // itself visible (showAi stayed true) while AiSettingsModal opened on top of
  // it — two simultaneously-visible native Modals, a known source of iOS
  // modal-dismiss instability. Opening settings must now close AiPanel first.
  it('closes the AI panel when opening AI settings from within it', async () => {
    const { repo, fs } = setup();
    await seedReader(repo, fs, { bookId: 'baisettings', chapters: CHAPTERS, progressChapterIndex: 0 });

    const { findByText, findByTestId, getByTestId, queryByTestId } = renderReader(repo, fs, 'baisettings');

    await findByText(/内容一。/);
    tapSurface(getByTestId('reader-surface')); // reveal bottom bar
    fireEvent.press(await findByText('AI'));
    expect(await findByTestId('ai-panel')).toBeTruthy();

    fireEvent.press(await findByTestId('ai-open-settings-top'));

    expect(await findByTestId('ai-settings')).toBeTruthy();
    expect(queryByTestId('ai-panel')).toBeNull();
  });

  // Same fix, 图鉴 → 设置 path: CodexModal's "去设置" link (shown in the
  // unconfigured gate, the default test state) must close CodexModal before
  // AiSettingsModal opens.
  it('closes the codex modal when opening AI settings from within it', async () => {
    const { repo, fs } = setup();
    await seedReader(repo, fs, { bookId: 'bcodexsettings', chapters: CHAPTERS, progressChapterIndex: 0 });

    const { findByText, findByTestId, getByTestId, queryByTestId } = renderReader(repo, fs, 'bcodexsettings');

    await findByText(/内容一。/);
    tapSurface(getByTestId('reader-surface')); // reveal bottom bar
    fireEvent.press(await findByText('图鉴'));
    expect(await findByTestId('codex-need-config')).toBeTruthy(); // 默认未配置 AI

    fireEvent.press(await findByTestId('codex-open-settings'));

    expect(await findByTestId('ai-settings')).toBeTruthy();
    expect(queryByTestId('codex-modal')).toBeNull();
  });
});
