/**
 * 阅读页 × 精排 / 长卷 的接入测试。
 * 模块自己的行为在各自目录下测；这里只验证「接进阅读页之后是通的」。
 */
import { fireEvent, waitFor } from '@testing-library/react-native';

import { InMemoryBookRepository } from '../../lib/import/repository';
import { SKYLINE } from '../../lib/atlas/skyline';
import { InMemorySettingsGateway } from '../../lib/settings/store';
import { AiConfigProvider } from '../../settings/AiConfigContext';
import { FakeFileGateway, seedReader } from '../../test-utils/fakes';
import { renderWithSettings } from '../../test-utils/render';
import { ReaderScreen } from '../ReaderScreen';

jest.mock('expo-battery', () => ({
  getBatteryLevelAsync: jest.fn(() => Promise.resolve(0.9)),
  addBatteryLevelListener: jest.fn(() => ({ remove: jest.fn() })),
}));

const CHAPTERS = [
  { title: '第一章 开始', body: '他抬头道:"你来了..."\n＊＊＊＊＊＊\n更多精校小说尽在某某书屋下载：www.example-books.com\n内容一。' },
  { title: '第二章 发展', body: '内容二。' },
  { title: '第三章 结局', body: '内容三。' },
];

async function renderReader(settings: object = {}) {
  const repo = new InMemoryBookRepository();
  const fs = new FakeFileGateway();
  await seedReader(repo, fs, { bookId: 'nl', chapters: CHAPTERS, progressChapterIndex: 0 });
  const gateway = new InMemorySettingsGateway();
  await gateway.write(JSON.stringify(settings));
  const utils = renderWithSettings(
    <AiConfigProvider gateway={new InMemorySettingsGateway()}>
      <ReaderScreen repo={repo} fs={fs} bookId="nl" onBack={() => {}} />
    </AiConfigProvider>,
    gateway,
  );
  await utils.findByText(/内容一。/);
  return { ...utils, repo };
}

function tapSurface(surface: Parameters<typeof fireEvent>[0]) {
  fireEvent(surface, 'touchStart', { nativeEvent: { touches: [{ pageX: 50, pageY: 300 }] } });
  fireEvent(surface, 'touchEnd', { nativeEvent: { changedTouches: [{ pageX: 50, pageY: 300 }] } });
}

describe('ReaderScreen × 精排', () => {
  it('typesets the page by default: split heading, clean punctuation, divider, no watermark', async () => {
    const { getByTestId, getByText, queryByText, getAllByTestId } = await renderReader();

    expect(getAllByTestId('typeset-eyebrow')[0]).toHaveTextContent('第一章');
    expect(getAllByTestId('typeset-title')[0]).toHaveTextContent('开始');
    expect(getByText('“你来了……”')).toBeTruthy(); // 半角冒号、直引号、三个点都规范了，对话单独成段着色
    expect(getByTestId('typeset-divider', { includeHiddenElements: true })).toBeTruthy();
    expect(queryByText(/example-books/)).toBeNull();
  });

  it('shows the text exactly as it is in the file when every 精排 switch is off', async () => {
    const { findAllByText, getByText, queryByTestId } = await renderReader({
      typesetLayout: false,
      typesetDialogue: false,
      typesetCleanup: false,
    });

    // 顶栏一处 + 正文章首一处，都是完整的一行
    await waitFor(async () => expect((await findAllByText('第一章 开始')).length).toBeGreaterThanOrEqual(2));
    expect(queryByTestId('typeset-heading')).toBeNull();
    expect(getByText('　　他抬头道:"你来了..."')).toBeTruthy();
    expect(getByText('　　＊＊＊＊＊＊')).toBeTruthy();
    expect(getByText(/example-books/)).toBeTruthy();
  });

  it('keeps paragraph numbering untouched, so progress and bookmarks still line up', async () => {
    const { UNSAFE_getByType } = await renderReader();
    const { FlatList } = require('react-native');
    const data = UNSAFE_getByType(FlatList).props.data as { chapterIndex: number; blockIndex: number; text: string }[];
    const ch1 = data.filter((b) => b.chapterIndex === 0);
    // 标题 + 4 行正文（含被隐藏的水印行和分隔行）= 5 个块，序号连续
    expect(ch1.map((b) => b.blockIndex)).toEqual([0, 1, 2, 3, 4]);
    expect(ch1[3].text).toMatch(/example-books/);
  });

  it('a bookmark that sits exactly on a hidden watermark line still jumps and saves that position', async () => {
    const { getByTestId, getByText, findByText, repo } = await renderReader();
    // 书签是在关着「文本净化」时加的，位置正好是那行水印（第 1 章第 3 段）
    await repo.addBookmark({
      id: 'wm', bookId: 'nl', chapterIndex: 0, blockIndex: 3, snippet: '那行水印', createdAt: Date.now(),
    });
    const saveSpy = jest.spyOn(repo, 'saveProgress');

    tapSurface(getByTestId('reader-surface'));
    fireEvent.press(getByText('书签'));
    fireEvent.press(await findByText('那行水印'));

    // 段落序号没变，所以落点仍然是第 3 段；正文照常显示
    await waitFor(() =>
      expect(saveSpy).toHaveBeenCalledWith(expect.objectContaining({ chapterIndex: 0, charOffset: 3 })),
    );
    expect(await findByText(/内容一。/)).toBeTruthy();
  });
});

