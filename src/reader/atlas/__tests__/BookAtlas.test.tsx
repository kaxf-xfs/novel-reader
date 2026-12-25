import { act, fireEvent, waitFor } from '@testing-library/react-native';

import { recordAdvance, EMPTY_PACE } from '../../../lib/atlas/pace';
import { savePace } from '../../../lib/atlas/paceStore';
import type { AtlasChapter } from '../../../lib/atlas/sections';
import { SKYLINE } from '../../../lib/atlas/skyline';
import type { Bookmark } from '../../../lib/import/repository';
import { InMemorySettingsGateway } from '../../../lib/settings/store';
import { renderWithSettings } from '../../../test-utils/render';
import { BookAtlas } from '../BookAtlas';

const NOW = new Date(2026, 11, 24, 21, 0, 0).getTime();
const MIN = 60_000;
const STEP = SKYLINE.cell + SKYLINE.gap;

/** 120 章、每章 9000 字节（≈3000 字）→ 按整 50 章切成 3 段。 */
function makeChapters(n = 120, bytes = 9000): AtlasChapter[] {
  return Array.from({ length: n }, (_, i) => ({
    index: i,
    title: `第${i + 1}章 标题${i + 1}`,
    level: 1 as const,
    byteStart: i * bytes,
    byteEnd: (i + 1) * bytes,
  }));
}

function setup(over: Partial<Parameters<typeof BookAtlas>[0]> = {}, bookmarks: Bookmark[] = []) {
  const onClose = jest.fn();
  const onJump = jest.fn();
  const paceGateway = over.paceGateway ?? new InMemorySettingsGateway();
  const utils = renderWithSettings(
    <BookAtlas
      visible
      onClose={onClose}
      onJump={onJump}
      repo={{ listBookmarks: async () => bookmarks }}
      bookId="b1"
      bookTitle="凡人修仙传"
      chapters={makeChapters()}
      currentChapterIndex={60}
      getChapterFraction={() => 0.5}
      paceGateway={paceGateway}
      now={() => NOW}
      {...over}
    />,
  );
  return { ...utils, onClose, onJump, paceGateway };
}

/** 在某一段的天际线上点第 i 根柱子。 */
function tapCell(skyline: Parameters<typeof fireEvent>[0], i: number) {
  fireEvent(skyline, 'responderGrant', { nativeEvent: { locationX: i * STEP + 2, locationY: 4 } });
}

