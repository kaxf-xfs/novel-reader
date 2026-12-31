/**
 * 增量 8 Task 4a: 已读图鉴的单块抽取。红线：所有 idx 由本文件盖章为块的
 * maxIdx，绝不采信 LLM 自报的 idx 字段（下面的 Raw* 类型干脆不声明 idx 字段，
 * 就算 LLM 塞进 JSON 也读不到）。finishReason==='length' 触发二分重试。
 *
 * v3（2026-12-30，审计第一轮）：
 *  - 提示词加「只收人 / 别名只收专名 / 关系用固定词表 + 一句说明 + 方向约定 + 只记持续的」；
 *  - 抽取结果进合并前做一遍机械清洗（泛称别名、词表外的关系、自己对自己）。别名撞到别人的名字
 *    不在这里拦：合并（codexMerge）靠这种别名认人、收回挂错的别名，这里删了那边的规则就用不上；
 *  - 截断 / 坏 JSON 不再悄悄整块丢：先把已经写完整的条目抢救出来，再重试一次，
 *    还不行就把这几章记进 missedIdx（界面会提示「有几章没整理全」）。
 */

import type { FallbackTracker } from './blockedFallback';
import { AiError, isBlockedEmpty, type ChatMessage, type ChatResult } from './client';
import { RELATION_KINDS, type Character, type Codex, type Relation, type Term, type TermCategory } from './codex';
import { checkEvidence, checkIdentity, EVIDENCE_KINDS, nameForms, summaryLines, type EvidenceKind, type EvidenceVerdict } from './kinEvidence';
import { kinRole } from './kinTerm';
import { DIRECTED_KINDS, rankDirection, type DirectionRule } from './rankDirection';
import { runPool } from './summarize';

export interface CodexSummaryItem {
  idx: number;
  summary: string;
}

export interface CodexBlock {
  items: CodexSummaryItem[];
}

export interface RosterEntry {
  name: string;
  aliases: string[];
}

/** 原句核对没过、没收进图鉴的一条关系（只给离线审计看「丢的该不该丢」，不存）。 */
export interface RejectedRelation {
  from: string;
  to: string;
  kind: string;
  note?: string;
  evidence?: string;
  reason: Exclude<EvidenceVerdict, 'ok'>;
  idx: number;
}

export interface CodexBlockResult {
  maxIdx: number;
  partial: Partial<Codex>;
  /** 这一块里没整理全的章（截断 / 坏 JSON，重试后仍然如此）。没有就不带。 */
  missedIdx?: number[];
  /** 原句核对没过的关系 / 被去掉亲属说法的身份（v4）。只给离线审计用，合并、存档都不看。 */
  rejected?: RejectedRelation[];
  identityCut?: { name: string; before: string; after: string }[];
  /** 代码判方向对调过的上下级 / 主仆 / 师徒（from / to 是对调之后的）。只给离线审计用。 */
  directionFixed?: DirectionFixed[];
}

/** 代码判方向对调过的一条关系（见 rankDirection.ts）。 */
export interface DirectionFixed {
  from: string;
  to: string;
  kind: string;
  note?: string;
  rule: DirectionRule;
  idx: number;
}

/** 代码判方向的开关。默认开 A～C；nameHint 是可选的第 5 条，默认关；off 整个关掉（离线对照用）。 */
export interface DirectionOptions {
  off?: boolean;
  nameHint?: boolean;
}

type CodexChatFn = (messages: ChatMessage[], signal?: AbortSignal) => Promise<ChatResult>;

const VALID_CATEGORIES: ReadonlySet<string> = new Set(['境界', '势力', '功法', '地理', '物品', '其它']);
const MAX_SPLIT_DEPTH = 4;
const NOTE_MAX = 24;

interface RawCharacter {
  name?: unknown;
  aliases?: unknown;
  identity?: unknown;
  origin?: unknown;
  groups?: unknown;
  events?: unknown;
}
interface RawTerm {
  name?: unknown;
  category?: unknown;
  def?: unknown;
}
interface RawRelation {
  from?: unknown;
  to?: unknown;
  kind?: unknown;
  note?: unknown;
  evidence?: unknown;
}
interface RawExtraction {
  characters?: RawCharacter[];
  terms?: RawTerm[];
  relations?: RawRelation[];
}

