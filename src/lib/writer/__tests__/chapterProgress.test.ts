import { chapterReadPercent, groupKeyOf, landOffset, storyGroups, type LandMetrics } from '../chapterProgress';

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

describe('landOffset：跳转落点（到章末 / 本章开头）', () => {
  const groups = storyGroups([{ key: 'c2-head' }, { key: 'c2-0' }, { key: 'c2-1' }, { key: 'c3-head' }, { key: 'c3-0' }]);
  const geom = new Map([
    ['c2-head', { y: 64, h: 90 }],
    ['c2-0', { y: 154, h: 900 }],
    ['c2-1', { y: 1054, h: 600 }],
    ['c3-head', { y: 1700, h: 90 }],
    ['c3-0', { y: 1790, h: 1200 }],
  ]);
  const m: LandMetrics = { groups, geom, contentH: 3600, padBottom: 90, footerH: 500, viewH: 700, endLead: 150, endTail: 150 };

  it('不是最后一章：本章末尾 = 最后一行停在离屏幕底 150 处（下面露出下一章开头），顶栏是 100%', () => {
    const y = landOffset({ kind: 'end', group: 'c2' }, m);
    expect(y).toBe(1700 - 700 + 150);
    expect(chapterReadPercent({ scrollY: y!, viewportH: 700, bodyStart: 64, bodyEnd: 1700 })).toBe(100);
  });

  it('列表最后一章：本章末尾就是收尾面板（行动卡）上面露一点正文，不是更后面的东西', () => {
    expect(landOffset({ kind: 'end', group: 'c3' }, m)).toBe(3600 - 90 - 500 - 150);
    expect(landOffset({ kind: 'footer' }, m)).toBe(3600 - 90 - 500 - 150);
  });

  it('本章开头 = 章名行的顶；从那一章排起时不用滚', () => {
    expect(landOffset({ kind: 'start', group: 'c3' }, m)).toBe(1700);
    expect(landOffset({ kind: 'top' }, m)).toBe(0);
  });

  it('一章不满一屏：末尾不会落到它开头的上面去', () => {
    const short = new Map(geom);
    short.set('c3-head', { y: 400, h: 90 });
    expect(landOffset({ kind: 'end', group: 'c2' }, { ...m, geom: short })).toBe(64);
  });

  it('还量不到（下一章章名没排出来、内容高度没报上来、没有这一章）返回 null，等下一次排版', () => {
    const partial = new Map(geom);
    partial.delete('c3-head');
    expect(landOffset({ kind: 'end', group: 'c2' }, { ...m, geom: partial })).toBeNull();
    expect(landOffset({ kind: 'start', group: 'c3' }, { ...m, geom: partial })).toBeNull();
    expect(landOffset({ kind: 'footer' }, { ...m, contentH: 0 })).toBeNull();
    expect(landOffset({ kind: 'end', group: 'c9' }, m)).toBeNull();
  });
});
