import { render } from '@testing-library/react-native';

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

  it('框按 2:3 算高度', () => {
    const { toJSON } = render(<BookCover title="神女赋" width={44} />);
    const style = [toJSON()?.props.style].flat(3).filter(Boolean);
    expect(style).toEqual(expect.arrayContaining([expect.objectContaining({ width: 44, height: 66 })]));
  });
});