/**
 * 抽取规矩（审计变体 B 实测过的那一段，加了「不和」一档）。
 * 改这里的措辞等于换了一版没测过的提示词：动之前先看 docs/reports/2026-12-30-codex-prompt-summary-fix.md。
 *
 * v4（2026-12-30，第二轮先验，docs/reports/2026-12-30-atlas-extract-pilot.md）：加第 6～8 条——
 * 亲属 / 夫妻 / 恋人只收小结明写的、亲属说明写单边称谓由代码判方向（F1），每条带小结原句当出处（F2）。
 * 第二轮第 2 步（docs/reports/2026-12-30-atlas-round2-run.md）：第 7 条写明「只对亲属」、第 4 条 note 的举例不用亲属词——
 * 先验那版模型把「谁写在 from 都可以」用到了上下级上，凡人 6 对写反；名册不再带势力（F10 没看出效果，拿掉）。
 */
const EXTRACT_RULES =
  '补充要求（优先于上面的说明）：\n' +
  '1. characters 只收人：有名字的人，或没有名字、但在这批里反复出场、有固定叫法的要紧角色。组织、动物、器物、系统提示这类不是人的东西不进 characters；只露一面的路人不收。\n' +
  '2. 已知名册里有这个人，name 就照名册里的写法原样写，不要换成全名或别的称呼。\n' +
  '3. aliases 只收这个人专有的叫法：全名、小名、绰号、封号、化名。不收：辈分和亲属称呼（师兄、老师、哥哥、夫君、三叔）、职位（门主、长老）、代词和泛称（我、主角、少女、老者）、外貌描写（白发少女）、别人的名字。' +
  '两个人是不是同一个人拿不准时，当成两个人，不要互相写进 aliases。\n' +
  `4. relations 只记到这批结束时还成立的、持续的关系，不记一次性的举动（交谈、行礼、送东西、切磋一场）。kind 只能从这些词里选一个：${RELATION_KINDS.join('、')}。` +
  '每条再带一个 "note"（12 字以内，说清具体是什么，如「门主与弟子」「表面师徒，暗中利用」）。' +
  '方向：师徒是师→徒，主仆是主→仆，上下级是上→下，其余随意（亲属见第 7 条）。同一对人在这批里关系变了，只写最后的样子。' +
  '「敌对」只用在原文明写了一方要害另一方、或两方是敌对阵营的时候；有过节、口角、吃醋、互相看不顺眼，但没到要害对方的，用「不和」；比试切磋、一时误会不算关系，不要记。每批 relations 不超过 30 条。\n' +
  '5. 每个人的 events 不超过 6 条，只记要紧的。\n' +
  '6. 亲属、夫妻、恋人只在小结里明写了这层关系时才记（如「甲是乙的父亲」「乙（甲之女）」「两人成婚」）。' +
  '住在一家、被当成家人、称呼（叔父、父亲大人、哥哥、师兄）、玩笑、自称、旁人的猜测都不算；' +
  '小结没明写、要靠推的（甲是乙的父亲、乙和丙是兄妹，所以甲是丙的父亲）也不记；以前可能提过、这批小结没写的也不记；拿不准就不记。' +
  '人物 identity 里的亲属说法（「某某之父」「某某的妹妹」）同样只写小结明写的。\n' +
  '7. 这一条只对亲属；师徒、主仆、上下级照第 4 条，师父、主人、上级写在 from。亲属的 note 写「from 是 to 的什么人」里的那个称谓，只写一头：from 是保罗、to 是鲁迪乌斯，note 写「父亲」；' +
  'from 是艾莉丝、to 是艾伦，note 写「妹妹」。可以带「养」「继」「义」「名义上的」「远房堂」这类修饰，后面可以用逗号补半句。' +
  '不要写「父子」「兄妹」这种两头并称的词。亲属谁写在 from 都可以，称谓跟着 from 走。\n' +
  '8. 亲属、夫妻、恋人每条必须带 "evidence"：从小结里原样抄一句（60 字以内，一个字都不要改，不要把两处拼在一起），' +
  '这句话里要同时写着这两个人，并且明写了这层关系。抄不出这样的一句，就不要输出这条关系。别的关系不用带 evidence。';

