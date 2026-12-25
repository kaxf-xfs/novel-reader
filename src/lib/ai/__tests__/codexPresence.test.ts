import type { Character } from '../codex';
import { charactersInText } from '../codexPresence';

function char(over: Partial<Character>): Character {
  return { name: 'X', aliases: [], identity: [], groups: [], firstChapterIdx: 0, ...over };
}

describe('charactersInText', () => {
  const chars = [
    char({ name: '韩立', aliases: [{ text: '韩师弟', idx: 0 }] }),
    char({ name: '墨大夫' }),
    char({ name: '李', aliases: [{ text: '老', idx: 0 }] }),
    char({ name: '厉飞雨' }),
  ];
  it('matches by name or alias, keeps characters order, dedupes', () => {
    expect(charactersInText(chars, '墨大夫叫了一声韩师弟，韩师弟没理他')).toEqual(['韩立', '墨大夫']);
  });
  it('ignores names/aliases shorter than 2 chars', () => {
    expect(charactersInText(chars, '李老头来了')).toEqual([]);
  });
  it('returns [] for empty text', () => {
    expect(charactersInText(chars, '')).toEqual([]);
  });
  it('is fast on large text', () => {
    const many = Array.from({ length: 500 }, (_, i) => char({ name: `人物${i}号` }));
    const text = '无关内容'.repeat(10000) + '人物499号';
    const t = Date.now();
    expect(charactersInText(many, text)).toEqual(['人物499号']);
    expect(Date.now() - t).toBeLessThan(1000);
  });
});
