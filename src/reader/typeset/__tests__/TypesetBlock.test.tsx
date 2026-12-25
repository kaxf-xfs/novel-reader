import { render } from '@testing-library/react-native';

import { DEFAULT_SETTINGS } from '../../../lib/settings/settings';
import { computeReaderStyles } from '../../../lib/settings/styles';
import { TYPESET_OFF, type TypesetOptions } from '../../../lib/typeset';
import { dialogueColor } from '../../../lib/typeset/palette';
import { TypesetBlock } from '../TypesetBlock';

const rs = computeReaderStyles(DEFAULT_SETTINGS);
const ALL: TypesetOptions = { layout: true, dialogue: true, cleanup: true };

function renderBlock(text: string, isTitle: boolean, options: TypesetOptions, highlightTerm: string | null = null) {
  return render(
    <TypesetBlock text={text} isTitle={isTitle} rs={rs} options={options} highlightTerm={highlightTerm} />,
  );
}

describe('TypesetBlock', () => {
  it('renders exactly the old output when every switch is off', () => {
    const title = renderBlock('第一章 开始', true, TYPESET_OFF);
    expect(title.getByText('第一章 开始')).toHaveStyle({ fontWeight: '600', marginTop: 28, marginBottom: 16 });
    expect(title.queryByTestId('typeset-heading')).toBeNull();

    const para = renderBlock('他说:"好..."', false, TYPESET_OFF);
    expect(para.getByText('　　他说:"好..."')).toBeTruthy();
  });

  it('splits the heading into an eyebrow and a larger title', () => {
    const { getByTestId } = renderBlock('第四百七十六章 何以止战？', true, ALL);
    expect(getByTestId('typeset-eyebrow')).toHaveTextContent('第四百七十六章');
    expect(getByTestId('typeset-title')).toHaveTextContent('何以止战？');
    // 章名比正文大，序号比正文小
    const body = rs.paragraph.fontSize;
    expect(getByTestId('typeset-title').props.style).toEqual(
      expect.arrayContaining([expect.objectContaining({ fontSize: Math.round(body * 1.5) })]),
    );
    expect(getByTestId('typeset-eyebrow').props.style).toEqual(
      expect.arrayContaining([expect.objectContaining({ fontSize: Math.round(body * 0.72) })]),
    );
  });

  it('reads the heading out as one phrase for VoiceOver', () => {
    const { getByTestId } = renderBlock('第一章 开始', true, ALL);
    expect(getByTestId('typeset-heading').props.accessibilityLabel).toBe('第一章 开始');
  });

  it('omits the eyebrow when the chapter has no name', () => {
    const { getByTestId, queryByTestId } = renderBlock('第60章', true, ALL);
    expect(queryByTestId('typeset-eyebrow')).toBeNull();
    expect(getByTestId('typeset-title')).toHaveTextContent('第60章');
  });

  it('centres volume headings', () => {
    const { getByTestId } = renderBlock('第一卷 七玄门风云', true, ALL);
    expect(getByTestId('typeset-heading')).toHaveStyle({ alignItems: 'center' });
    expect(getByTestId('typeset-title')).toHaveStyle({ textAlign: 'center' });
  });

  it('draws a symbol-only line as a divider instead of text', () => {
    const { getByTestId, queryByText } = renderBlock('＊＊＊＊＊＊＊＊', false, ALL);
    // 装饰对读屏隐藏，所以要带上 includeHiddenElements 才查得到。
    expect(getByTestId('typeset-divider', { includeHiddenElements: true })).toBeTruthy();
    expect(queryByText(/＊/)).toBeNull();
  });

  it('renders nothing for a site watermark line', () => {
    const { toJSON } = renderBlock('更多精校小说尽在知轩藏书下载：https://zxcs.zip/', false, ALL);
    expect(toJSON()).toBeNull();
  });

  it('colours dialogue and leaves narration in the body colour', () => {
    const { getByText } = renderBlock('他笑道：“你来了。”说完便转身。', false, ALL);
    expect(getByText('“你来了。”')).toHaveStyle({ color: dialogueColor(rs.theme) });
    expect(getByText('他笑道：').props.style).not.toEqual(
      expect.arrayContaining([expect.objectContaining({ color: dialogueColor(rs.theme) })]),
    );
  });

  it('keeps the two-character indent and a single text node for a plain paragraph', () => {
    const { getByText } = renderBlock('天色渐暗，山道上只剩他一个人。', false, ALL);
    expect(getByText('　　天色渐暗，山道上只剩他一个人。')).toHaveStyle({
      fontSize: rs.paragraph.fontSize,
      lineHeight: rs.paragraph.lineHeight,
    });
  });

  it('shows normalised punctuation', () => {
    const { getByText } = renderBlock('啊.....好', false, { ...TYPESET_OFF, cleanup: true });
    expect(getByText('　　啊……好')).toBeTruthy();
  });

  it('highlights a search hit with the accent wash', () => {
    const { getByText } = renderBlock('他周身腾起一层剑气，直逼面门。', false, ALL, '剑气');
    expect(JSON.stringify(getByText('剑气').props.style)).toContain('rgba');
  });
});