function rosterLine(r: RosterEntry): string {
  return `- ${r.name}${r.aliases.length ? '（别名：' + r.aliases.join('、') + '）' : ''}`;
}

function extractMessages(block: CodexBlock, roster: RosterEntry[]): ChatMessage[] {
  const rosterText = roster.length
    ? `已知人物名册（请把新信息对齐到这些人物，或明确判断为新增人物；已知人物的新称呼/别名要归并到已知条目，不要当成新人物）：\n${roster
        .map(rosterLine)
        .join('\n')}`
    : '暂无已知人物名册（这是第一批抽取，出现的人物均视为新增）。';
  const summariesText = block.items.map((it, i) => `[${i + 1}] ${it.summary}`).join('\n');
  return [
    {
      role: 'system',
      content:
        '你是中文小说的信息抽取助手。请从给定的一批章节小结中抽取人物、世界观词条、人物关系，只输出一个 JSON 对象，' +
        '格式：{"characters":[{"name":"","aliases":[""],"identity":[""],"origin":[""],"groups":[""],"events":[""]}],' +
        '"terms":[{"name":"","category":"境界|势力|功法|地理|物品|其它","def":""}],' +
        '"relations":[{"from":"","to":"","kind":"","note":"","evidence":""}]}。' +
        '人物的 name 用其在这批小结中首次出现时的称呼；如果小结里透露了该人物的其他称呼、真实姓名，把新称呼放进 aliases，不要修改 name。' +
        'relations 的 from/to 必须是本次输出的 characters 中的 name，或已知名册中的人物，否则不要输出这条关系。' +
        '只依据给定文本抽取，不要编造信息；输出的 JSON 不需要、也不应该包含任何章节序号或 idx 字段。\n\n' +
        EXTRACT_RULES +
        '\n\n' +
        rosterText,
    },
    { role: 'user', content: summariesText },
  ];
}

function parseJsonBlock(raw: string): RawExtraction | null {
  const fenced = /```json\s*([\s\S]*?)```/i.exec(raw) ?? /```\s*([\s\S]*?)```/.exec(raw);
  const candidate = (fenced ? fenced[1] : raw).trim();
  if (!candidate) return null;
  try {
    const parsed = JSON.parse(candidate) as unknown;
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as RawExtraction) : null;
  } catch {
    return null;
  }
}

/**
 * 从写到一半的 JSON 里把已经写完整的条目抢救出来：切到「顶层数组里最后一个写完的元素」，
 * 再把没合上的括号补上。一条完整的都没有就返回 null。
 */
function salvageJson(raw: string): RawExtraction | null {
  const start = raw.indexOf('{');
  if (start < 0) return null;
  const s = raw.slice(start);
  const stack: string[] = [];
  let inString = false;
  let escaped = false;
  let cut = -1;
  let closers = '';
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') inString = true;
    else if (ch === '{' || ch === '[') stack.push(ch);
    else if (ch === '}' || ch === ']') {
      stack.pop();
      if (stack.length === 0) {
        cut = i + 1;
        closers = '';
        break;
      }
      if (stack.length === 2 && stack[0] === '{' && stack[1] === '[') {
        cut = i + 1; // 顶层数组里刚写完一个元素
        closers = ']}';
      } else if (stack.length === 1 && ch === ']') {
        cut = i + 1; // 一个顶层数组整个写完了
        closers = '}';
      }
    }
  }
  if (cut < 0) return null;
  try {
    const parsed = JSON.parse(s.slice(0, cut) + closers) as unknown;
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as RawExtraction) : null;
  } catch {
    return null;
  }
}

