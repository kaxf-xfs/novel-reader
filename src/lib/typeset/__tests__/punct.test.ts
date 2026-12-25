/* @jest-environment node */
import { normalizePunct } from '../punct';

describe('normalizePunct', () => {
  it('leaves already-clean text untouched', () => {
    const s = '他笑道：“你来了……”说完便转身——再没回头。';
    expect(normalizePunct(s)).toBe(s);
  });

  it('turns runs of ASCII dots into a proper ellipsis', () => {
    expect(normalizePunct('啊.....啊.....好')).toBe('啊……啊……好');
    expect(normalizePunct('哎呀......不行了')).toBe('哎呀……不行了');
    expect(normalizePunct('哈哈哈哈...')).toBe('哈哈哈哈……');
    expect(normalizePunct('啪......啪..')).toBe('啪……啪……');
    expect(normalizePunct('他愣住了。。。。')).toBe('他愣住了……');
  });

  it('does not touch dots inside numbers, latin text or urls', () => {
    expect(normalizePunct('版本 3.14 已发布')).toBe('版本 3.14 已发布');
    expect(normalizePunct('访问 https://example.com/a.b 即可')).toBe('访问 https://example.com/a.b 即可');
    expect(normalizePunct('Mr. Smith said e.g. this')).toBe('Mr. Smith said e.g. this');
  });

  it('fixes a half-width period that ends a Chinese sentence', () => {
    expect(normalizePunct('柜门大开.')).toBe('柜门大开。');
    expect(normalizePunct('“过于重要.”他说')).toBe('“过于重要。”他说');
    // 句中的半角点多半是作者的停顿写法，不乱猜
    expect(normalizePunct('那个.我是趁夜赶路')).toBe('那个.我是趁夜赶路');
  });

  it('widens commas, exclamation marks, colons and semicolons between Chinese text', () => {
    expect(normalizePunct('冲劲儿也更足,把自己')).toBe('冲劲儿也更足，把自己');
    expect(normalizePunct('淹没整片大地!”')).toBe('淹没整片大地！”');
    expect(normalizePunct('她甜甜笑道:“天底下')).toBe('她甜甜笑道：“天底下');
    expect(normalizePunct('一是粮;二是兵')).toBe('一是粮；二是兵');
    expect(normalizePunct('简体:https://a.com')).toBe('简体:https://a.com');
    expect(normalizePunct('共 1,000 人')).toBe('共 1,000 人');
  });

  it('widens a question mark only where it clearly ends a sentence', () => {
    expect(normalizePunct('这么快呢?')).toBe('这么快呢？');
    expect(normalizePunct('走对了?”见他')).toBe('走对了？”见他');
    expect(normalizePunct('什么?!')).toBe('什么？！');
    // GBK 转码丢了间隔号的「圣御·孔岫」会变成「圣御?孔岫」——不是问句，别动
    expect(normalizePunct('圣御?孔岫负手而立')).toBe('圣御?孔岫负手而立');
  });

  it('normalises dash variants to the Chinese em dash pair', () => {
    expect(normalizePunct('最爱的妻子──我啦')).toBe('最爱的妻子——我啦');
    expect(normalizePunct('传国之宝─雪玉')).toBe('传国之宝——雪玉');
    expect(normalizePunct('喔──舒服──馨儿')).toBe('喔——舒服——馨儿');
    expect(normalizePunct('用到了。--。')).toBe('用到了。——。');
    expect(normalizePunct('他———走了')).toBe('他——走了');
    expect(normalizePunct('a--b')).toBe('a--b');
  });

  it('turns straight double quotes into curly pairs', () => {
    expect(normalizePunct('"唔唔……"叶绮轻声低吟')).toBe('“唔唔……”叶绮轻声低吟');
    expect(normalizePunct('他狞笑:"好好好，果然是我"')).toBe('他狞笑：“好好好，果然是我”');
    expect(normalizePunct('女忙制止道：" 师兄，莫要胡闹"')).toBe('女忙制止道：“师兄，莫要胡闹”');
  });

  it('closes a lone trailing straight quote and opens a lone leading one', () => {
    expect(normalizePunct('妈妈好吗？"')).toBe('妈妈好吗？”');
    expect(normalizePunct('"此事说来话长')).toBe('“此事说来话长');
  });

  it('converts a long run of exclamation marks in one go', () => {
    expect(normalizePunct('不要啊!!!!!!!!!!')).toBe('不要啊！！！！！！！！！！');
    expect(normalizePunct('真的?!?!')).toBe('真的？！？！');
  });

  it('handles a line that is nothing but quoted dots', () => {
    expect(normalizePunct('"......"')).toBe('“……”');
  });

  it('lets one rule set up the next (comma first, then the dots after it)', () => {
    expect(normalizePunct('好,...走')).toBe('好，……走');
  });

  it('is idempotent', () => {
    // 后两个来自真实样本：整行只有引号包着的点；逗号转完才轮到后面的点
    const samples = ['啊.....啊...', '道:"好."', '妻子──我', '走对了?”', '圣御?孔岫', '"......"', '好,...走'];
    for (const s of samples) {
      const once = normalizePunct(s);
      expect(normalizePunct(once)).toBe(once);
    }
  });
});
