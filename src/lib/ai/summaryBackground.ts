/**
 * 章小结用的「已知人物」背景：几行「主要人物是谁、彼此什么亲属关系」，专治只看一章就猜亲属
 * （审计：艾伦被写成保罗之子、艾莉丝之父；祖母写成兄长）。
 *
 * 两条纪律：
 *  - 防剧透：给第 idx 章用的背景只含 idx 之前（≤ idx-1）已经揭示的内容，走 codexForCutoff 这道门；
 *  - 只信当前版本的图鉴：旧版本图鉴认错过人（鲁迪并进希露菲），拿它当背景等于把错喂回去。
 */
import type { BookRepository } from '../import/repository';
import { CODEX_PROMPT_VERSION, codexForCutoff, type Codex, type Relation } from './codex';
import { rankCharacters } from './codexRank';
import { kinClassOfNote, kinNegated, type KinClass } from './kinTerm';

const MAX_PEOPLE = 12;
const MAX_ALIASES = 3;
const MAX_IDENTITY_CHARS = 28;
const MAX_RELATIONS = 16;

/** 算作「亲属 / 伴侣」的关系：背景里只带这些，别的关系（敌友、师徒）变化快，不拿来当定论。 */
const KIN_KINDS: ReadonlySet<string> = new Set(['亲属', '夫妻', '恋人']);

/**
 * 身份里的亲属 / 伴侣字眼（「菲利普的长子」「艾伦之父」「某某的未婚妻」）。带这些的身份不进背景：
 * 亲属只走下面关系行那道有检查的口子（说法打架就不写），身份这头没有检查，错的会原样喂给后面每一章。
 */
const KIN_IDENTITY_RE =
  /之[父母子女兄弟姐妹妻夫孙侄]|[父母]亲|[生养继义][父母子女兄弟姐妹]|儿子|女儿|[长次幼独]子|[长次幼独]女|私生[子女]|兄长|哥哥|弟弟|姐姐|妹妹|妻子|丈夫|夫人|未婚[夫妻]|祖父|祖母|爷爷|奶奶|外公|外婆|[外]?孙[子女儿]|[叔伯舅姑姨][父母叔伯舅姑姨]|侄[子女儿]|外甥|堂[兄弟姐妹哥]|表[兄弟姐妹哥]|岳[父母]|女婿|[儿孙弟]媳|嫂|遗孀|遗孤|夫君|夫婿|妻室|道侣|亲戚|亲属|远亲|[堂表]亲|[二三四五六七八九十][哥姐弟妹叔伯舅姑姨]/u;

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
    // 最新一条不带亲属字眼的身份；全都带就不写身份
    const identity = [...c.identity].reverse().find((x) => !KIN_IDENTITY_RE.test(x.text))?.text ?? '';
    return `- ${c.name}${aliases.length ? `（又叫：${aliases.join('、')}）` : ''}${identity ? `：${clip(identity, MAX_IDENTITY_CHARS)}` : ''}`;
  });

  const candidates = visible.relations.filter((r) => KIN_KINDS.has(r.kind) && (topNames.has(r.from) || topNames.has(r.to)));

  // 同一对人的「亲属」哪条对说不准的，这一对不写进背景——背景是当「已知」喂给后面每一章小结的，
  // 宁可不说也别说错。按「哪一层关系」（kinClass）比，不比字面：
  //  - 父子 / 生父 / 养父子 / 名义父子是同一层，不算打架，写最早那条；父子和兄弟、祖孙、叔侄才算打架；
  //  - 认不出是哪一层的说明（「称其为儿子」「被一家视为家人」）不计票、也不写；泛泛的「亲戚」只在没有别的说法时写；
  //  - 说明在否定亲属词本身（「父子，实为叔侄」）：哪头对说不准，整对不写；
  //  - 正反两个方向都有（长幼写反过一条），或合并时并掉过方向相反的一条（flippedAt）：整对不写。
  const pairKey = (a: string, b: string) => [a, b].sort().join('\u0000');
  interface KinPair {
    classes: Set<KinClass>;
    froms: Set<string>;
    negated: boolean;
    /** 要写的那条：最早一条认得出是哪一层的。 */
    first?: Relation;
    /** 只有泛泛的「亲戚」时写它。 */
    vague?: Relation;
  }
  const kinPairs = new Map<string, KinPair>();
  for (const r of candidates) {
    if (r.kind !== '亲属') continue;
    const key = pairKey(r.from, r.to);
    let seen = kinPairs.get(key);
    if (!seen) kinPairs.set(key, (seen = { classes: new Set(), froms: new Set(), negated: false }));
    if (kinNegated(r.note)) {
      seen.negated = true;
      continue;
    }
    const cls = kinClassOfNote(r.note);
    if (!cls) continue;
    if (cls === '亲戚') {
      seen.vague ??= r;
      continue;
    }
    seen.classes.add(cls);
    seen.first ??= r;
    seen.froms.add(r.from);
    // 合并时并掉过一条方向相反的。还没读到那一章的，codexForCutoff 已经把这个字段去掉了
    if (r.flippedAt !== undefined) seen.froms.add(r.to);
  }
  // 夫妻、恋人不分方向：同一对人同一种关系只写一行（「甲和乙」「乙和甲」各存了一条的）
  const partnerWritten = new Set<string>();
  const kin = candidates
    .filter((r) => {
      const key = pairKey(r.from, r.to);
      if (r.kind !== '亲属') {
        const partnerKey = `${key}\u0000${r.kind}`;
        if (partnerWritten.has(partnerKey)) return false;
        partnerWritten.add(partnerKey);
        return true;
      }
      const seen = kinPairs.get(key)!;
      if (seen.negated || seen.classes.size > 1 || seen.froms.size > 1) return false;
      return r === (seen.first ?? seen.vague);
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
