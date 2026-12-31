import { Alert } from 'react-native';
import { act, fireEvent, waitFor } from '@testing-library/react-native';
import { Buffer } from 'buffer';
import * as DocumentPicker from 'expo-document-picker';

import { InMemoryBookRepository } from '../../lib/import/repository';
import { createLocalCoverStore, installLocalCovers } from '../../lib/library/localCovers';
import { createFakeCoverFiles } from '../../lib/library/testing/fakeCoverFiles';
import { InMemorySettingsGateway, loadSettings } from '../../lib/settings/store';
import type { LibraryCoverActions } from '../../lib/sync/deviceCovers';
import { FakeFileGateway, seedReader } from '../../test-utils/fakes';
import { renderWithSettings } from '../../test-utils/render';
import { LibraryScreen } from '../LibraryScreen';

jest.mock('expo-document-picker', () => ({ getDocumentAsync: jest.fn() }));
const mockedPicker = DocumentPicker as jest.Mocked<typeof DocumentPicker>;

function makeSetup() {
  return { repo: new InMemoryBookRepository(), fs: new FakeFileGateway() };
}
function renderLib(
  repo: InMemoryBookRepository,
  fs: FakeFileGateway,
  onOpenBook: (id: string) => void = () => {},
  gateway = new InMemorySettingsGateway(),
  covers?: LibraryCoverActions,
) {
  return renderWithSettings(
    <LibraryScreen repo={repo} fs={fs} covers={covers} onOpenBook={onOpenBook} onOpenStats={jest.fn()} />,
    gateway,
  );
}

