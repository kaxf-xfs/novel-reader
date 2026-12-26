import { getCoverArt, normalizeCoverTitle } from '../coverArt';

const NINE = [
  '春秋风华录',
  '如影逐形',
  '昊天传',
  '凡人修仙传',
  '魔天记',
  '晚明',
  '龙魂侠影',
  '无职转生：剑，魔法帽与恋爱系统',
  '风月大陆',
];

describe('getCoverArt', () => {
  it('九本定稿书都有插画', () => {
    for (const title of NINE) {
      expect(getCoverArt(title)).not.toBeNull();
    }
  });

  it('每本插画各不相同（没有对错图）', () => {
    const sources = new Set(NINE.map((t) => JSON.stringify(getCoverArt(t))));
    expect(sources.size).toBe(NINE.length);
  });

  it('没有插画的书返回 null，继续用占位封面', () => {
    expect(getCoverArt('测试小说')).toBeNull();
    expect(getCoverArt('')).toBeNull();
    expect(getCoverArt('《》')).toBeNull();
  });

  it('忽略导入时可能残留的书名括号、空白和标点', () => {
    expect(getCoverArt('《昊天传》')).toEqual(getCoverArt('昊天传'));
    expect(getCoverArt('《春秋风华录》 ')).toEqual(getCoverArt('春秋风华录'));
    expect(getCoverArt('无职转生:剑,魔法帽与恋爱系统')).toEqual(getCoverArt('无职转生：剑，魔法帽与恋爱系统'));
  });

  it('文件名带作者、版本后缀时按书名开头也能对上', () => {
    expect(getCoverArt('昊天传 作者：瘦不了')).toEqual(getCoverArt('昊天传'));
    expect(getCoverArt('凡人修仙传（精校版）')).toEqual(getCoverArt('凡人修仙传'));
    expect(getCoverArt('无职转生 同人')).toEqual(getCoverArt('无职转生：剑，魔法帽与恋爱系统'));
  });

  it('简称「无职转生」也能对上同人那本', () => {
    expect(getCoverArt('无职转生')).toEqual(getCoverArt('无职转生：剑，魔法帽与恋爱系统'));
  });
});

describe('normalizeCoverTitle', () => {
  it('去括号、空白，统一大小写', () => {
    expect(normalizeCoverTitle('《 凡人 修仙传 》')).toBe('凡人修仙传');
    expect(normalizeCoverTitle('ABC')).toBe('abc');
  });
});
