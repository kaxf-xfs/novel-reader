/* @jest-environment node */
import { buildSections, sectionIndexOf, type AtlasChapter } from '../sections';

/** n 个连续章节，每章 size 字节；overrides 可改某几章的标题和层级。 */
function book(
  n: number,
  size = 3000,
  overrides: Record<number, Partial<AtlasChapter>> = {},
): AtlasChapter[] {
  const out: AtlasChapter[] = [];
  let cursor = 0;
  for (let i = 0; i < n; i++) {
    const o = overrides[i] ?? {};
    const bytes = o.byteEnd != null && o.byteStart != null ? o.byteEnd - o.byteStart : size;
    out.push({
      index: i,
      title: o.title ?? `第${i + 1}章 标题${i + 1}`,
      level: o.level ?? 1,
      byteStart: cursor,
      byteEnd: cursor + bytes,
    });
    cursor += bytes;
  }
  return out;
}

describe('buildSections', () => {
  it('returns nothing for an empty book', () => {
    expect(buildSections([])).toEqual([]);
  });

  it('keeps a short book as one section', () => {
    const s = buildSections(book(40));
    expect(s).toHaveLength(1);
    expect(s[0]).toMatchObject({ title: '全书', first: 0, last: 39, chapterCount: 40, bytes: 40 * 3000 });
  });

  it('groups chapters under volume headings (level 0)', () => {
    const chapters = book(10, 3000, {
      0: { title: '第一卷 七玄门风云', level: 0 },
      4: { title: '第二卷 初踏修仙路', level: 0 },
    });
    const s = buildSections(chapters);
    expect(s.map((x) => [x.title, x.first, x.last])).toEqual([
      ['第一卷 七玄门风云', 0, 3],
      ['第二卷 初踏修仙路', 4, 9],
    ]);
    expect(s[0].bytes).toBe(4 * 3000);
    expect(s[1].bytes).toBe(6 * 3000);
    // 给人看的章数不算卷标题那一条
    expect(s.map((x) => x.chapterCount)).toEqual([3, 5]);
  });

  it('puts chapters before the first volume into a 开篇 section', () => {
    const chapters = book(8, 3000, {
      0: { title: '楔子' },
      1: { title: '序' },
      2: { title: '第一卷 起', level: 0 },
      5: { title: '第二卷 承', level: 0 },
    });
    expect(buildSections(chapters).map((x) => [x.title, x.first, x.last])).toEqual([
      ['开篇', 0, 1],
      ['第一卷 起', 2, 4],
      ['第二卷 承', 5, 7],
    ]);
  });

  it('folds a stub volume marker (第七集完) into the previous section', () => {
    const chapters = book(9, 3000, {
      0: { title: '第一集 江湖血路', level: 0 },
      4: { title: '第一集完', level: 0, byteStart: 0, byteEnd: 30 },
      5: { title: '第二集 风云再起', level: 0 },
    });
    expect(buildSections(chapters).map((x) => [x.title, x.first, x.last])).toEqual([
      ['第一集 江湖血路', 0, 4],
      ['第二集 风云再起', 5, 8],
    ]);
  });

  it('groups 卷章同行 titles by their volume prefix', () => {
    const titles = [
      '第一集 天风之战 楔 子',
      '第一集 天风之战 第一章 归来',
      '第一集 天风之战 第二章 夜袭',
      '第二集 禹州篇 第一章 入城',
      '第二集 禹州篇 第二章 再见丽蝶',
      '第三集 第一章 殡殿灵前',
    ];
    const chapters = book(titles.length, 3000, Object.fromEntries(titles.map((t, i) => [i, { title: t }])));
    expect(buildSections(chapters).map((x) => [x.title, x.first, x.last])).toEqual([
      ['第一集 天风之战', 0, 2],
      ['第二集 禹州篇', 3, 4],
      ['第三集', 5, 5],
    ]);
  });

  it('cuts a long flat book into even runs with readable range titles', () => {
    const s = buildSections(book(1591));
    expect(s.length).toBeGreaterThanOrEqual(6);
    expect(s.length).toBeLessThanOrEqual(24);
    expect(s[0]).toMatchObject({ title: '第 1–100 章', first: 0, last: 99 });
    expect(s[s.length - 1].last).toBe(1590);
    expect(s[s.length - 1].title).toBe('第 1501–1591 章');
  });

  it('uses a bigger run size for very long flat books so the list stays short', () => {
    const s = buildSections(book(6000, 10));
    expect(s.length).toBeLessThanOrEqual(24);
    expect(s[0].title).toBe('第 1–500 章');
  });

  it('splits an oversized volume evenly so no section draws more than 500 bars', () => {
    const chapters = book(1300, 3000, {
      0: { title: '第一卷 甲', level: 0 },
      1200: { title: '第二卷 乙', level: 0 },
    });
    const s = buildSections(chapters);
    expect(s.map((x) => [x.title, x.first, x.last])).toEqual([
      ['第一卷 甲 · 1/3', 0, 399],
      ['第一卷 甲 · 2/3', 400, 799],
      ['第一卷 甲 · 3/3', 800, 1199],
      ['第二卷 乙', 1200, 1299],
    ]);
    // 卷标题只在第一段里占一条
    expect(s.map((x) => x.chapterCount)).toEqual([399, 400, 400, 99]);
  });

  it('never lets a section exceed 500 records, even for a 20,000-chapter flat book', () => {
    const s = buildSections(book(20000, 10));
    expect(Math.max(...s.map((x) => x.last - x.first + 1))).toBeLessThanOrEqual(500);
    expect(s[s.length - 1].last).toBe(19999);
  });

  it('covers every chapter exactly once, in order', () => {
    for (const chapters of [
      book(1),
      book(61),
      book(2463, 100, { 0: { level: 0, title: '第一卷 甲' }, 900: { level: 0, title: '第二卷 乙' } }),
    ]) {
      const s = buildSections(chapters);
      expect(s[0].first).toBe(0);
      expect(s[s.length - 1].last).toBe(chapters.length - 1);
      for (let i = 1; i < s.length; i++) expect(s[i].first).toBe(s[i - 1].last + 1);
      const total = chapters[chapters.length - 1].byteEnd;
      expect(s.reduce((sum, x) => sum + x.bytes, 0)).toBe(total);
    }
  });
});

describe('sectionIndexOf', () => {
  const s = buildSections(book(250));

  it('finds the section holding a chapter', () => {
    expect(sectionIndexOf(s, 0)).toBe(0);
    expect(sectionIndexOf(s, 49)).toBe(0);
    expect(sectionIndexOf(s, 50)).toBe(1);
    expect(sectionIndexOf(s, 249)).toBe(s.length - 1);
  });

  it('clamps out-of-range chapters to the nearest section', () => {
    expect(sectionIndexOf(s, -5)).toBe(0);
    expect(sectionIndexOf(s, 9999)).toBe(s.length - 1);
    expect(sectionIndexOf([], 3)).toBe(-1);
  });
});
