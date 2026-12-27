import { chapterReadPercent, groupKeyOf, storyGroups } from '../chapterProgress';

describe('chapterReadPercent：本章阅读进度', () => {
  const base = { viewportH: 700, bodyStart: 20, bodyEnd: 1620 }; // 正文 1600pt，可滚 900pt

  it('正文顶部贴到屏幕顶是 0%', () => {
    expect(chapterReadPercent({ ...base, scrollY: 0 })).toBe(0);
    expect(chapterReadPercent({ ...base, scrollY: 20 })).toBe(0);
  });

  it('往下滚按滚动距离线性增长', () => {
    expect(chapterReadPercent({ ...base, scrollY: 245 })).toBe(25);
    expect(chapterReadPercent({ ...base, scrollY: 470 })).toBe(50);
    expect(chapterReadPercent({ ...base, scrollY: 695 })).toBe(75);
  });

  it('正文最后一行到屏幕底（滚到正文底部）是 100%，再往下翻行动卡保持 100%', () => {
    expect(chapterReadPercent({ ...base, scrollY: 920 })).toBe(100); // bodyEnd - viewportH
    expect(chapterReadPercent({ ...base, scrollY: 1400 })).toBe(100);
    expect(chapterReadPercent({ ...base, scrollY: 9999 })).toBe(100);
  });

  it('取最接近的整数，不出现 101 / 负数', () => {
    expect(chapterReadPercent({ ...base, scrollY: 24 })).toBe(0); // 0.44%
    expect(chapterReadPercent({ ...base, scrollY: 25 })).toBe(1); // 0.56%
    expect(chapterReadPercent({ ...base, scrollY: -500 })).toBe(0);
  });

  it('一屏放得下的短章直接算 100%', () => {
    expect(chapterReadPercent({ scrollY: 0, viewportH: 700, bodyStart: 20, bodyEnd: 320 })).toBe(100);
    expect(chapterReadPercent({ scrollY: 0, viewportH: 700, bodyStart: 20, bodyEnd: 720 })).toBe(100);
  });

  it('还没量到正文范围时返回 null（不显示错的百分比）', () => {
    expect(chapterReadPercent({ scrollY: 0, viewportH: 0, bodyStart: 20, bodyEnd: 1620 })).toBeNull();
    expect(chapterReadPercent({ scrollY: 0, viewportH: 700, bodyStart: 20, bodyEnd: 20 })).toBeNull();
    expect(chapterReadPercent({ scrollY: 0, viewportH: 700, bodyStart: 20, bodyEnd: 10 })).toBeNull();
    expect(chapterReadPercent({ scrollY: 0, viewportH: 700, bodyStart: Number.NaN, bodyEnd: 1620 })).toBeNull();
  });
});

describe('storyGroups：把列表项按章分组', () => {
  it('章节 / 已知章号的草稿按 c<章号> 分组，未知章号的草稿是一组 draft；intent 跳过', () => {
    const items = [
      { key: 'c2-head' },
      { key: 'c2-0' },
      { key: 'c2-1' },
      { key: 'intent' },
      { key: 'c3-head' },
      { key: 'c3-0' },
    ];
    expect(storyGroups(items)).toEqual([
      { key: 'c2', number: 2, startKey: 'c2-head' },
      { key: 'c3', number: 3, startKey: 'c3-head' },
    ]);
    expect(storyGroups([{ key: 'draft-head' }, { key: 'draft-0' }])).toEqual([{ key: 'draft', number: null, startKey: 'draft-head' }]);
  });

  it('组内第一项不是章名行时，startKey 用组内第一项', () => {
    expect(storyGroups([{ key: 'draft-0' }, { key: 'draft-1' }])).toEqual([{ key: 'draft', number: null, startKey: 'draft-0' }]);
  });

  it('groupKeyOf', () => {
    expect(groupKeyOf('c12-head')).toBe('c12');
    expect(groupKeyOf('c3-0')).toBe('c3');
    expect(groupKeyOf('draft-head')).toBe('draft');
    expect(groupKeyOf('intent')).toBeNull();
  });
});
