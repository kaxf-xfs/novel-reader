import type { Character, Relation } from '../codex';
import { rankCharacters } from '../codexRank';

function char(over: Partial<Character>): Character {
  return { name: 'X', aliases: [], identity: [], groups: [], firstChapterIdx: 0, ...over };
}

describe('rankCharacters', () => {
  it('puts the character with more events and relations first', () => {
    const chars = [
      char({ name: '路人' }),
      char({ name: '主角', events: [{ text: 'a', idx: 1 }, { text: 'b', idx: 2 }] }),
      char({ name: '配角' }),
    ];
    const rels: Relation[] = [
      { from: '主角', to: '配角', kind: '师徒', idx: 1 },
      { from: '主角', to: '路人', kind: '仇敌', idx: 1 },
    ];
    expect(rankCharacters(chars, rels).map((c) => c.name)).toEqual(['主角', '路人', '配角']);
  });

  it('breaks ties by firstChapterIdx asc then name, deterministically, without mutating input', () => {
    const chars = [
      char({ name: '丙', firstChapterIdx: 5 }),
      char({ name: '乙', firstChapterIdx: 1 }),
      char({ name: '甲', firstChapterIdx: 1 }),
    ];
    const copy = [...chars];
    const names = rankCharacters(chars, []).map((c) => c.name);
    expect(names).toEqual(['乙', '甲', '丙']);
    expect(chars).toEqual(copy);
    expect(rankCharacters(chars, []).map((c) => c.name)).toEqual(names);
  });

  it('counts identity and alias entries', () => {
    const chars = [
      char({ name: 'A' }),
      char({ name: 'B', identity: [{ text: 'x', idx: 0 }], aliases: [{ text: 'y', idx: 0 }] }),
    ];
    expect(rankCharacters(chars, [])[0].name).toBe('B');
  });
});
