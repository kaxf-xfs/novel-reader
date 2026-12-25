/* @jest-environment node */
import { TYPESET_OFF, typesetBlock, type TypesetOptions } from '../index';

const ALL: TypesetOptions = { layout: true, dialogue: true, cleanup: true };

describe('typesetBlock', () => {
  describe('with everything off', () => {
    it('passes a title through untouched', () => {
      expect(typesetBlock('第一章 开始', true, TYPESET_OFF)).toEqual({ kind: 'rawHeading', text: '第一章 开始' });
    });

    it('passes a paragraph through as one plain run', () => {
      expect(typesetBlock('他说:"好..."', false, TYPESET_OFF)).toEqual({
        kind: 'paragraph',
        runs: [{ text: '他说:"好..."', dialogue: false, match: false }],
      });
    });

    it('does not turn divider or watermark lines into anything special', () => {
      expect(typesetBlock('＊＊＊＊＊＊', false, TYPESET_OFF).kind).toBe('paragraph');
      expect(typesetBlock('本文下载自某站(EXAMPLE.COM)', false, TYPESET_OFF).kind).toBe('paragraph');
    });
  });

  it('parses the title into heading parts when layout is on', () => {
    expect(typesetBlock('第一章 开始', true, ALL)).toEqual({
      kind: 'heading',
      parts: { kind: 'chapter', eyebrow: '第一章', title: '开始' },
    });
  });

  it('never treats the title block as a divider or watermark', () => {
    expect(typesetBlock('————', true, ALL).kind).toBe('heading');
    expect(typesetBlock('www.example.com', true, ALL).kind).toBe('heading');
  });

  it('turns a symbol-only line into a divider when layout is on', () => {
    expect(typesetBlock('※　　　　　　　※　　　', false, ALL)).toEqual({ kind: 'divider' });
    expect(typesetBlock('※　　　　　　　※　　　', false, { ...ALL, layout: false }).kind).toBe('paragraph');
  });

  it('hides a site watermark line when cleanup is on', () => {
    const line = '更多精校小说尽在知轩藏书下载：https://zxcs.zip/';
    expect(typesetBlock(line, false, ALL)).toEqual({ kind: 'hidden' });
    expect(typesetBlock(line, false, { ...ALL, cleanup: false }).kind).toBe('paragraph');
  });

  it('still shows a watermark line the reader searched for', () => {
    const node = typesetBlock('本文下载自某站(EXAMPLE.COM)', false, ALL, 'example');
    expect(node.kind).toBe('paragraph');
  });

  it('normalises punctuation before splitting dialogue', () => {
    expect(typesetBlock('他狞笑:"好好好..."', false, ALL)).toEqual({
      kind: 'paragraph',
      runs: [
        { text: '他狞笑：', dialogue: false, match: false },
        { text: '“好好好……”', dialogue: true, match: false },
      ],
    });
  });

  it('keeps dialogue colouring off when only cleanup is on', () => {
    expect(typesetBlock('他说:"好."', false, { layout: false, dialogue: false, cleanup: true })).toEqual({
      kind: 'paragraph',
      runs: [{ text: '他说：“好。”', dialogue: false, match: false }],
    });
  });

  it('overlays search highlight on top of dialogue spans, even across a quote boundary', () => {
    const node = typesetBlock('他说：“剑气纵横。”', false, ALL, '：“剑气');
    expect(node).toEqual({
      kind: 'paragraph',
      runs: [
        { text: '他说', dialogue: false, match: false },
        { text: '：', dialogue: false, match: true },
        { text: '“剑气', dialogue: true, match: true },
        { text: '纵横。”', dialogue: true, match: false },
      ],
    });
  });

  it('runs always concatenate back to the displayed text', () => {
    const node = typesetBlock('“走。”他说，“现在就走！”', false, ALL, '走');
    if (node.kind !== 'paragraph') throw new Error('expected paragraph');
    expect(node.runs.map((r) => r.text).join('')).toBe('“走。”他说，“现在就走！”');
    expect(node.runs.filter((r) => r.match).map((r) => r.text)).toEqual(['走', '走']);
  });
});
