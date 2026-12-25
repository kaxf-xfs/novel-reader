/* @jest-environment node */
import { parseHeading } from '../heading';

describe('parseHeading', () => {
  it('splits 第X章 + 章名 into ordinal eyebrow and title', () => {
    expect(parseHeading('第一章 荒唐梦境')).toEqual({ kind: 'chapter', eyebrow: '第一章', title: '荒唐梦境' });
    expect(parseHeading('第476章 何以止战？')).toEqual({ kind: 'chapter', eyebrow: '第476章', title: '何以止战？' });
    expect(parseHeading('第一千二百一十九章 灵根与五行合一')).toEqual({
      kind: 'chapter',
      eyebrow: '第一千二百一十九章',
      title: '灵根与五行合一',
    });
  });

  it('handles titles glued to the ordinal with no space', () => {
    expect(parseHeading('第1章开幕：正在前往，布耶纳村！')).toEqual({
      kind: 'chapter',
      eyebrow: '第1章',
      title: '开幕：正在前往，布耶纳村！',
    });
  });

  it('strips the separator after 第X回：', () => {
    expect(parseHeading('第三回：游龙戏蝶')).toEqual({ kind: 'chapter', eyebrow: '第三回', title: '游龙戏蝶' });
    expect(parseHeading('第12話　再会')).toEqual({ kind: 'chapter', eyebrow: '第12話', title: '再会' });
  });

  it('uses the ordinal itself as the title when the chapter has no name', () => {
    expect(parseHeading('第一章')).toEqual({ kind: 'chapter', title: '第一章' });
    expect(parseHeading('第60章')).toEqual({ kind: 'chapter', title: '第60章' });
  });

  it('keeps part markers like （下） with the name', () => {
    expect(parseHeading('第15章 名器玉寒（下）')).toEqual({ kind: 'chapter', eyebrow: '第15章', title: '名器玉寒（下）' });
  });

  it('recognises volume headings', () => {
    expect(parseHeading('第一卷 七玄门风云')).toEqual({ kind: 'volume', eyebrow: '第一卷', title: '七玄门风云' });
    expect(parseHeading('第一集 江湖血路')).toEqual({ kind: 'volume', eyebrow: '第一集', title: '江湖血路' });
    expect(parseHeading('第二卷')).toEqual({ kind: 'volume', title: '第二卷' });
  });

  it('does not split a volume marker with a one-character tail (第七集完)', () => {
    expect(parseHeading('第七集完')).toEqual({ kind: 'volume', title: '第七集完' });
  });

  it('folds 卷章同行 lines into a breadcrumb eyebrow', () => {
    expect(parseHeading('第三集 禹州篇 第四章 再见丽蝶')).toEqual({
      kind: 'chapter',
      eyebrow: '第三集 · 禹州篇 · 第四章',
      title: '再见丽蝶',
    });
    expect(parseHeading('第十八集 第一章 殡殿灵前')).toEqual({
      kind: 'chapter',
      eyebrow: '第十八集 · 第一章',
      title: '殡殿灵前',
    });
    expect(parseHeading('第一集 天风之战 楔 子')).toEqual({
      kind: 'chapter',
      eyebrow: '第一集 · 天风之战',
      title: '楔子',
    });
  });

  it('treats 楔子 / 序 / 后记 as special one-off headings', () => {
    expect(parseHeading('楔子')).toEqual({ kind: 'special', title: '楔子' });
    expect(parseHeading('楔 子')).toEqual({ kind: 'special', title: '楔子' });
    expect(parseHeading('序')).toEqual({ kind: 'special', title: '序' });
    expect(parseHeading('番外：十年之后')).toEqual({ kind: 'special', eyebrow: '番外', title: '十年之后' });
  });

  it('leaves anything else untouched as a plain heading', () => {
    expect(parseHeading('  测试小说  ')).toEqual({ kind: 'plain', title: '测试小说' });
    expect(parseHeading('序幕拉开的那一天')).toEqual({ kind: 'plain', title: '序幕拉开的那一天' });
  });

  it('normalises full-width spaces and runs of whitespace', () => {
    expect(parseHeading('第三章　　红骑军团')).toEqual({ kind: 'chapter', eyebrow: '第三章', title: '红骑军团' });
  });
});
