/**
 * 整条流水线（extractCodex 的清洗 → mergeCodex 的认人）的回归测试。
 * 复审 B1（docs/reports/2026-12-30-codex-fix-review.md）：两头各自的测试都过，串起来却打架——抽取那头
 * 把「撞到名册里别人名字」的别名删了，合并靠这个别名认人的规则就永远用不上。这里的模型回复是假的，
 * 其余都是真的。
 */
import type { ChatResult } from '../client';
import type { Character, Codex } from '../codex';
import { extractCodex, type RosterEntry } from '../codexExtract';
import { mergeCodex } from '../codexMerge';

function char(over: Partial<Character>): Character {
  return { name: 'X', aliases: [], identity: [], groups: [], firstChapterIdx: 0, ...over };
}

/** 和 ensureCodex 的 rosterFrom 一样：名册就是当前图鉴里的名字和别名。 */
function rosterFrom(codex: Codex): RosterEntry[] {
  return codex.characters.map((c) => ({ name: c.name, aliases: c.aliases.map((a) => a.text) }));
}

async function run(existing: Codex, idx: number, reply: unknown): Promise<Codex> {
  const chat = jest.fn(async (): Promise<ChatResult> => ({ content: JSON.stringify(reply), finishReason: 'stop' }));
  const results = await extractCodex(
    { chat },
    { blocks: [{ items: [{ idx, summary: 's' }] }], roster: rosterFrom(existing) },
  );
  return mergeCodex(existing, results);
}

const who = (codex: Codex, name: string): Character => {
  const c = codex.characters.find((x) => x.name === name);
  if (!c) throw new Error(`没有人物 ${name}`);
  return c;
};
const aliasesOf = (codex: Codex, name: string) => who(codex, name).aliases.map((a) => a.text);
const eventsOf = (codex: Codex, name: string) => (who(codex, name).events ?? []).map((e) => e.text);

describe('抽取 → 合并（复审 B1）', () => {
  it('凡人：韩立挂着错别名「曲魂」，新块「曲魂，别名张铁」→ 事件归张铁，韩立的「曲魂」收回', async () => {
    const existing: Codex = {
      characters: [
        char({ name: '韩立', aliases: [{ text: '曲魂', idx: 101 }] }),
        char({ name: '张铁', firstChapterIdx: 10 }),
      ],
      terms: [],
      relations: [],
    };
    const merged = await run(existing, 110, {
      characters: [{ name: '曲魂', aliases: ['张铁'], events: ['被墨大夫炼成尸人'] }],
    });
    expect(merged.characters.map((c) => c.name)).toEqual(['韩立', '张铁']);
    expect(eventsOf(merged, '张铁')).toEqual(['被墨大夫炼成尸人']);
    expect(eventsOf(merged, '韩立')).toEqual([]);
    expect(aliasesOf(merged, '韩立')).toEqual([]); // 两边说法打架：「曲魂」从韩立身上拿掉
  });

  it('名册有「小明」，新块「玄天真人，别名小明」→ 并进小明，不拆成两条', async () => {
    const existing: Codex = { characters: [char({ name: '小明', firstChapterIdx: 3 })], terms: [], relations: [] };
    const merged = await run(existing, 10, {
      characters: [{ name: '玄天真人', aliases: ['小明'], identity: ['青云门掌门'] }],
    });
    expect(merged.characters.map((c) => c.name)).toEqual(['小明']);
    expect(aliasesOf(merged, '小明')).toEqual(['玄天真人']);
    expect(who(merged, '小明').identity).toEqual([{ text: '青云门掌门', idx: 10 }]);
  });

  it('名册有泛称条目「少女」和「张袖儿」，新块「少女，别名张袖儿」→ 归张袖儿，不掉进「少女」那条', async () => {
    const existing: Codex = {
      characters: [char({ name: '少女', firstChapterIdx: 2 }), char({ name: '张袖儿', firstChapterIdx: 5 })],
      terms: [],
      relations: [],
    };
    const merged = await run(existing, 20, {
      characters: [{ name: '少女', aliases: ['张袖儿'], events: ['被韩立所救'] }],
    });
    expect(merged.characters.map((c) => c.name)).toEqual(['少女', '张袖儿']);
    expect(eventsOf(merged, '张袖儿')).toEqual(['被韩立所救']);
    expect(eventsOf(merged, '少女')).toEqual([]);
    expect(aliasesOf(merged, '张袖儿')).toEqual([]); // 「少女」是泛称，不进别名
  });

  it('清洗放开以后，该拦的别名合并照样拦：同批另列的人、别人已有的别名都不收，也不因此并人', async () => {
    const existing: Codex = {
      characters: [char({ name: '希露菲', aliases: [{ text: '菲兹', idx: 90 }] }), char({ name: '鲁迪乌斯' }), char({ name: '保罗' })],
      terms: [],
      relations: [],
    };
    const merged = await run(existing, 130, {
      characters: [
        { name: '鲁迪乌斯', aliases: ['菲兹', '艾莉丝', '泥沼'], identity: ['魔术师'] },
        { name: '艾莉丝', aliases: ['红发狂犬', '鲁迪乌斯'] },
      ],
    });
    expect(merged.characters.map((c) => c.name)).toEqual(['希露菲', '鲁迪乌斯', '保罗', '艾莉丝']);
    expect(aliasesOf(merged, '鲁迪乌斯')).toEqual(['泥沼']);
    expect(aliasesOf(merged, '艾莉丝')).toEqual(['红发狂犬']);
    expect(aliasesOf(merged, '希露菲')).toEqual(['菲兹']);
    expect(who(merged, '保罗').identity).toEqual([]);
  });
});
