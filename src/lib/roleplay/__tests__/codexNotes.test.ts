import type { Codex } from '../../ai/codex';
import { codexNotes } from '../codexNotes';

const codex: Codex = {
  characters: [
    { name: '韩立', aliases: [], identity: [{ text: '七玄门弟子', idx: 1 }], groups: [], firstChapterIdx: 1 },
    { name: '墨大夫', aliases: [], identity: [], groups: [], firstChapterIdx: 1 },
    { name: '张铁', aliases: [], identity: [], groups: [], firstChapterIdx: 1 },
  ],
  terms: [],
  relations: [
    { from: '墨大夫', to: '韩立', kind: '师徒', note: '表面师徒，暗中利用', idx: 3 },
    { from: '韩立', to: '张铁', kind: '朋友', idx: 2 }, // 旧数据 / 没写说明
  ],
};

describe('codexNotes 的关系行', () => {
  it('有说明的带上说明，没有的（旧数据）照常', () => {
    expect(codexNotes(codex, '韩立')).toContain('关系：墨大夫（师徒：表面师徒，暗中利用）、张铁（朋友）');
  });
});