describe('BookAtlas', () => {
  it('shows the book, its size and how far the reader is', async () => {
    const { findByText, getByTestId, getByText } = setup();

    expect(await findByText('凡人修仙传')).toBeTruthy();
    expect(getByText('120 章 · 约 36 万字')).toBeTruthy();
    // 读完 60 章 + 第 61 章读到一半 = 60.5 / 120
    await waitFor(() => expect(getByTestId('atlas-percent')).toHaveTextContent('50.4 %'));
    expect(getByText(/已读 18\.1 万字/)).toBeTruthy();
    expect(getByText(/还剩 17\.9 万字/)).toBeTruthy();
  });

  it('estimates with the default speed and says so until the reader has their own data', async () => {
    const { findByTestId, getByTestId } = setup();

    // 本章还剩 1500 字 ÷ 500 字/分 = 3 分钟；全书还剩 178,500 字 ÷ 500 = 357 分钟 ≈ 6 小时
    expect(await findByTestId('atlas-chapter-left')).toHaveTextContent('3 分钟');
    expect(getByTestId('atlas-book-left')).toHaveTextContent('6 小时');
    // 没有近 7 天的数据：不硬猜日期，并说明原因
    expect(getByTestId('atlas-finish')).toHaveTextContent('最近 7 天读完几章后，这里会给出预计读完的日子。');
    expect(getByTestId('atlas-pace-note')).toHaveTextContent(/暂按每分钟 500 字估算/);
  });

  it('switches to the reader’s own speed and projects a finish date once there is data', async () => {
    const paceGateway = new InMemorySettingsGateway();
    let pace = EMPTY_PACE;
    // 今天读了 6 章，每章 3000 字用 3 分钟 → 1000 字/分；近 7 天日均 18000/7 ≈ 2571 字
    for (let i = 0; i < 6; i++) pace = recordAdvance(pace, { chars: 3000, elapsedMs: 3 * MIN, now: NOW - i * MIN });
    await savePace(paceGateway, pace);

    const { findByTestId, getByTestId } = setup({ paceGateway });

    await waitFor(() => expect(getByTestId('atlas-pace-note')).toHaveTextContent('时长按你的速度估算（每分钟约 1,000 字）。'));
    expect(await findByTestId('atlas-chapter-left')).toHaveTextContent('2 分钟'); // 1500 ÷ 1000 = 1.5 → 2
    expect(getByTestId('atlas-book-left')).toHaveTextContent('3 小时'); // 178,500 ÷ 1000 ≈ 178.5 分钟
    // 178,500 ÷ 2571 → 70 天后：2027-03-04
    expect(getByTestId('atlas-finish')).toHaveTextContent('照最近 7 天的节奏，明年 3 月 4 日读完。');
  });

  it('opens on the section being read and marks it', async () => {
    const { findByTestId, queryByTestId, getByText } = setup();

    expect(await findByTestId('atlas-skyline-1')).toBeTruthy(); // 第 51–100 章
    expect(queryByTestId('atlas-skyline-0')).toBeNull();
    expect(getByText('在读')).toBeTruthy();
    expect(getByText('第 51–100 章')).toBeTruthy();
  });

  it('previews the current chapter first, with “继续阅读” closing the atlas', async () => {
    const { findByTestId, getByTestId, onClose, onJump } = setup();

    expect(await findByTestId('atlas-preview-title')).toHaveTextContent('第61章 标题61');
    expect(getByTestId('atlas-preview-meta')).toHaveTextContent('正在读 · 本章还剩约 3 分钟');
    fireEvent.press(getByTestId('atlas-continue'));
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(onJump).not.toHaveBeenCalled();
  });

  it('tapping a bar previews that chapter without jumping', async () => {
    const { findByTestId, getByTestId, queryByTestId, onJump, onClose } = setup();

    tapCell(await findByTestId('atlas-skyline-1'), 3); // 第 51–100 章里的第 4 根 → 第 54 章
    expect(getByTestId('atlas-preview-title')).toHaveTextContent('第54章 标题54');
    expect(getByTestId('atlas-preview-meta')).toHaveTextContent('全书 44.2% 处 · 3,000 字 · 约 6 分钟');
    expect(queryByTestId('atlas-continue')).toBeNull();
    expect(getByTestId('atlas-selected-ring')).toBeTruthy();
    expect(onJump).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
  });

  it('“跳到这里” jumps to the previewed chapter and closes', async () => {
    const { findByTestId, getByTestId, onJump, onClose } = setup();

    tapCell(await findByTestId('atlas-skyline-1'), 3);
    fireEvent.press(getByTestId('atlas-jump'));
    expect(onJump).toHaveBeenCalledWith(53);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('“回到在读” drops the preview and brings back “继续阅读”', async () => {
    const { findByTestId, getByTestId, queryByTestId } = setup();

    tapCell(await findByTestId('atlas-skyline-1'), 3);
    fireEvent.press(getByTestId('atlas-reset'));
    expect(getByTestId('atlas-preview-title')).toHaveTextContent('第61章 标题61');
    expect(getByTestId('atlas-continue')).toBeTruthy();
    expect(queryByTestId('atlas-selected-ring')).toBeNull();
  });

  it('sliding across the bars keeps updating the preview', async () => {
    const { findByTestId, getByTestId } = setup();

    const skyline = await findByTestId('atlas-skyline-1');
    tapCell(skyline, 3);
    fireEvent(skyline, 'responderMove', { nativeEvent: { locationX: 20 * STEP + 2, locationY: 4 } });
    expect(getByTestId('atlas-preview-title')).toHaveTextContent('第71章 标题71');
  });

  it('expands another section on tap and collapses the previous one', async () => {
    const { findByTestId, getByTestId, queryByTestId } = setup();

    await findByTestId('atlas-skyline-1');
    fireEvent.press(getByTestId('atlas-section-2'));
    expect(getByTestId('atlas-skyline-2')).toBeTruthy();
    expect(queryByTestId('atlas-skyline-1')).toBeNull();

    fireEvent.press(getByTestId('atlas-section-2'));
    expect(queryByTestId('atlas-skyline-2')).toBeNull();
  });

  it('tells the reader when a previewed chapter holds a bookmark', async () => {
    const bookmarks: Bookmark[] = [
      { id: 'x', bookId: 'b1', chapterIndex: 53, blockIndex: 2, snippet: '……', createdAt: NOW },
    ];
    const { findByTestId, getByTestId } = setup({}, bookmarks);

    const skyline = await findByTestId('atlas-skyline-1');
    await waitFor(() => {
      tapCell(skyline, 3);
      expect(getByTestId('atlas-preview-meta')).toHaveTextContent(/有书签$/);
    });
  });

  it('still works when bookmarks cannot be loaded', async () => {
    const { findByTestId, getByTestId } = setup({
      repo: { listBookmarks: () => Promise.reject(new Error('db closed')) },
    });

    tapCell(await findByTestId('atlas-skyline-1'), 3);
    expect(getByTestId('atlas-preview-meta')).toHaveTextContent('全书 44.2% 处 · 3,000 字 · 约 6 分钟');
  });

  it('the top-corner 关闭 also closes', async () => {
    const { findByTestId, onClose } = setup();
    fireEvent.press(await findByTestId('atlas-close'));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('renders nothing when hidden', async () => {
    const { queryByTestId } = setup({ visible: false });
    await act(async () => {}); // 等设置读完
    expect(queryByTestId('book-atlas')).toBeNull();
  });

  it('groups by volume when the book has volumes', async () => {
    const chapters = makeChapters(30);
    chapters[0] = { ...chapters[0], title: '第一卷 七玄门风云', level: 0 };
    chapters[12] = { ...chapters[12], title: '第二卷 初踏修仙路', level: 0 };
    const { findByText, getByText } = setup({ chapters, currentChapterIndex: 5 });

    expect(await findByText('第一卷 七玄门风云')).toBeTruthy();
    expect(getByText('第二卷 初踏修仙路')).toBeTruthy();
    // 卷标题那一条不算章：12 条记录是 11 章
    expect(getByText('11 章 · 3.6 万字')).toBeTruthy();
    expect(getByText('17 章 · 5.4 万字')).toBeTruthy();
    expect(getByText('28 章 · 约 9 万字')).toBeTruthy();
  });
});
