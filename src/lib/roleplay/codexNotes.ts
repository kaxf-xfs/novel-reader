/**
 * 入戏：把图鉴里记的一个人的事，整理成给立传用的几行笔记。
 *
 * 只接收调用方已经用 codexForCutoff 过滤过的图鉴（不持有 cutoff，纪律同图鉴的界面组件）。
 * 图鉴是从章节梗概里抽的，粗但全；原文摘录细但只挑了一部分。长篇里用它补来龙去脉。
 */
import type { Codex } from '../ai/codex';
import type { NameSet } from './passages';

const MAX_EVENTS = 14;

export function codexNotes(codex: Codex, name: string): string | undefined {
  const c = codex.characters.find((x) => x.name === name);
  if (!c) return undefined;
  const lines: string[] = [];
  const bio = c.bio?.[0]?.text;
  if (bio) lines.push(bio);
  else if (c.identity.length) lines.push(c.identity.map((i) => i.text).join('；'));
  const origin = (c.origin ?? []).map((o) => o.text);
  if (origin.length) lines.push(`身世：${origin.join('；')}`);
  const groups = [...new Set(c.groups.map((g) => g.name))];
  if (groups.length) lines.push(`所属：${groups.join('、')}`);
  const events = [...(c.events ?? [])].sort((a, b) => a.idx - b.idx).slice(-MAX_EVENTS).map((e) => e.text);
  if (events.length) lines.push(`经历（按先后）：${events.join('；')}`);
  const rels = codex.relations
    .filter((r) => r.from === name || r.to === name)
    .map((r) => `${r.from === name ? r.to : r.from}（${r.kind}${r.note && r.note !== r.kind ? `：${r.note}` : ''}）`);
  if (rels.length) lines.push(`关系：${[...new Set(rels)].join('、')}`);
  return lines.length ? lines.join('\n') : undefined;
}

/** 图鉴里这个人的名字和别名（用来在原文里找他）。图鉴里没有就只有名字本身。 */
export function codexNameSet(codex: Codex, name: string): NameSet {
  const c = codex.characters.find((x) => x.name === name);
  return { name, aliases: c ? [...new Set(c.aliases.map((a) => a.text).filter((a) => a.trim().length >= 2))] : [] };
}
