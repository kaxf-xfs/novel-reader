/** 人物重要度排序（纯函数）：事件条数、关系条数（度）、身份/别名条数的加权。
 * 注意 firstChapterIdx 是抽取批次末章，只用作平局时的确定性次序，不当作「登场章」展示。 */
import type { Character, Relation } from './codex';

const W_EVENT = 2;
const W_DEGREE = 3;
const W_IDENTITY = 1;
const W_ALIAS = 1;

/** 每个人物的关系条数（from 或 to 命中各算一次）。 */
export function relationDegrees(relations: Relation[]): Map<string, number> {
  const deg = new Map<string, number>();
  for (const r of relations) {
    deg.set(r.from, (deg.get(r.from) ?? 0) + 1);
    if (r.to !== r.from) deg.set(r.to, (deg.get(r.to) ?? 0) + 1);
  }
  return deg;
}

export function characterScore(c: Character, degree: number): number {
  return (
    (c.events?.length ?? 0) * W_EVENT +
    degree * W_DEGREE +
    (c.identity?.length ?? 0) * W_IDENTITY +
    (c.aliases?.length ?? 0) * W_ALIAS
  );
}

/** 返回按重要度降序的新数组；平局按 firstChapterIdx 升序，再按名字。 */
export function rankCharacters(characters: Character[], relations: Relation[]): Character[] {
  const deg = relationDegrees(relations);
  const scored = characters.map((c) => ({ c, s: characterScore(c, deg.get(c.name) ?? 0) }));
  scored.sort((a, b) => {
    if (a.s !== b.s) return b.s - a.s;
    if (a.c.firstChapterIdx !== b.c.firstChapterIdx) return a.c.firstChapterIdx - b.c.firstChapterIdx;
    return a.c.name < b.c.name ? -1 : a.c.name > b.c.name ? 1 : 0;
  });
  return scored.map((x) => x.c);
}
