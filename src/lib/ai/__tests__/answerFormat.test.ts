/** parseAnswer：轻格式 + 出处标记解析；越界出处必须被丢掉；流式半截不出乱码。 */
import { answerPlainText, parseAnswer } from '../answerFormat';

const texts = (spans: { type: string; text?: string }[]) => spans.filter((s) => s.type === 'text').map((s) => s.text).join('');

describe('parseAnswer', () => {
  it('splits paragraphs, bullets and ordered items; drops blank lines and rules', () => {
    const p = parseAnswer('第一段。\n\n- 甲\n* 乙\n1. 丙\n2、丁\n---\n最后一段', 99);
    expect(p.blocks.map((b) => b.type)).toEqual(['paragraph', 'bullet', 'bullet', 'ordered', 'ordered', 'paragraph']);
    expect(p.blocks[3].marker).toBe('1');
    expect(p.blocks[4].marker).toBe('2');
    expect(texts(p.blocks[1].spans)).toBe('甲');
  });

  it('renders **bold** and turns headings into bold paragraphs (no stray # or *)', () => {
    const p = parseAnswer('他是**韩立**，主角。\n## 小结\n用了`长春功`', 99);
    expect(p.blocks[0].spans).toEqual([
      { type: 'text', text: '他是', bold: false },
      { type: 'text', text: '韩立', bold: true },
      { type: 'text', text: '，主角。', bold: false },
    ]);
    expect(p.blocks[1]).toEqual({ type: 'paragraph', spans: [{ type: 'text', text: '小结', bold: true }] });
    expect(texts(p.blocks[2].spans)).toBe('用了长春功');
  });

  it('turns 〔N〕 into citations numbered by first appearance, reusing the number for the same chapter', () => {
    const p = parseAnswer('他拜入七玄门〔3〕，后来学医〔15〕。\n- 师父是墨大夫〔3〕', 20);
    expect(p.citations).toEqual([2, 14]);
    expect(p.blocks[0].spans).toEqual([
      { type: 'text', text: '他拜入七玄门', bold: false },
      { type: 'cite', chapterIdx: 2, ordinal: 1 },
      { type: 'text', text: '，后来学医', bold: false },
      { type: 'cite', chapterIdx: 14, ordinal: 2 },
      { type: 'text', text: '。', bold: false },
    ]);
    expect(p.blocks[1].spans[1]).toEqual({ type: 'cite', chapterIdx: 2, ordinal: 1 });
  });

  it('accepts the citation variants models actually produce', () => {
    const p = parseAnswer('甲〔3、15〕乙〔第7章〕丙[9]丁[10, 11]戊〔3〕〔3〕', 20);
    expect(p.citations).toEqual([2, 14, 6, 8, 9, 10]);
    // 紧挨着的重复标记只留一个
    const tail = p.blocks[0].spans.slice(-1)[0];
    expect(tail).toEqual({ type: 'cite', chapterIdx: 2, ordinal: 1 });
    expect(p.blocks[0].spans.filter((s) => s.type === 'cite' && s.chapterIdx === 2)).toHaveLength(2);
  });

  it('SPOILER GUARD: drops citations beyond the reader’s current chapter and never shows their number', () => {
    const p = parseAnswer('已读的事〔5〕，还没读到的事〔88〕〔0〕。', 9);
    expect(p.citations).toEqual([4]);
    const flat = JSON.stringify(p);
    expect(flat).not.toContain('88');
    expect(texts(p.blocks[0].spans)).toBe('已读的事，还没读到的事。');
  });

  it('maxCitableIdx = -1 renders no citations at all', () => {
    const p = parseAnswer('内容〔1〕', -1);
    expect(p.citations).toEqual([]);
    expect(texts(p.blocks[0].spans)).toBe('内容');
  });

  it('leaves ordinary 〔括注〕 and non-numeric brackets alone', () => {
    const p = parseAnswer('他说〔笑〕没事 [注] 好', 20);
    expect(p.citations).toEqual([]);
    expect(texts(p.blocks[0].spans)).toBe('他说〔笑〕没事 [注] 好');
  });

  it('streaming: hides a half-written citation and treats an unclosed ** as bold-in-progress', () => {
    const half = parseAnswer('他拜入七玄门〔1', 20, true);
    expect(texts(half.blocks[0].spans)).toBe('他拜入七玄门');
    const bold = parseAnswer('主角是**韩', 20, true);
    expect(bold.blocks[0].spans).toEqual([
      { type: 'text', text: '主角是', bold: false },
      { type: 'text', text: '韩', bold: true },
    ]);
    expect(JSON.stringify(bold)).not.toContain('*');
    // 非流式时不裁（完整回答里孤立的〔1 是模型的笔误，原样显示总比吞字好）
    expect(texts(parseAnswer('见〔1', 20, false).blocks[0].spans)).toBe('见〔1');
  });

  it('drops a line that consisted only of out-of-range citations', () => {
    expect(parseAnswer('正文\n〔99〕', 5).blocks).toHaveLength(1);
  });

  it('empty / whitespace input yields no blocks', () => {
    expect(parseAnswer('', 5).blocks).toEqual([]);
    expect(parseAnswer('  \n\n ', 5).blocks).toEqual([]);
  });
});

describe('answerPlainText', () => {
  it('strips formatting and citation marks', () => {
    expect(answerPlainText('**韩立**拜师〔3〕\n- 学医〔15〕\n1. 下山')).toBe('韩立拜师\n· 学医\n1. 下山');
  });
});
