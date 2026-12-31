/**
 * 章小结用的「已知人物」背景：几行「主要人物是谁、彼此什么亲属关系」，专治只看一章就猜亲属
 * （审计：艾伦被写成保罗之子、艾莉丝之父；祖母写成兄长）。
 *
 * 两条纪律：
 *  - 防剧透：给第 idx 章用的背景只含 idx 之前（≤ idx-1）已经揭示的内容，走 codexForCutoff 这道门；
 *  - 只信当前版本的图鉴：旧版本图鉴认错过人（鲁迪并进希露菲），拿它当背景等于把错喂回去。
 */
import type { BookRepository } from '../import/repository';
import { CODEX_PROMPT_VERSION, codexForCutoff, type Codex } from './codex';
import { rankCharacters } from './codexRank';
import { kinTerm } from './kinTerm';

const MAX_PEOPLE = 12;
const MAX_ALIASES = 3;
const MAX_IDENTITY_CHARS = 28;
const MAX_RELATIONS = 16;

/** 算作「亲属 / 伴侣」的关系：背景里只带这些，别的关系（敌友、师徒）变化快，不拿来当定论。 */
const KIN_KINDS: ReadonlySet<string> = new Set(['亲属', '夫妻', '恋人']);

function clip(text: string, max: number): string {
  const chars = [...text];
  return chars.length > max ? `${chars.slice(0, max).join('')}…` : text;
}

/** 给第 beforeIdx 章的小结用的背景文字；图鉴里还没有人物就返回 undefined。 */
export function summaryBackground(codex: Codex, beforeIdx: number): string | undefined {
  const visible = codexForCutoff(codex, beforeIdx - 1);
  if (visible.characters.length === 0) return undefined;
  const top = rankCharacters(visible.characters, visible.relations).slice(0, MAX_PEOPLE);
  const topNames = new Set(top.map((c) => c.name));

  const lines = top.map((c) => {
    const aliases = c.aliases.slice(0, MAX_ALIASES).map((a) => a.text);
    const identity = c.identity.length ? c.identity[c.identity.length - 1].text : '';
    return `- ${c.name}${aliases.length ? `（又叫：${aliases.join('、')}）` : ''}${identity ? `：${clip(identity, MAX_IDENTITY_CHARS)}` : ''}`;
  });

  const candidates = visible.relations.filter((r) => KIN_KINDS.has(r.kind) && (topNames.has(r.from) || topNames.has(r.to)));

  // 同一对人的「亲属」说法不一（亲属词不同的几条都留在图鉴里），或者正反两个方向都有（长幼写反了一条）：
  // 哪条对说不准，这一对不写进背景——背景是当「已知」喂给后面每一章小结的，宁可不说也别说错。
  const pairKey = (a: string, b: string) => [a, b].sort().join('\u0000');
  const kinPairs = new Map<string, { notes: Set<string>; froms: Set<string> }>();
  for (const r of candidates) {
    if (r.kind !== '亲属') continue;
    const key = pairKey(r.from, r.to);
    let seen = kinPairs.get(key);
    if (!seen) kinPairs.set(key, (seen = { notes: new Set(), froms: new Set() }));
    // 比亲属词，不比说明全文：「生父」「父子」「父子，表面不认亲」是同一个说法，不算打架
    const term = kinTerm(r.note);
    if (term) seen.notes.add(term);
    seen.froms.add(r.from);
    // 合并时并掉过一条方向相反的（只算已经读到的：flippedAt 是那条的章号）
    if (r.flippedAt !== undefined && r.flippedAt <= beforeIdx - 1) seen.froms.add(r.to);
  }
  const written = new Set<string>();
  const kin = candidates
    .filter((r) => {
      if (r.kind !== '亲属') return true;
      const key = pairKey(r.from, r.to);
      const seen = kinPairs.get(key)!;
      if (seen.notes.size > 1 || seen.froms.size > 1) return false;
      // 说法一致的一对只写一行：最早那条有说明的（其余是同一件事换了个写法，或者没带说明）
      if (written.has(key) || (seen.notes.size === 1 && !r.note?.trim())) return false;
      written.add(key);
      return true;
    })
    .slice(0, MAX_RELATIONS)
    .map((r) => {
      const label = r.note ? `${r.kind}（${r.note}）` : r.kind;
      return r.kind === '亲属' ? `- ${r.from} → ${r.to}：${label}` : `- ${r.from} 和 ${r.to}：${label}`;
    });

  return kin.length
    ? `${lines.join('\n')}\n已知的亲属 / 伴侣关系（「→」是长辈指向晚辈）：\n${kin.join('\n')}`
    : lines.join('\n');
}

export type SummaryBackgroundFn = (idx: number) => string | undefined;

/**
 * 读这本书已存的图鉴，返回「第 idx 章用什么背景」。没有图鉴、图鉴是旧版本、读不出来，都是没有背景
 * ——小结照常做，只是不带背景。
 */
export async function storedSummaryBackground(repo: BookRepository, bookId: string): Promise<SummaryBackgroundFn> {
  try {
    const record = await repo.getCodex(bookId);
    if (!record || record.promptVersion !== CODEX_PROMPT_VERSION) return () => undefined;
    const codex = JSON.parse(record.json) as Codex;
    const memo = new Map<number, string | undefined>();
    return (idx) => {
      if (!memo.has(idx)) memo.set(idx, summaryBackground(codex, idx));
      return memo.get(idx);
    };
  } catch {
    return () => undefined;
  }
}