function entryCount(raw: RawExtraction | null): number {
  if (!raw) return 0;
  const len = (v: unknown) => (Array.isArray(v) ? v.length : 0);
  return len(raw.characters) + len(raw.terms) + len(raw.relations);
}

function stringArray(v: unknown): string[] {
  if (!Array.isArray(v)) return [];
  return v.filter((x): x is string => typeof x === 'string' && x.trim().length > 0).map((x) => x.trim());
}

function arrayOf<T>(v: unknown): T[] {
  return Array.isArray(v) ? (v as T[]) : [];
}

// ── 机械清洗 ────────────────────────────────────────────────────────────────────────────

/** 泛称：代词、辈分和亲属称呼、职位、没名字的叫法、单个字。这些当别名会把不相干的人并到一起。 */
const GENERIC_ALIAS =
  /^(我|他|她|你|主角|主人公|叙述者|穿越者|系统|少年|少女|男子|女子|男人|女人|青年|老者|老人|老头|小孩|孩子|小子|丫头|姑娘|公子|小姐|大小姐|少爷|大少爷|夫人|老爷|大人|殿下|陛下|前辈|道友|小友|兄弟|朋友|同伴|妻子|丈夫|夫君|娘子|老婆|老公|父亲|母亲|爹|娘|爸爸|妈妈|爷爷|奶奶|祖父|祖母|儿子|女儿|哥哥|姐姐|弟弟|妹妹|兄长|大哥|二哥|三哥|大姐|小妹|叔父|叔叔|三叔|伯父|舅舅|师父|师傅|师尊|老师|徒弟|弟子|师兄|师弟|师姐|师妹|师叔|师伯|师侄|门主|帮主|掌门|长老|堂主|国王|王子|公主|队长|首领|老大|神|主人|仆人|女仆|管家|胖子|丑汉|.)$/u;

export function isGenericAlias(text: string): boolean {
  return GENERIC_ALIAS.test(text.trim());
}

/**
 * 词表外、但意思明确的常见写法 → 词表里的词。亲属类把原词留作说明（「父子」比「亲属」有用）。
 * 只收「两头并称」的词（父子、兄妹）；「父亲」「儿子」这类单指一头的不收——`A → B：父亲` 看不出谁是父亲。
 */
const KIN_WORDS: ReadonlySet<string> = new Set(
  (
    '父子 母子 父女 母女 父母 养父子 养父女 养母子 养母女 继父子 继父女 继母子 继母女 义父子 义父女 义母子 义母女 ' +
    '祖孙 爷孙 外祖孙 叔侄 伯侄 姑侄 舅甥 姨甥 婆媳 翁婿 岳婿 公媳 ' +
    '兄弟 姐妹 姊妹 兄妹 姐弟 兄弟姐妹 堂兄弟 堂姐妹 堂兄妹 堂姐弟 表兄弟 表姐妹 表兄妹 表姐弟 ' +
    '义兄弟 义姐妹 义兄妹 义姐弟 妯娌 连襟 姑嫂 叔嫂'
  ).split(' '),
);
/** 只说「是一家人」、没说具体什么亲的词：没有别的说明时才拿它当说明。 */
const KIN_VAGUE_WORDS: ReadonlySet<string> = new Set(['亲缘', '血缘', '家族', '亲戚', '亲人', '家人', '同族', '族人']);
// 不收「师父 / 师傅 / 徒弟」：`A → B：师父` 多半是说 B 是 A 的师父，和「师→徒」的约定正相反，可也有模型
// 按约定写（A 是师父）。两种读法都常见，硬收（不管调不调换两头）都有一半会把师徒树挂反；丢一条关系
// 比挂反便宜，而且同一对师徒后面的块多半还会按词表再写一次。「师生」「君臣」「主从」词序就是方向，照收。
const KIND_SYNONYMS: Record<string, string> = {
  师生: '师徒',
  夫妇: '夫妻', 情侣: '恋人', 恋爱: '恋人',
  君臣: '上下级', 主从: '主仆',
  队友: '同伴', 伙伴: '同伴', 好友: '朋友', 挚友: '朋友', 友人: '朋友',
  同盟: '盟友', 结盟: '盟友',
  仇敌: '敌对', 敌人: '敌对', 仇人: '敌对', 死敌: '敌对',
  对手: '竞争', 摩擦: '不和', 结怨: '不和',
};