describe('LibraryScreen', () => {
  afterEach(() => jest.clearAllMocks());

  it('hero layout: shows the read book as 继续阅读 with progress', async () => {
    const { repo, fs } = makeSetup();
    await seedReader(repo, fs, {
      title: '测试小说',
      chapters: [
        { title: '第一章 开始', body: '一' },
        { title: '第二章 发展', body: '二' },
        { title: '第三章 结局', body: '三' },
      ],
      progressChapterIndex: 0,
    });

    const { findByText, getByText } = renderLib(repo, fs);

    expect(await findByText('继续阅读')).toBeTruthy();
    expect(getByText('测试小说')).toBeTruthy();
    expect(getByText('已读 0%')).toBeTruthy();
  });

  it('does not show 继续阅读 when no book has been read', async () => {
    const { repo, fs } = makeSetup();
    await seedReader(repo, fs, { title: '没读过', chapters: [{ title: '第一章 A', body: 'a' }] });

    const { findByText, queryByText } = renderLib(repo, fs);

    expect(await findByText('没读过')).toBeTruthy();
    expect(queryByText('继续阅读')).toBeNull();
  });

  it('calls onOpenBook when a list row is tapped', async () => {
    const { repo, fs } = makeSetup();
    const book = await seedReader(repo, fs, {
      title: '点开我',
      chapters: [{ title: '第一章 A', body: 'a' }],
    });
    const onOpenBook = jest.fn();

    const { findByText } = renderLib(repo, fs, onOpenBook);

    fireEvent.press(await findByText('点开我'));
    expect(onOpenBook).toHaveBeenCalledWith(book.id);
  });

  it('long-press → confirm removes the book', async () => {
    const { repo, fs } = makeSetup();
    await seedReader(repo, fs, { title: '删除我', chapters: [{ title: '第一章 A', body: 'a' }] });
    jest.spyOn(Alert, 'alert').mockImplementation((_t, _m, buttons) => {
      buttons?.find((b) => b.style === 'destructive')?.onPress?.();
    });

    const { findByText, queryByText } = renderLib(repo, fs);

    fireEvent(await findByText('删除我'), 'longPress');
    // 等消失用 not.toBeOnTheScreen()，别写 toBeNull()：东西还在时 jest 会把整棵树打印一遍（几秒、同步），堵住定时器。见 docs/reports/2026-12-30-roleplay-layers-flake.md
    await waitFor(() => expect(queryByText('删除我')).not.toBeOnTheScreen());
    expect(await repo.listBooks()).toHaveLength(0);
  });

  describe('自动封面', () => {
    afterEach(() => act(() => installLocalCovers(null)));

    type AlertButton = { text?: string; style?: string; onPress?: () => void | Promise<void> };
    /** 记下每次 Alert：第一次是长按菜单，之后是结果提示。 */
    function captureAlerts() {
      const calls: Array<{ title: string; message?: string; buttons: AlertButton[] }> = [];
      jest.spyOn(Alert, 'alert').mockImplementation((title, message, buttons) => {
        calls.push({ title, message, buttons: (buttons ?? []) as AlertButton[] });
      });
      return calls;
    }
    const texts = (buttons: AlertButton[]) => buttons.map((b) => b.text);
    const fakeActions = (outcome: 'ok' | 'not-synced' | 'rate-limited' | 'busy' | 'failed' = 'ok') => ({
      regenerate: jest.fn(async () => outcome),
      remove: jest.fn(async () => {}),
    });
    const ONE_CHAPTER = [{ title: '第一章 A', body: 'a' }];

    it('长按没有内置插画的书：菜单多一项「重新生成封面」', async () => {
      const { repo, fs } = makeSetup();
      await seedReader(repo, fs, { title: '长夜行', chapters: ONE_CHAPTER });
      const alerts = captureAlerts();

      const { findByText } = renderLib(repo, fs, () => {}, undefined, fakeActions());
      fireEvent(await findByText('长夜行'), 'longPress');

      expect(texts(alerts[0].buttons)).toEqual(['重新生成封面', '重命名', '删除', '取消']);
    });

    it('长按有内置插画的书：没有「重新生成封面」', async () => {
      const { repo, fs } = makeSetup();
      await seedReader(repo, fs, { title: '凡人修仙传', chapters: ONE_CHAPTER });
      const alerts = captureAlerts();

      const { findByText } = renderLib(repo, fs, () => {}, undefined, fakeActions());
      fireEvent(await findByText('凡人修仙传'), 'longPress');

      expect(texts(alerts[0].buttons)).toEqual(['重命名', '删除', '取消']);
    });

    it('没接自动封面（没传 covers）：菜单照旧', async () => {
      const { repo, fs } = makeSetup();
      await seedReader(repo, fs, { title: '长夜行', chapters: ONE_CHAPTER });
      const alerts = captureAlerts();

      const { findByText } = renderLib(repo, fs);
      fireEvent(await findByText('长夜行'), 'longPress');

      expect(texts(alerts[0].buttons)).toEqual(['重命名', '删除', '取消']);
    });

    it.each([
      ['ok', '已经让电脑重画了', '画好会自动换上。'],
      ['not-synced', '电脑还没收到这本书', '过一会儿再试。'],
      ['rate-limited', '刚重画过', '同一本书一小时只能重画一次，晚点再试。'],
      ['busy', '电脑那边暂时排不上', '晚点再试。'],
      ['failed', '没连上电脑', '电脑上的写作服务没开，或者现在连不到它。'],
    ] as const)('点「重新生成封面」：让电脑重画这本书，结果 %s → 提示「%s」', async (outcome, title, message) => {
      const { repo, fs } = makeSetup();
      const book = await seedReader(repo, fs, { title: '长夜行', chapters: ONE_CHAPTER });
      const covers = fakeActions(outcome);
      const alerts = captureAlerts();

      const { findByText } = renderLib(repo, fs, () => {}, undefined, covers);
      fireEvent(await findByText('长夜行'), 'longPress');
      await act(async () => {
        await alerts[0].buttons.find((b) => b.text === '重新生成封面')!.onPress!();
      });

      expect(covers.regenerate).toHaveBeenCalledWith(book.id);
      expect(alerts[1].title).toBe(title);
      expect(alerts[1].message).toBe(message);
    });

    it('点了「重新生成封面」、电脑还没回话：先挂一句「正在联系电脑…」，有结果了就收掉', async () => {
      const { repo, fs } = makeSetup();
      await seedReader(repo, fs, { title: '长夜行', chapters: ONE_CHAPTER });
      let answer: (o: 'failed') => void = () => {};
      const covers = {
        regenerate: jest.fn(() => new Promise<'failed'>((resolve) => (answer = resolve))),
        remove: jest.fn(async () => {}),
      };
      const alerts = captureAlerts();

      const { findByText, queryByText } = renderLib(repo, fs, () => {}, undefined, covers);
      fireEvent(await findByText('长夜行'), 'longPress');
      expect(queryByText('正在联系电脑…')).toBeNull();

      let done: void | Promise<void>;
      act(() => {
        done = alerts[0].buttons.find((b) => b.text === '重新生成封面')!.onPress!();
      });
      expect(queryByText('正在联系电脑…')).toBeTruthy();
      expect(alerts).toHaveLength(1); // 还没弹结果

      await act(async () => {
        answer('failed');
        await done;
      });
      expect(queryByText('正在联系电脑…')).toBeNull();
      expect(alerts[1].title).toBe('没连上电脑');
    });

    it('删书：把这本书的本地封面一起删掉', async () => {
      const { repo, fs } = makeSetup();
      const book = await seedReader(repo, fs, { title: '删除我', chapters: ONE_CHAPTER });
      const covers = fakeActions();
      jest.spyOn(Alert, 'alert').mockImplementation((_t, _m, buttons) => {
        buttons?.find((b) => b.style === 'destructive')?.onPress?.();
      });

      const { findByText, queryByText } = renderLib(repo, fs, () => {}, undefined, covers);
      fireEvent(await findByText('删除我'), 'longPress');

      await waitFor(() => expect(queryByText('删除我')).not.toBeOnTheScreen());
      expect(covers.remove).toHaveBeenCalledWith(book.id);
      expect(await repo.listBooks()).toHaveLength(0);
    });

    it('删本地封面出错：书照样删掉', async () => {
      const { repo, fs } = makeSetup();
      await seedReader(repo, fs, { title: '删除我', chapters: ONE_CHAPTER });
      const covers = {
        regenerate: jest.fn(async () => 'ok' as const),
        remove: jest.fn(async () => {
          throw new Error('io');
        }),
      };
      jest.spyOn(Alert, 'alert').mockImplementation((_t, _m, buttons) => {
        buttons?.find((b) => b.style === 'destructive')?.onPress?.();
      });

      const { findByText, queryByText } = renderLib(repo, fs, () => {}, undefined, covers);
      fireEvent(await findByText('删除我'), 'longPress');

      await waitFor(() => expect(queryByText('删除我')).not.toBeOnTheScreen());
      expect(await repo.listBooks()).toHaveLength(0);
    });

    it('书架把书 id 传给封面：本地有图的书画图 + 叠书名（续读卡、列表、卡片三处）', async () => {
      const { repo, fs } = makeSetup();
      const read = await seedReader(repo, fs, { bookId: 'read-1', title: '读过的书', chapters: ONE_CHAPTER, progressChapterIndex: 0 });
      const unread = await seedReader(repo, fs, { bookId: 'unread-1', title: '没读的书', chapters: ONE_CHAPTER });
      const files = createFakeCoverFiles();
      files.put(`${read.id}-v1.jpg`);
      files.put(`${unread.id}-v4.jpg`);
      const store = createLocalCoverStore(files);
      installLocalCovers(store);
      await store.ready();
      const uris = [`file:///docs/covers/${read.id}-v1.jpg`, `file:///docs/covers/${unread.id}-v4.jpg`].sort();
      const shownUris = (nodes: Array<{ props: { source: { uri: string } } }>) => nodes.map((n) => n.props.source.uri).sort();

      const { findByText, getByText, getAllByTestId } = renderLib(repo, fs);

      await findByText('继续阅读');
      expect(shownUris(getAllByTestId('book-cover-local'))).toEqual(uris); // 续读卡 + 列表
      expect(getAllByTestId('book-cover-title').map((n) => n.props.children).sort()).toEqual(['没读的书', '读过的书'].sort());

      fireEvent.press(getByText('卡片'));
      await waitFor(() => expect(getAllByTestId('book-cover-local')).toHaveLength(2));
      expect(shownUris(getAllByTestId('book-cover-local'))).toEqual(uris); // 卡片
    });
  });

  it('long-press → 重命名 updates the book title', async () => {
    const { repo, fs } = makeSetup();
    // NOTE: brief used 2-char titles '旧名'/'新名', but buildCover() renders the
    // first 2 chars as the cover label, which collides with a 2-char full title
    // and makes findByText/queryByText ambiguous (two identical Text nodes).
    // Using 3-char titles (cover label = first 2 chars, distinct from the full
    // title) avoids that unrelated collision while keeping the test's intent.
    await seedReader(repo, fs, { title: '旧书名', chapters: [{ title: '第一章 A', body: 'a' }] });
    jest.spyOn(Alert, 'alert').mockImplementation((_t, _m, buttons) => {
      buttons?.find((b) => b.text === '重命名')?.onPress?.();
    });

    const { findByText, getByTestId, getByPlaceholderText, queryByText } = renderLib(repo, fs);

    fireEvent(await findByText('旧书名'), 'longPress');
    fireEvent.changeText(getByPlaceholderText('书名'), '新书名');
    fireEvent.press(getByTestId('rename-save'));

    await waitFor(() => expect(queryByText('新书名')).toBeTruthy());
    const books = await repo.listBooks();
    expect(books[0].title).toBe('新书名');
  });

  it('switching to 卡片 hides the hero and persists the choice', async () => {
    const { repo, fs } = makeSetup();
    const gateway = new InMemorySettingsGateway();
    await seedReader(repo, fs, {
      title: '测试小说',
      chapters: [{ title: '第一章 A', body: 'a' }],
      progressChapterIndex: 0,
    });

    const { findByText, getByText, queryByText } = renderLib(repo, fs, () => {}, gateway);

    expect(await findByText('继续阅读')).toBeTruthy();
    fireEvent.press(getByText('卡片'));

    await waitFor(() => expect(queryByText('继续阅读')).not.toBeOnTheScreen());
    expect(getByText('测试小说')).toBeTruthy(); // still shown, as a card
    await waitFor(async () => {
      expect((await loadSettings(gateway)).libraryLayout).toBe('cards');
    });
  });

  it('shows accumulated reading time on a book once it has sessions', async () => {
    const { repo, fs } = makeSetup();
    await seedReader(repo, fs, {
      bookId: 'b1', title: '凡人修仙传',
      chapters: [{ title: '第一章', body: '正文' }],
      progressChapterIndex: 0, lastReadAt: Date.now(),
    });
    await repo.addSession({ id: 's1', bookId: 'b1', startedAt: Date.now(), durationMs: 2 * 3_600_000 });

    const { findByText } = renderLib(repo, fs);
    expect(await findByText(/读了 2 小时/)).toBeTruthy();
  });

  it('import flow adds a newly picked book', async () => {
    const { repo, fs } = makeSetup();
    const novel = ['第一章 山边小村', '内容一。', '第二章 入门', '内容二。', '第三章 出师', '内容三。'].join('\n');
    const uri = 'file:///picked.txt';
    fs.registerFile(uri, new Uint8Array(Buffer.from(novel, 'utf8')));
    mockedPicker.getDocumentAsync.mockResolvedValue({
      canceled: false,
      assets: [{ uri, name: '新书.txt', size: novel.length, mimeType: 'text/plain' }],
    } as never);

    const { findByText, getByText, findAllByTestId } = renderLib(repo, fs);

    await findByText('书架空空如也');
    fireEvent.press(getByText('导入'));

    const titles = await findAllByTestId('book-title');
    expect(titles).toHaveLength(1);
    expect(titles[0]).toHaveTextContent('新书');
  });

  it('有定稿封面插画的书画插画，没有的继续用纯色占位字', async () => {
    const { repo, fs } = makeSetup();
    await seedReader(repo, fs, {
      bookId: 'art',
      title: '昊天传',
      chapters: [{ title: '第一章', body: 'a' }],
      progressChapterIndex: 0,
    });
    await seedReader(repo, fs, {
      bookId: 'plain',
      title: '测试小说',
      chapters: [{ title: '第一章', body: 'b' }],
    });

    const { findByText, findAllByTestId, getByText } = renderLib(repo, fs);

    expect(await findByText('昊天传')).toBeTruthy();
    expect(await findByText('测试小说')).toBeTruthy();
    // 一本在「继续阅读」、一本在列表里；只有昊天传有插画
    expect(await findAllByTestId('book-cover-art')).toHaveLength(1);
    expect(getByText('测试')).toBeTruthy(); // 占位封面的两个字
  });

  it('卡片布局下也一样：书有插画就画图', async () => {
    const { repo, fs } = makeSetup();
    const gateway = new InMemorySettingsGateway();
    await seedReader(repo, fs, { bookId: 'art', title: '风月大陆', chapters: [{ title: '第一章', body: 'a' }] });

    const { findByText, findAllByTestId, getByText } = renderLib(repo, fs, () => {}, gateway);
    expect(await findByText('风月大陆')).toBeTruthy();
    fireEvent.press(getByText('卡片'));

    expect(await findAllByTestId('book-cover-art')).toHaveLength(1);
  });
});
