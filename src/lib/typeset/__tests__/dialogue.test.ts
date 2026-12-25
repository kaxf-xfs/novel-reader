/* @jest-environment node */
import { splitDialogue } from '../dialogue';

const join = (text: string) =>
  splitDialogue(text)
    .map((s) => (s.dialogue ? `[${s.text}]` : s.text))
    .join('');

describe('splitDialogue', () => {
  it('returns a single narration span when there is no quote', () => {
    expect(splitDialogue('天色渐暗，山道上只剩他一个人。')).toEqual([
      { text: '天色渐暗，山道上只剩他一个人。', dialogue: false },
    ]);
  });

  it('marks curly-quoted speech, quotes included', () => {
    expect(join('他笑道：“你来了。”说完便转身。')).toBe('他笑道：[“你来了。”]说完便转身。');
  });

  it('marks corner-bracket speech (「」 and 『』)', () => {
    expect(join('「师兄，莫要胡闹。」她低声道。')).toBe('[「师兄，莫要胡闹。」]她低声道。');
    expect(join('『还在吗？』')).toBe('[『还在吗？』]');
  });

  it('handles several speeches in one paragraph', () => {
    expect(join('“走。”他说，“现在就走！”')).toBe('[“走。”]他说，[“现在就走！”]');
  });

  it('keeps nested quotes inside one dialogue span', () => {
    expect(join('“他只说了一句‘等我’，就走了。”')).toBe('[“他只说了一句‘等我’，就走了。”]');
    expect(join('「他说『等我』，然后走了。」')).toBe('[「他说『等我』，然后走了。」]');
  });

  it('treats an unclosed opening quote as dialogue to the end of the paragraph', () => {
    // 长对白分段：每段以“开头，只有最后一段才有”
    expect(join('“此事说来话长，要从十年前讲起。')).toBe('[“此事说来话长，要从十年前讲起。]');
  });

  it('ignores a stray closing quote', () => {
    expect(join('他点了点头。”然后离开。')).toBe('他点了点头。”然后离开。');
  });

  it('pairs straight double quotes alternately', () => {
    expect(join('"唔唔……"叶绮轻声低吟。')).toBe('["唔唔……"]叶绮轻声低吟。');
  });

  it('does not colour a short quoted name in the middle of narration', () => {
    // 专名引用，不是说话
    expect(join('他决定到晨月旗下的“鸣玉阁”寻求帮助。')).toBe('他决定到晨月旗下的“鸣玉阁”寻求帮助。');
    expect(join('这便是所谓的「筑基」了。')).toBe('这便是所谓的「筑基」了。');
  });

  it('still colours short speech that follows a speech lead-in or starts the paragraph', () => {
    expect(join('她应了一声：“嗯”')).toBe('她应了一声：[“嗯”]');
    expect(join('“嗯”他点头。')).toBe('[“嗯”]他点头。');
    expect(join('他低喝道，“走”')).toBe('他低喝道，[“走”]');
  });

  it('colours a short quote that follows a finished sentence or ends the paragraph', () => {
    expect(join('他怒喝一声。“滚”')).toBe('他怒喝一声。[“滚”]');
    expect(join('“好。”他说。“嗯”她点头。')).toBe('[“好。”]他说。[“嗯”]她点头。');
    expect(join('她应了一声“嗯”')).toBe('她应了一声[“嗯”]');
  });

  it('treats a second opening quote in closing position as the closing quote', () => {
    // 盗版文本里左右引号不分
    expect(join('“你好“，他说。然后转身走了。')).toBe('[“你好“]，他说。然后转身走了。');
    expect(join('“走吧“')).toBe('[“走吧“]');
    // 真正的嵌套（后面跟着字）不受影响
    expect(join('“他说“等我”就走了。”')).toBe('[“他说“等我”就走了。”]');
  });

  it('colours short quotes that carry sentence punctuation', () => {
    expect(join('众人齐声喝道“好！”声震屋瓦。')).toBe('众人齐声喝道[“好！”]声震屋瓦。');
  });

  it('never loses or duplicates characters', () => {
    const samples = [
      '“走。”他说，“现在就走！”',
      '他决定到“鸣玉阁”寻求帮助，“但愿来得及。”',
      '””“「『’‘',
      '',
    ];
    for (const s of samples) {
      expect(splitDialogue(s).map((x) => x.text).join('')).toBe(s);
    }
  });

  it('returns an empty list for an empty string', () => {
    expect(splitDialogue('')).toEqual([]);
  });
});