/** 把模型写的 kind / note 收成「词表里的一个词 + 一句说明」；收不进词表的返回 null（这条关系不要）。 */
export function normalizeRelationKind(kindRaw: string, noteRaw?: unknown): { kind: string; note?: string } | null {
  let kind = kindRaw.trim();
  let note = typeof noteRaw === 'string' ? noteRaw.trim() : '';
  let bracketNote = '';
  const bracket = /^(.+?)\s*[（(]\s*(.+?)\s*[）)]\s*$/u.exec(kind);
  if (bracket) {
    kind = bracket[1].trim();
    bracketNote = bracket[2].trim();
  }
  if (KIN_WORDS.has(kind)) {
    // 「父子（亲生）」→ 亲属 +「父子，亲生」：具体是什么亲不能丢。说明里已经带着这个词的就用说明原样。
    const extras = [bracketNote, note].filter((x, i, all) => x && x !== kind && all.indexOf(x) === i);
    const own = extras.find((x) => x.includes(kind));
    note = own ?? [kind, ...extras].join('，');
    kind = '亲属';
  } else {
    if (!note) note = bracketNote;
    if (RELATION_KINDS.includes(kind)) {
      // 词表里的词，原样
    } else if (KIN_VAGUE_WORDS.has(kind)) {
      if (!note) note = kind;
      kind = '亲属';
    } else if (KIND_SYNONYMS[kind]) {
      kind = KIND_SYNONYMS[kind];
    } else {
      return null;
    }
  }
  if (note === kind) note = '';
  if ([...note].length > NOTE_MAX) note = [...note].slice(0, NOTE_MAX).join('');
  return note ? { kind, note } : { kind };
}

/**
 * 同一块里算不算重复：亲属连说明一起比（和合并的去重键一致，同一对人的不同说明都留下）。
 * 上下级 / 主仆 / 师徒不分方向：同一对人正反各写一条的只留先写的那条（合并的去重键同样不分方向）。
 */
function sameRelation(a: Relation, b: Relation): boolean {
  if (a.kind !== b.kind) return false;
  const same = a.from === b.from && a.to === b.to;
  if (DIRECTED_KINDS.has(a.kind)) return same || (a.from === b.to && a.to === b.from);
  if (!same) return false;
  return a.kind !== '亲属' || (a.note ?? '') === (b.note ?? '');
}

/** 名册 →「名字或别名 → 名册里的条目名」（先到先得）。只用来筛「自己对自己」的关系。 */
function rosterOwners(roster: RosterEntry[]): Map<string, string> {
  const owner = new Map<string, string>();
  for (const r of roster) if (!owner.has(r.name)) owner.set(r.name, r.name);
  for (const r of roster) for (const a of r.aliases) if (a && !owner.has(a)) owner.set(a, r.name);
  return owner;
}

interface Stamped {
  partial: Partial<Codex>;
  rejected: RejectedRelation[];
  identityCut: { name: string; before: string; after: string }[];
  directionFixed: DirectionFixed[];
}

