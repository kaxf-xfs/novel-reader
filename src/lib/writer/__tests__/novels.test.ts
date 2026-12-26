import { novelActivity, sortNovelsByActivity } from '../novels';
import type { Novel, NovelSession } from '../types';

const novels: Novel[] = [
  { id: 'a', name: '甲', createdAt: '2026-03-01T00:00:00Z' },
  { id: 'b', name: '乙', createdAt: '2026-06-01T00:00:00Z' },
  { id: 'c', name: '丙', createdAt: '2026-01-01T00:00:00Z' },
];
const sess = (novelId: string, createdAt: string): NovelSession => ({ id: `${novelId}-${createdAt}`, novelId, name: '存档', createdAt, chapterCount: 0 });

describe('书按最近活动排（追加 4）', () => {
  it('什么都不知道时按书的创建时间，新的在前', () => {
    expect(sortNovelsByActivity(novels, { saves: [], sessions: {} }).map((n) => n.id)).toEqual(['b', 'a', 'c']);
  });

  it('手机上刚打开过 / 写过的那本排最前', () => {
    const t = Date.parse('2026-12-25T08:00:00Z');
    expect(sortNovelsByActivity(novels, { saves: [{ novelId: 'c', openedAt: t }], sessions: {} }).map((n) => n.id)).toEqual(['c', 'b', 'a']);
    expect(sortNovelsByActivity(novels, { saves: [{ novelId: 'a', openedAt: 0, activeAt: t }], sessions: {} })[0].id).toBe('a');
  });

  it('新建的存档也算活动（存档列表的建立时间）', () => {
    const r = sortNovelsByActivity(novels, { saves: [], sessions: { c: [sess('c', '2026-01-02T00:00:00Z'), sess('c', '2026-12-20T00:00:00Z')] } });
    expect(r.map((n) => n.id)).toEqual(['c', 'b', 'a']);
  });

  it('取几样里最新的；坏日期当 0；一样新时保持原顺序', () => {
    expect(novelActivity({ id: 'x', name: 'x', createdAt: 'oops' }, { saves: [], sessions: {} })).toBe(0);
    const same: Novel[] = [
      { id: 'p', name: 'p', createdAt: '' },
      { id: 'q', name: 'q', createdAt: '' },
    ];
    expect(sortNovelsByActivity(same, { saves: [], sessions: {} }).map((n) => n.id)).toEqual(['p', 'q']);
    expect(novelActivity(novels[0], { saves: [{ novelId: 'a', openedAt: 5, activeAt: 9 }], sessions: { a: [sess('a', '1970-01-01T00:00:00.007Z')] } })).toBe(
      Date.parse('2026-03-01T00:00:00Z'),
    );
  });
});
