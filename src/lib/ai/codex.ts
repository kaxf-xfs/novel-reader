/**
 * 增量 8: 已读图鉴的数据类型 + 防剧透展示门。
 *
 * 红线不变量：每个可展示字段都带 idx；idx 一律由抽取代码盖章为其所属块的
 * maxIdx（见 codexExtract.ts），绝不采信 LLM 自报的 idx。codexForCutoff 是
 * 唯一允许把裸 Codex 转成可展示数据的入口——UI 层永不直接读未过滤的字段。
 */

export interface TextAtIdx {
  text: string;
  idx: number;
}

export interface NamedAtIdx {
  name: string;
  idx: number;
}

export interface Character {
  /** canonical 显示名：最早出现该人物的块（min firstChapterIdx）的字面名，永不被后续块覆盖。 */
  name: string;
  aliases: TextAtIdx[];
  identity: TextAtIdx[];
  origin?: TextAtIdx[];
  groups: NamedAtIdx[];
  firstChapterIdx: number;
  events?: TextAtIdx[];
  /** 版本化整合简介（增量 8.5）；展示取 idx<=cutoff 中最新一条。 */
  bio?: TextAtIdx[];
  /** 代码计算的碎片指纹，仅供 codexPolish 判断是否需要重新润色，绝不进入 codexForCutoff 输出。 */
  bioHash?: string;
}

export type TermCategory = '境界' | '势力' | '功法' | '地理' | '物品' | '其它';

export interface Term {
  name: string;
  category: TermCategory;
  /** 版本化释义；展示取 idx<=cutoff 中最新一条。 */
  def: TextAtIdx[];
  firstChapterIdx: number;
  /** 版本化整合释义（增量 8.5）；展示取 idx<=cutoff 中最新一条。 */
  gloss?: TextAtIdx[];
  glossHash?: string;
}

/**
 * 关系的固定词表（v3 起抽取只收这些；旧图鉴里的 kind 是自由文本，展示代码两种都要认）。
 * 「不和」是轻于「敌对」的一档：有过节、口角、吃醋、互相看不顺眼，但没到要害对方。
 */
export const RELATION_KINDS: readonly string[] = [
  '亲属', '夫妻', '恋人', '师徒', '主仆', '上下级', '同门', '同伴', '朋友', '盟友', '不和', '敌对', '竞争', '交易',
];

/** 图鉴抽取提示词的版本。改了抽取 / 合并的规矩就升，界面据此提示「重建图鉴」。 */
export const CODEX_PROMPT_VERSION = 'v4';

export interface Relation {
  /** 存 canonical name（Character.name）。 */
  from: string;
  to: string;
  /** v3 起是 RELATION_KINDS 里的一个词；旧数据是自由文本（可能带括注）。 */
  kind: string;
  /** 一句说明（如「父子」「表面师徒，暗中利用」）。旧数据没有。 */
  note?: string;
  idx: number;
  /**
   * 只有「亲属」会有：后面的块把这一对的同一个亲属词按相反的方向又写过，这是最早那次的章号
   *（合并时只留了最早这条，方向相反的那条不另存，见 codexMerge 的 pushRelation）。
   * 长幼哪头对说不准——章小结背景读到这个章号之后就不写这一对。只给背景用，界面不显示。
   * 过了 codexForCutoff 之后：还没读到那一章的，这个字段会被去掉（章号本身就是剧透）。
   */
  flippedAt?: number;
}

export interface Codex {
  characters: Character[];
  terms: Term[];
  relations: Relation[];
  /**
   * 抽取时没整理全的章（输出被截断、或返回的不是合法 JSON，重试后仍然如此）。
   * 只给界面提示用；合并、润色都不看它。旧数据没有。
   */
  missedIdx?: number[];
}

export const EMPTY_CODEX: Codex = { characters: [], terms: [], relations: [] };

function filterAtIdx<T extends { idx: number }>(arr: T[] | undefined, cutoff: number): T[] {
  return (arr ?? []).filter((x) => x.idx <= cutoff);
}

/** 版本化字段的展示归约：过滤 ≤cutoff 后只取最新一条（不是全部，也不是第一条）。 */
function latestAtIdx<T extends { idx: number }>(arr: T[] | undefined, cutoff: number): T[] {
  const visible = filterAtIdx(arr, cutoff);
  if (!visible.length) return [];
  return [visible.reduce((best, x) => (x.idx > best.idx ? x : best))];
}

/** 唯一的展示门：把裸 Codex（可能含未来数据）过滤成可安全展示的 Codex。 */
export function codexForCutoff(codex: Codex, cutoff: number): Codex {
  const characters: Character[] = codex.characters
    .filter((c) => c.firstChapterIdx <= cutoff)
    .map((c) => ({
      name: c.name,
      aliases: filterAtIdx(c.aliases, cutoff),
      identity: filterAtIdx(c.identity, cutoff),
      origin: filterAtIdx(c.origin, cutoff),
      groups: filterAtIdx(c.groups, cutoff),
      firstChapterIdx: c.firstChapterIdx,
      events: filterAtIdx(c.events, cutoff),
      bio: latestAtIdx(c.bio, cutoff),
    }));

  const visibleNames = new Set(characters.map((c) => c.name));

  const terms: Term[] = codex.terms
    .filter((t) => t.firstChapterIdx <= cutoff)
    .map((t) => ({
      name: t.name,
      category: t.category,
      def: latestAtIdx(t.def, cutoff),
      firstChapterIdx: t.firstChapterIdx,
      gloss: latestAtIdx(t.gloss, cutoff),
    }));

  const relations: Relation[] = codex.relations
    .filter((r) => r.idx <= cutoff && visibleNames.has(r.from) && visibleNames.has(r.to))
    .map((r) => {
      // flippedAt 是后面某一章的章号：还没读到那一章就不带出去
      if (r.flippedAt === undefined || r.flippedAt <= cutoff) return r;
      const rest = { ...r };
      delete rest.flippedAt;
      return rest;
    });

  const missedIdx = (codex.missedIdx ?? []).filter((i) => i <= cutoff);
  return missedIdx.length ? { characters, terms, relations, missedIdx } : { characters, terms, relations };
}