function stampBlock(raw: RawExtraction, maxIdx: number, roster: RosterEntry[], block: CodexBlock, direction: DirectionOptions = {}): Stamped {
  const owner = rosterOwners(roster);
  const rawCharacters = arrayOf<RawCharacter>(raw.characters).filter(
    (rc) => rc && typeof rc.name === 'string' && rc.name.trim(), // 坏实体跳过，不影响其余
  );

  // 原句核对（F2）要用的：这一块小结的要点，和每个人在小结里可能的写法（名册 + 这一块自己报的别名）。
  const lines = summaryLines(block.items.map((it) => it.summary));
  const known = new Map<string, Set<string>>(); // 人（名册里的条目名，或这一块的新名字）→ 写法
  const addKnown = (key: string, name: string, aliases: readonly string[]) => {
    let set = known.get(key);
    if (!set) known.set(key, (set = new Set()));
    for (const f of nameForms(name, aliases)) set.add(f);
  };
  for (const r of roster) addKnown(r.name, r.name, r.aliases);
  for (const rc of rawCharacters) {
    const name = (rc.name as string).trim();
    addKnown(owner.get(name) ?? name, name, stringArray(rc.aliases).filter((a) => !isGenericAlias(a)));
  }
  const formsOf = (name: string): string[] => {
    const key = owner.get(name) ?? name;
    return [...(known.get(key) ?? nameForms(name, []))].sort((a, b) => b.length - a.length);
  };
  const rejected: RejectedRelation[] = [];
  const identityCut: Stamped['identityCut'] = [];
  const directionFixed: DirectionFixed[] = [];

  const characters: Character[] = [];
  for (const rc of rawCharacters) {
    const name = (rc.name as string).trim();
    // 这里只拦两种：和自己名字一样的、泛称。撞到名册里别人、同一批别人的名字或别名的都原样交给合并：
    // 那边的认人规则 2（别名点了某人的正式名字）、泛称名字听别名、收回挂错的别名（「曲魂」）靠的就是它，
    // 该不该收也由那边的 acceptAliases 定（blockNames、contested、只差一个字）。
    const aliases: string[] = [];
    for (const a of stringArray(rc.aliases)) {
      if (a === name || aliases.includes(a)) continue;
      if (isGenericAlias(a)) continue; // 泛称
      aliases.push(a);
    }
    // 身份里点了别人名字的亲属说法（「艾伦之父」）：小结里找不到出处就去掉那一段
    const selfKey = owner.get(name) ?? name;
    const selfForms = formsOf(name);
    const others: string[][] = [];
    for (const [key, set] of known) if (key !== selfKey) others.push([...set]);
    const identity: string[] = [];
    for (const text of stringArray(rc.identity)) {
      const kept = checkIdentity(text, selfForms, others, lines);
      if (kept !== text) identityCut.push({ name, before: text, after: kept });
      if (kept) identity.push(kept);
    }
    characters.push({
      name,
      aliases: aliases.map((text) => ({ text, idx: maxIdx })),
      identity: identity.map((text) => ({ text, idx: maxIdx })),
      origin: stringArray(rc.origin).map((text) => ({ text, idx: maxIdx })),
      groups: stringArray(rc.groups).map((n) => ({ name: n, idx: maxIdx })),
      firstChapterIdx: maxIdx,
      events: stringArray(rc.events).map((text) => ({ text, idx: maxIdx })),
    });
  }

  const terms: Term[] = [];
  for (const rt of arrayOf<RawTerm>(raw.terms)) {
    if (!rt || typeof rt.name !== 'string' || !rt.name.trim()) continue;
    if (typeof rt.def !== 'string' || !rt.def.trim()) continue;
    const category: TermCategory = VALID_CATEGORIES.has(rt.category as string)
      ? (rt.category as TermCategory)
      : '其它';
    terms.push({ name: rt.name.trim(), category, def: [{ text: rt.def.trim(), idx: maxIdx }], firstChapterIdx: maxIdx });
  }

  const relations: Relation[] = [];
  for (const rr of arrayOf<RawRelation>(raw.relations)) {
    if (!rr || typeof rr.from !== 'string' || typeof rr.to !== 'string' || typeof rr.kind !== 'string') continue;
    let from = rr.from.trim();
    let to = rr.to.trim();
    if (!from || !to || !rr.kind.trim()) continue;
    if (from === to || (owner.get(from) ?? from) === (owner.get(to) ?? to)) continue; // 自己对自己
    const norm = normalizeRelationKind(rr.kind, rr.note);
    if (!norm) continue; // 词表外的关系（多半是一次性举动）
    if (EVIDENCE_KINDS.has(norm.kind)) {
      const evidence = typeof rr.evidence === 'string' ? rr.evidence.trim() : '';
      if (norm.kind === '亲属') {
        // 说明是「from 是 to 的 X」里的 X：X 是晚辈一头的称谓就对调，存下来的一律长 → 幼
        const role = kinRole(norm.note, evidence);
        if (role?.side === 'younger') {
          [from, to] = [to, from];
          norm.note = role.note;
        }
      }
      const verdict = checkEvidence({
        kind: norm.kind as EvidenceKind, note: norm.note, evidence, fromForms: formsOf(from), toForms: formsOf(to), lines,
      });
      if (verdict !== 'ok') {
        rejected.push({ from, to, ...norm, ...(evidence ? { evidence } : {}), reason: verdict, idx: maxIdx });
        continue;
      }
    }
    if (!direction.off && DIRECTED_KINDS.has(norm.kind)) {
      // 上下级 / 主仆 / 师徒：说明自己写明了 from 在下的才对调，拿不准不动
      const rule = rankDirection(
        { kind: norm.kind, note: norm.note, fromForms: formsOf(from), toForms: formsOf(to) },
        { nameHint: direction.nameHint },
      );
      if (rule) {
        [from, to] = [to, from];
        directionFixed.push({ from, to, ...norm, rule, idx: maxIdx });
      }
    }
    const rel: Relation = { from, to, ...norm, idx: maxIdx };
    if (relations.some((r) => sameRelation(r, rel))) continue;
    relations.push(rel);
  }

  return { partial: { characters, terms, relations }, rejected, identityCut, directionFixed };
}