describe('ReaderScreen × 长卷', () => {
  it('opens the atlas from the progress sheet, closing the sheet first', async () => {
    const { getByTestId, queryByTestId, findByTestId } = await renderReader();

    tapSurface(getByTestId('reader-surface'));
    fireEvent.press(getByTestId('progress-jump-open'));
    expect(queryByTestId('book-atlas')).toBeNull();

    fireEvent.press(getByTestId('atlas-open'));
    expect(await findByTestId('book-atlas')).toBeTruthy();
    expect(queryByTestId('progress-jump-sheet')).toBeNull(); // 不同时叠两个弹层
    expect(getByTestId('atlas-preview-title')).toHaveTextContent('第一章 开始');
  });

  it('previews a chapter on the atlas and jumps there', async () => {
    const { getByTestId, queryByTestId, findByTestId, findAllByText, repo } = await renderReader();
    const saveSpy = jest.spyOn(repo, 'saveProgress');

    tapSurface(getByTestId('reader-surface'));
    fireEvent.press(getByTestId('progress-jump-open'));
    fireEvent.press(getByTestId('atlas-open'));

    // 三章的短书只有一段；在天际线上点第三根柱子
    const skyline = await findByTestId('atlas-skyline-0');
    fireEvent(skyline, 'responderGrant', {
      nativeEvent: { locationX: 2 * (SKYLINE.cell + SKYLINE.gap) + 2, locationY: 4 },
    });
    expect(getByTestId('atlas-preview-title')).toHaveTextContent('第三章 结局');
    expect(saveSpy).not.toHaveBeenCalledWith(expect.objectContaining({ chapterIndex: 2 })); // 预览不动进度

    fireEvent.press(getByTestId('atlas-jump'));
    // 等消失用 not.toBeOnTheScreen()，别写 toBeNull()：东西还在时 jest 会把整棵树打印一遍（几秒、同步），堵住定时器。见 docs/reports/2026-12-30-roleplay-layers-flake.md
    await waitFor(() => expect(queryByTestId('book-atlas')).not.toBeOnTheScreen());
    expect((await findAllByText('第三章 结局')).length).toBeGreaterThanOrEqual(1);
    await waitFor(() => expect(saveSpy).toHaveBeenCalledWith(expect.objectContaining({ chapterIndex: 2 })));
  });

  it('“继续阅读” closes the atlas without moving', async () => {
    const { getByTestId, queryByTestId, findByTestId, getAllByText } = await renderReader();

    tapSurface(getByTestId('reader-surface'));
    fireEvent.press(getByTestId('progress-jump-open'));
    fireEvent.press(getByTestId('atlas-open'));
    fireEvent.press(await findByTestId('atlas-continue'));

    await waitFor(() => expect(queryByTestId('book-atlas')).not.toBeOnTheScreen());
    expect(getAllByText('第一章 开始').length).toBeGreaterThanOrEqual(1);
  });
});
