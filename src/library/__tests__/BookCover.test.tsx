import { act, fireEvent, render } from '@testing-library/react-native';

import { createLocalCoverStore, installLocalCovers } from '../../lib/library/localCovers';
import { createFakeCoverFiles } from '../../lib/library/testing/fakeCoverFiles';
import { BookCover } from '../BookCover';

// 创作区首页（src/writer/screens/HomeScreen.tsx）用 ai-writer 里的小说名直接调 BookCover。
describe('BookCover', () => {
  it.each(['江山美人赋', '夏洛蒂娜女仆洋馆', '神女赋', '翻云覆雨'])('创作区自写小说「%s」画定稿插画', (title) => {
    const { queryByTestId } = render(<BookCover title={title} width={44} />);
    expect(queryByTestId('book-cover-art')).not.toBeNull();
  });

  it('书架上的书照旧画插画', () => {
    const { queryByTestId } = render(<BookCover title="春秋风华录" width={44} />);
    expect(queryByTestId('book-cover-art')).not.toBeNull();
  });

  it('没做封面的书画占位块（头两个字）', () => {
    const { queryByTestId, getByText } = render(<BookCover title="《创作中》默认小说" width={44} />);
    expect(queryByTestId('book-cover-art')).toBeNull();
    expect(getByText(/\S/)).toBeTruthy();
  });

  describe('本地下载的封面（电脑自动画的）', () => {
    afterEach(() => act(() => installLocalCovers(null)));

    async function withLocal(...names: string[]) {
      const files = createFakeCoverFiles();
      for (const n of names) files.put(n);
      const store = createLocalCoverStore(files);
      installLocalCovers(store);
      await store.ready();
      return { files, store };
    }

    it('有本地封面：画图，书名叠在图上（金色衬线字），不画占位块', async () => {
      await withLocal('b1-v2.jpg');
      const { getByTestId, queryByTestId, queryByText } = render(<BookCover title="《长夜行》" bookId="b1" width={72} />);

      expect(getByTestId('book-cover-local').props.source).toEqual({ uri: 'file:///docs/covers/b1-v2.jpg' });
      expect(queryByTestId('book-cover-art')).toBeNull();
      const overlay = getByTestId('book-cover-title');
      expect(overlay.props.children).toBe('长夜行'); // 整个书名（去掉书名号），不是头两个字
      const style = [overlay.props.style].flat(3).filter(Boolean);
      expect(style).toEqual(expect.arrayContaining([expect.objectContaining({ color: '#ecd29a', fontFamily: 'Songti SC' })]));
      expect(queryByText('长夜')).toBeNull();
    });

    it('内置插画优先：书名对得上内置图的，有本地封面也画内置的', async () => {
      await withLocal('b1-v1.jpg');
      const { queryByTestId } = render(<BookCover title="春秋风华录" bookId="b1" width={44} />);
      expect(queryByTestId('book-cover-art')).not.toBeNull();
      expect(queryByTestId('book-cover-local')).toBeNull();
      expect(queryByTestId('book-cover-title')).toBeNull();
    });

    it('没内置也没本地：色块照旧（头两个字）', async () => {
      await withLocal('other-v1.jpg');
      const { queryByTestId, getByText } = render(<BookCover title="长夜行" bookId="b1" width={44} />);
      expect(queryByTestId('book-cover-local')).toBeNull();
      expect(queryByTestId('book-cover-art')).toBeNull();
      expect(getByText('长夜')).toBeTruthy();
    });

    it('没传 bookId（创作区那几本）：旧行为不变', async () => {
      await withLocal('b1-v1.jpg');
      const { queryByTestId, getByText } = render(<BookCover title="长夜行" width={44} />);
      expect(queryByTestId('book-cover-local')).toBeNull();
      expect(getByText('长夜')).toBeTruthy();
    });

    it('封面刚下好：不用重进书架，立刻从色块换成图；换版本立刻换地址', async () => {
      const { store } = await withLocal();
      const { queryByTestId, getByTestId } = render(<BookCover title="长夜行" bookId="b1" width={44} />);
      expect(queryByTestId('book-cover-local')).toBeNull();

      await act(async () => {
        await store.save('b1', 1, 'http://pc/api/reader-covers/image?bookId=b1&v=1', {});
      });
      expect(getByTestId('book-cover-local').props.source).toEqual({ uri: 'file:///docs/covers/b1-v1.jpg' });

      await act(async () => {
        await store.save('b1', 2, 'http://pc/api/reader-covers/image?bookId=b1&v=2', {});
      });
      expect(getByTestId('book-cover-local').props.source).toEqual({ uri: 'file:///docs/covers/b1-v2.jpg' });
    });

    it('删掉本地封面：退回色块', async () => {
      const { store } = await withLocal('b1-v1.jpg');
      const { queryByTestId, getByText } = render(<BookCover title="长夜行" bookId="b1" width={44} />);
      expect(queryByTestId('book-cover-local')).not.toBeNull();
      await act(async () => {
        await store.remove('b1');
      });
      expect(queryByTestId('book-cover-local')).toBeNull();
      expect(getByText('长夜')).toBeTruthy();
    });

    it('本地那张显示不出来（文件坏了）：退回色块', async () => {
      await withLocal('b1-v1.jpg');
      const { getByTestId, queryByTestId, getByText } = render(<BookCover title="长夜行" bookId="b1" width={44} />);
      fireEvent(getByTestId('book-cover-local'), 'error');
      expect(queryByTestId('book-cover-local')).toBeNull();
      expect(getByText('长夜')).toBeTruthy();
    });
  });

  it('框按 2:3 算高度', () => {
    const { toJSON } = render(<BookCover title="神女赋" width={44} />);
    const style = [toJSON()?.props.style].flat(3).filter(Boolean);
    expect(style).toEqual(expect.arrayContaining([expect.objectContaining({ width: 44, height: 66 })]));
  });
});