interface BlockOutcome extends Stamped {
  missed: number[];
}

/** 被挡之后换 Pro 用的东西（内容审核挡章兜底）。不给 = 没有 Pro 可换。 */
export interface ExtractFallback {
  proChat?: CodexChatFn;
  /** 换 Pro 的记账和上限（和小结共用一个）。 */
  tracker?: FallbackTracker;
}

/** 调一次模型；被挡的空回复（isBlockedEmpty）返回 null，别的错照常抛。 */
async function chatOrBlocked(chat: CodexChatFn, messages: ChatMessage[], signal: AbortSignal | undefined): Promise<ChatResult | null> {
  try {
    return await chat(messages, signal);
  } catch (e) {
    if (isBlockedEmpty(e)) return null;
    throw e;
  }
}

const nothing = (): Stamped => ({ partial: { characters: [], terms: [], relations: [] }, rejected: [], identityCut: [], directionFixed: [] });

async function extractOneBlock(
  chat: CodexChatFn,
  block: CodexBlock,
  roster: RosterEntry[],
  signal: AbortSignal | undefined,
  depth: number,
  direction: DirectionOptions,
  fallback: ExtractFallback = {},
): Promise<BlockOutcome> {
  const maxIdx = Math.max(...block.items.map((it) => it.idx));
  const messages = extractMessages(block, roster);
  const throwIfCancelled = () => {
    if (signal?.aborted) throw new AiError('cancelled', 'AI 已取消');
  };
  const first = await chatOrBlocked(chat, messages, signal);
  // 被挡（空回复）：先对半拆（新书被挡的 9 块对半拆后全过了，用的还是测过的模型）；
  // 拆到单章还被挡，才换 Pro 做一次；仍不行就把这一章记进 missedIdx，不卡住整本。
  const blocked = first === null;
  let result: ChatResult;
  if (first !== null) {
    result = first;
  } else if (block.items.length > 1) {
    result = { content: '', finishReason: 'length' }; // 走下面「对半拆」那一支
  } else {
    throwIfCancelled();
    const pro = fallback.proChat && (fallback.tracker ? fallback.tracker.take('extract') : true) ? fallback.proChat : null;
    const viaPro = pro ? await chatOrBlocked(pro, messages, signal) : null;
    if (viaPro === null) return { ...nothing(), missed: block.items.map((it) => it.idx) };
    const parsed = viaPro.finishReason !== 'length' ? parseJsonBlock(viaPro.content) : null;
    if (parsed) return { ...stampBlock(parsed, maxIdx, roster, block, direction), missed: [] };
    // Pro 回了但截断 / 不是合法 JSON：能留的留下，不再花一次 Pro 重试。
    const kept = salvageJson(viaPro.content);
    return { ...(kept ? stampBlock(kept, maxIdx, roster, block, direction) : nothing()), missed: block.items.map((it) => it.idx) };
  }
  const truncated = result.finishReason === 'length';

  if (truncated && block.items.length > 1 && (blocked || depth < MAX_SPLIT_DEPTH)) {
    const mid = Math.ceil(block.items.length / 2);
    const left = await extractOneBlock(chat, { items: block.items.slice(0, mid) }, roster, signal, depth + 1, direction, fallback);
    const right = await extractOneBlock(chat, { items: block.items.slice(mid) }, roster, signal, depth + 1, direction, fallback);
    return {
      partial: {
        characters: [...(left.partial.characters ?? []), ...(right.partial.characters ?? [])],
        terms: [...(left.partial.terms ?? []), ...(right.partial.terms ?? [])],
        relations: [...(left.partial.relations ?? []), ...(right.partial.relations ?? [])],
      },
      missed: [...left.missed, ...right.missed],
      rejected: [...left.rejected, ...right.rejected],
      identityCut: [...left.identityCut, ...right.identityCut],
      directionFixed: [...left.directionFixed, ...right.directionFixed],
    };
  }

  if (!truncated) {
    const parsed = parseJsonBlock(result.content);
    if (parsed) return { ...stampBlock(parsed, maxIdx, roster, block, direction), missed: [] };
  }

  // 拆不动了还截断，或者返回的不是合法 JSON：先留下已经写完整的条目，再重试一次。
  let best = salvageJson(result.content);
  throwIfCancelled();
  // 重试这一次被挡（空回复）：当它什么都没回，留下第一次抢救出来的。
  const again = await chatOrBlocked(chat, messages, signal);
  if (again && again.finishReason !== 'length') {
    const parsed = parseJsonBlock(again.content);
    if (parsed) return { ...stampBlock(parsed, maxIdx, roster, block, direction), missed: [] };
  }
  const second = again ? salvageJson(again.content) : null;
  if (entryCount(second) > entryCount(best)) best = second;
  // 还是不行：能留的留下，并把这几章记下来（不悄悄丢）。
  const stamped: Stamped = best ? stampBlock(best, maxIdx, roster, block, direction) : nothing();
  return { ...stamped, missed: block.items.map((it) => it.idx) };
}

