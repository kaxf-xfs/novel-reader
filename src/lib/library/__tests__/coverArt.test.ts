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

/** 创作区（电脑上 ai-writer 里自己在写的书），书名就是 ai-writer 里的小说名。 */
const WRITER = ['江山美人赋', '夏洛蒂娜女仆洋馆', '神女赋', '翻云覆雨'];

describe('getCoverArt · 创作区自写小说', () => {
  it('四本自写小说都有插画', () => {
    for (const title of WRITER) {
      expect(getCoverArt(title)).not.toBeNull();
    }
  });

  it('和书架九本加在一起，每本插画各不相同', () => {
    const all = [...NINE, ...WRITER];
    const sources = new Set(all.map((t) => JSON.stringify(getCoverArt(t))));
    expect(sources.size).toBe(all.length);
  });

  it('书名带括号或后缀也能对上', () => {
    expect(getCoverArt('《神女赋》')).toEqual(getCoverArt('神女赋'));
    expect(getCoverArt('翻云覆雨 第二部')).toEqual(getCoverArt('翻云覆雨'));
  });

  it('没做封面的默认小说继续用占位', () => {
    expect(getCoverArt('《创作中》默认小说')).toBeNull();
  });
});

describe('normalizeCoverTitle', () => {
  it('去括号、空白，统一大小写', () => {
    expect(normalizeCoverTitle('《 凡人 修仙传 》')).toBe('凡人修仙传');
    expect(normalizeCoverTitle('ABC')).toBe('abc');
  });
});
