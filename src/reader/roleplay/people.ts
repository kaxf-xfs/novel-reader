/**
 * 入戏：选角色用的人物名单（纯函数）。
 *
 * 只接收阅读页已经按阅读进度过滤过的图鉴，这里不碰防剧透的边界。
 */
import type { Codex } from '../../lib/ai/codex';
import { rankCharacters } from '../../lib/ai/codexRank';
import { codexNameSet } from '../../lib/roleplay/codexNotes';
import type { Persona } from '../../lib/roleplay/types';

export interface PersonOption {
  name: string;
  /** 别名（搜索时一起匹配）。 */
  aliases: string[];
  /** 眼下这一章里出场了。 */
  present: boolean;
  /** 重要度名次（0 最要紧）。 */
  rank: number;
}

/** 先露出来的人数；多的收进「全部人物」。 */
export const PEOPLE_PREVIEW = 8;

/** 本章出场的排前面，其余按重要度。 */
export function orderedPeople(codex: Codex, presentNames: string[]): PersonOption[] {
  const present = new Set(presentNames);
  const ranked = rankCharacters(codex.characters, codex.relations).map((c, rank) => ({
    rank,
    name: c.name,
    aliases: c.aliases.map((a) => a.text),
    present: present.has(c.name),
  }));
  return [...ranked.filter((p) => p.present), ...ranked.filter((p) => !p.present)];
}

/** 先露出来的那几个；已经选中的人不在里面就补在最后，不让选中的人看不见。 */
export function previewPeople(people: PersonOption[], selected: string | null, limit = PEOPLE_PREVIEW): PersonOption[] {
  const head = people.slice(0, limit);
  if (!selected || head.some((p) => p.name === selected)) return head;
  const picked = people.find((p) => p.name === selected);
  return picked ? [...head, picked] : head;
}

export function searchPeople(people: PersonOption[], query: string): PersonOption[] {
  const q = query.trim().toLowerCase();
  if (!q) return people;
  return people.filter((p) => p.name.toLowerCase().includes(q) || p.aliases.some((a) => a.toLowerCase().includes(q)));
}

/** 读者手打的名字：正好是图鉴里某个人的名字或别名，就认成那个人（能带上别名去原文里找）。 */
export function resolveTypedName(people: PersonOption[], typed: string): string {
  const name = typed.trim();
  if (!name) return '';
  const hit = people.find((p) => p.name === name) ?? people.find((p) => p.aliases.includes(name));
  return hit ? hit.name : name;
}

/** 最要紧的那个人（可以排除一个名字）。 */
export function topPerson(people: PersonOption[], except = ''): PersonOption | null {
  let best: PersonOption | null = null;
  for (const p of people) if (p.name !== except && (!best || p.rank < best.rank)) best = p;
  return best;
}

/** 书里的人 → 代入用的人物（带别名）。 */
export function bookPersona(codex: Codex, name: string): Persona {
  const set = codexNameSet(codex, name);
  const persona: Persona = { kind: 'book', name: set.name };
  if (set.aliases && set.aliases.length > 0) persona.aliases = set.aliases;
  return persona;
}