export async function extractCodex(
  deps: { chat: CodexChatFn; fallback?: ExtractFallback },
  params: {
    blocks: CodexBlock[];
    roster: RosterEntry[];
    signal?: AbortSignal;
    onProgress?: (done: number, total: number) => void;
    /** 每做完一块就报一次（i = 这一块在 blocks 里的位置）；在 onProgress 之前调。 */
    onBlock?: (i: number, result: CodexBlockResult) => void;
    concurrency?: number;
    /** 代码判方向的开关（默认开，第 5 条默认关）。 */
    direction?: DirectionOptions;
  },
): Promise<CodexBlockResult[]> {
  const { blocks, roster, signal, onProgress, concurrency = 3 } = params;
  const results: CodexBlockResult[] = new Array(blocks.length);
  let done = 0;
  await runPool(
    blocks.map((b, i) => ({ b, i })),
    concurrency,
    async ({ b, i }) => {
      if (signal?.aborted) throw new AiError('cancelled', 'AI 已取消');
      const maxIdx = Math.max(...b.items.map((it) => it.idx));
      const { partial, missed, rejected, identityCut, directionFixed } = await extractOneBlock(
        deps.chat, b, roster, signal, 0, params.direction ?? {}, deps.fallback,
      );
      results[i] = missed.length ? { maxIdx, partial, missedIdx: missed } : { maxIdx, partial };
      if (rejected.length) results[i].rejected = rejected;
      if (identityCut.length) results[i].identityCut = identityCut;
      if (directionFixed.length) results[i].directionFixed = directionFixed;
      params.onBlock?.(i, results[i]);
      done += 1;
      onProgress?.(done, blocks.length);
    },
  );
  return results;
}
