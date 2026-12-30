/**
 * 入戏：人物小传——把一个人从原文里「立」起来。
 *
 * 图鉴的人物卡只有事实（谁、做过什么），撑不起角色扮演：没有相貌、性情、说话的腔调、
 * 身子和情事上的特点，也没有她对眼前这个人的态度。小传补的就是这些，来源只有一个：
 * 读者读过的原文里写到她的段落（passages.ts 挑出来的）。
 *
 * 防剧透靠三件事：
 *  1. 喂给模型的原文只来自已读范围（passages.ts 的唯一入口）；
 *  2. 小传盖着立传时的阅读位置 `at`——这个戳由代码盖，不听模型的；
 *  3. 取用时只认 at 不晚于这场戏的时间点的版本（pickDossier）。时间点在前、小传立在后的
 *     不能用，要按那个时间点另立。
 *
 * 「原话」一节会逐句和原文核对，对不上的丢掉——模型编出来的台词不能冒充她说过的话。
 */

import type { ChatMessage } from '../ai/client';
import { comparePos, posLE, sanitizePos, type ReadPos } from './position';
import { chooseExcerpts, formatExcerpts, sanitizeRuns, type PassageRun } from './passages';
import type { ChapterRecord } from '../import/repository';

export const DOSSIER_PROMPT_VERSION = 'rp-d7';

/** 立传时喂给模型的原文上限（字）。 */
export const DOSSIER_SOURCE_BUDGET = 24_000;

export const DOSSIER_SECTIONS = [
  '身份与处境',
  '相貌与身段',
  '性情',
  '说话',
  '原话',
  '称呼',
  '身子与情事',
  '与要紧的人',
  '眼下',
] as const;
export type DossierSection = (typeof DOSSIER_SECTIONS)[number];

export interface Dossier {
  /** 这一份的编号（存档靠它记住自己用的是哪一份）。由 dossierId 算出，不听模型的。 */
  id: string;
  /** 人物名（书里的）。 */
  name: string;
  /** 立传时重点写了和谁的关系（'' = 没有特定的人）。 */
  focus: string;
  /** 立传时读者读到的位置。代码盖章。 */
  at: ReadPos;
  sections: Partial<Record<DossierSection, string>>;
  /** 核对过、确实出自原文的她的原话。 */
  quotes: string[];
  /** 立传用的原文小段（之后写的时候还要拿来对腔调）。 */
  runs: PassageRun[];
  /** 书太长、时间不够，中间有章没扫到。 */
  partial: boolean;
  model: string;
  promptVersion: string;
  createdAt: number;
}

/** 小传的索引行：不带正文和原文摘录，挑哪一份用它就够。 */
export type DossierMeta = Pick<Dossier, 'id' | 'name' | 'focus' | 'at' | 'partial' | 'promptVersion' | 'createdAt'>;

export function metaOfDossier(d: DossierMeta): DossierMeta {
  return { id: d.id, name: d.name, focus: d.focus, at: { ...d.at }, partial: d.partial, promptVersion: d.promptVersion, createdAt: d.createdAt };
}

function fnv1a(s: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(36);
}

/**
 * 一份小传的编号：立传时间 + 「谁、侧重谁、哪个位置、哪版提示词」的散列。只含字母数字和连字符（要当文件名用）。
 * 老版本存下来的小传没有编号，读回来时用同一个算法补，所以同一份东西每次补出来的都一样。纯函数。
 */
export function dossierId(p: Pick<Dossier, 'name' | 'focus' | 'at' | 'promptVersion' | 'createdAt'>): string {
  const when = Math.max(0, Math.floor(Number.isFinite(p.createdAt) ? p.createdAt : 0)).toString(36);
  return `d${when}-${fnv1a(`${p.name}\u0001${p.focus}\u0001${p.at.chapterIdx}:${p.at.blockIdx}\u0001${p.promptVersion}`)}`;
}

const ID_RE = /^[A-Za-z0-9_-]{1,80}$/;

// ───────────────────────────── 提示词 ─────────────────────────────

export function dossierMessages(p: {
  bookTitle: string;
  name: string;
  focusName?: string;
  excerptText: string;
  /** 图鉴里记的这个人的事（已按阅读进度过滤），长篇里补原文摘录顾不到的来龙去脉。 */
  codexNotes?: string;
}): ChatMessage[] {
  const n = p.name;
  const f = p.focusName?.trim();
  const system =
    `你在给成人向长篇小说《${p.bookTitle}》里的人物「${n}」写一份人物小传。之后会有写手拿着它，用${n}的口吻说话、把${n}写进新的段落，` +
    `所以它要让一个没读过这本书的人，也能把${n}写得和书里一模一样。\n\n` +
    `材料是读者读到目前为止，书里写到${n}的原文段落，按先后排着，最后一段就是读者读到的地方。只写材料里有的事：` +
    `原文没写到的相貌、往事，宁可空着，不替作者编；材料结束之后的情节你不知道，也不要猜。` +
    // rp-d7（12-28 用户）：rp-d6 的柳琴儿小传写了「面对叶天龙以外的人，原文未写柳琴儿如何待人」——身份明明写着，
    // 这句「宁可空着」把推理也挡住了。身份推得出来的要推。
    `可原文写了${n}是什么人：照${n}的身份、出身、处境自然推得出来的，就推出来写，这不算替作者补；原文没写、也推不出来的，才写原文未写。\n\n` +
    `写手是照着这份小传去演${n}的，所以要分清${n}自己知道什么：${n}看见、听见、身上觉出来的事，和别人告诉过${n}的事，是${n}知道的；` +
    `${n}不在场、昏睡着，或者只有叙述交代的事——别人心里的打算、背地里做的事、别处正发生的事——也可以写，但写进去时注明${n}并不知道。\n\n` +
    `这是一本情色小说，${n}的身子、${n}在情事里的样子，是这份小传里最要紧的部分。原文怎么写就怎么记，用这本书自己的叫法，原文里没有的现代说法不拿来概括，写得直白具体，` +
    `不换成含蓄的说法，不略过。\n\n` +
    `写成小传：${n}是怎样一个人，凭什么这样想、这样做，对谁是什么态度——让人读完能推出${n}到了一个新场面里会怎么反应。` +
    `性情写来由和分寸，不靠堆形容词。同一件事整份小传里只完整讲一遍，放在最合适的那一节，别的节要提就一句带过。` +
    `不写成条目表，不写「先怎样再怎样」的固定套路，不加评价和写作建议。\n\n` +
    `写成定稿：谁说的话、谁叫谁什么，照原文里是谁说出口的来记；人和事在什么地方，照原文的说法；原文写过的伤病和身上的痕迹，原文没交代痊愈的，眼下照旧带着；` +
    `各节之间不互相矛盾；不留问句和推敲的过程，拿不准的直接写拿不准。\n\n` +
    `按下面九节输出。每节先单独一行写小标题（写在【】里），再写内容；不要别的标题、序号和说明。原文没有材料、也推不出来的那一节，只写「原文未写」。\n` +
    // rp-d7：撤掉 rp-d5/d6 加的「凭什么立足、最怕丢什么、败露了落到什么下场、被人冒犯怎么应」——那是照着要挟场景替模型列好的答案，
    // 换一本书、换一个场面就不对路（12-28 用户：「不要去 overfit」）。这一节回到 rp-d4 的问法。
    `【身份与处境】${n}是谁，在这个世界里站在什么位置，听谁的、管着谁，日子是怎么过的。\n` +
    `【相貌与身段】原文写到的长相、身量、身段、穿着，旁人眼里${n}是什么样。\n` +
    `【性情】${n}的脾气和心思：在意什么、怕什么、要强在哪、软在哪。` +
    `原文多半只写了${n}在某几个人跟前的样子，写明是在谁跟前，不当成${n}对谁都这样；在别人跟前是什么样，照${n}的身份、出身和处境推出来写。\n` +
    `【说话】${n}开口的腔调：对不同的人怎么说话，急了、羞了、动情了各是什么口气。哪些说法常挂在嘴上，哪些原文里只出现过一两回，分开写明——写手会把列出来的当成口头禅。怎么叫人、怎么自称不在这一节写，只写在【称呼】里。\n` +
    `【原话】从材料里逐字摘出最能听出${n}腔调的话，每行一句，只写${n}说出口的那句话本身，和原文一字不差。\n` +
    `【称呼】${n}怎么自称（口头上换着用的自称都算，只用过一回的也写上），怎么叫身边的人，别人又怎么叫${n}。每个称呼写明是谁对谁说的、原文里出现过几回（数过再写，只有一两回的就写一两回），后面括号里照抄原文里出现它的那半句；原文里找不到这半句的称呼不写。\n` +
    `【身子与情事】原文写到的${n}的身子各处是什么样，哪里敏感，动情、泄身时是什么反应；在床上会说什么、做什么，主动时怎么撩拨、怎么哄、用什么手段；` +
    `情事上被调教出了什么、学会了什么。这一节概括身子和习惯，不按场次复述经过——经过只在【与要紧的人】里讲。\n` +
    `【与要紧的人】${n}和身边要紧的人各是什么关系、什么态度。` +
    (f
      ? `其中和「${f}」的要写足：两人之间到目前为止发生过的事，按先后一件一件写清楚（谁做了什么、${n}当时怎样、过后怎样），` +
        `${n}现在对${f}的心思；还有${n}瞒着谁什么、谁知道什么。\n`
      : `每个人都写清两人之间发生过什么、${n}现在是什么心思；还有${n}瞒着谁什么、谁知道什么。\n`) +
    `【眼下】材料结束的时候，${n}在哪、刚经历了什么、身上和心里带着什么；只写眼下的样子，不再复述经过。`;
  const user =
    (p.codexNotes?.trim() ? `【读书笔记里记的${n}】\n${p.codexNotes.trim()}\n\n` : '') +
    `【原文里写到${n}的段落】\n${p.excerptText}`;
  return [
    { role: 'system', content: system },
    { role: 'user', content: user },
  ];
}

// ───────────────────────────── 解析 ─────────────────────────────

const HEADER_RE = /^\s*(?:#+\s*)?(?:\*\*)?【\s*([^】]{1,12}?)\s*】(?:\*\*)?\s*[:：]?\s*(.*)$/;

/** 把模型的输出按【小标题】切成节。认不出的标题丢掉；一节都没有就返回空对象。 */
export function parseDossierSections(raw: string): Partial<Record<DossierSection, string>> {
  const known = new Set<string>(DOSSIER_SECTIONS);
  const out: Partial<Record<DossierSection, string>> = {};
  let cur: DossierSection | null = null;
  let buf: string[] = [];
  const flush = () => {
    if (!cur) return;
    const text = buf.join('\n').trim();
    if (text && text !== '原文未写' && text !== '原文未写。') out[cur] = text;
    buf = [];
  };
  for (const line of raw.split(/\r?\n/)) {
    const m = HEADER_RE.exec(line);
    if (m && known.has(m[1])) {
      flush();
      cur = m[1] as DossierSection;
      if (m[2].trim()) buf.push(m[2].trim());
    } else if (m) {
      // 模型自己加的别的小标题：到此为止，不并进上一节。
      flush();
      cur = null;
    } else if (cur) {
      buf.push(line);
    }
  }
  flush();
  return out;
}

function squash(s: string): string {
  return s.replace(/[\s　]+/g, '');
}

/** 去掉行首的序号、破折号和两头的引号。 */
function cleanQuoteLine(line: string): string {
  return line
    .trim()
    .replace(/^[-•·*\d.、)）\s]+/, '')
    .replace(/^[“"「『]+/, '')
    .replace(/[”"」』]+$/, '')
    .trim();
}

/**
 * 「原话」逐句核对：这句话（去掉空白后）必须在原文里原样出现过，否则丢掉。
 * 返回核对通过的句子（去重，保持顺序）。纯函数。
 */
export function verifyQuotes(section: string | undefined, sourceText: string | string[]): string[] {
  if (!section) return [];
  // 一小段一小段地比，不跨段：前一段的末尾接后一段的开头拼出来的句子不算数。
  const sources = (Array.isArray(sourceText) ? sourceText : [sourceText]).flatMap((s) => s.split(/\r?\n/)).map(squash);
  const out: string[] = [];
  const seen = new Set<string>();
  for (const line of section.split(/\r?\n/)) {
    const q = cleanQuoteLine(line);
    const key = squash(q);
    // 太短的（「嗯。」）到处都是，核对不出什么。
    if (key.length < 4 || seen.has(key)) continue;
    if (!sources.some((s) => s.includes(key))) continue;
    seen.add(key);
    out.push(q);
  }
  return out.slice(0, 16);
}

/**
 * 〔说话〕〔称呼〕里引号括起来的短说法（叫法、口头的词），按原文实际数一遍，标在后面：「小妹」→「小妹」（原文 1 回）。
 * 模型数不准，会把只出现一回的写成「口头话」，写手照着就一口一个；代码数的数标在旁边，写手信这个。
 * 只标两到六个字的（一个字的到处都是，长的是整句话，不是叫法）；原文摘录里一回都没有的标「原文里没有」。纯函数。
 */
export function annotateTermCounts(section: string, sourceText: string): string {
  const counted = new Set<string>();
  return section.replace(/([“「"『])([^“”「」"『』\n]{2,6})([”」"』])(?![（(]原文)/g, (all, open: string, term: string, close: string) => {
    const t = term.trim();
    if (t.length < 2 || /[，。！？、…,.!?]/.test(t)) return all;
    // 同一个说法在一节里只标第一次，免得满篇括号。
    if (counted.has(t)) return all;
    counted.add(t);
    const n = sourceText.split(t).length - 1;
    return `${open}${term}${close}${n > 0 ? `（原文 ${n} 回）` : '（原文里没有）'}`;
  });
}

/** 模型的输出 → 小传。sections 里的「原话」换成核对过的；at 由调用方（代码）给。 */
export function assembleDossier(p: {
  raw: string;
  name: string;
  focus: string;
  at: ReadPos;
  runs: PassageRun[];
  partial: boolean;
  model: string;
  now: number;
}): Dossier | null {
  const sections = parseDossierSections(p.raw);
  const sourceText = p.runs.map((r) => r.text).join('\n');
  const quotes = verifyQuotes(sections['原话'], sourceText);
  delete sections['原话'];
  for (const key of ['说话', '称呼'] as const) {
    const text = sections[key];
    if (text) sections[key] = annotateTermCounts(text, sourceText);
  }
  // 至少要立住两节，否则当作没写成。
  if (Object.keys(sections).length < 2) return null;
  const stamp = { name: p.name, focus: p.focus, at: { ...p.at }, promptVersion: DOSSIER_PROMPT_VERSION, createdAt: p.now };
  return { id: dossierId(stamp), ...stamp, sections, quotes, runs: p.runs, partial: p.partial, model: p.model };
}

// ───────────────────────────── 取用 ─────────────────────────────

/**
 * 取一份能用的小传：同一个人、同一个侧重对象、立传位置不晚于给定的位置，取位置最靠后的
 *（同一个位置有几份就取最新立的）。没有就返回 null（要另立）。这是小传的防剧透门。
 * 只看索引行就能挑，所以正文和索引都能传进来。
 */
export function pickDossier<T extends DossierMeta>(list: T[], name: string, focus: string, pos: ReadPos): T | null {
  let best: T | null = null;
  for (const d of list) {
    if (d.name !== name || d.focus !== focus) continue;
    if (d.promptVersion !== DOSSIER_PROMPT_VERSION) continue;
    if (!posLE(d.at, pos)) continue;
    const cmp = best ? comparePos(d.at, best.at) : 1;
    if (cmp > 0 || (cmp === 0 && best && d.createdAt > best.createdAt)) best = d;
  }
  return best;
}

/** 立传之后又读了不少她的戏：该重立了。fresh = 立传位置之后新读到的、写到她的小段。 */
export function isDossierStale(d: Dossier, pos: ReadPos, fresh: PassageRun[]): boolean {
  if (fresh.length === 0) return false;
  const chars = fresh.reduce((n, r) => n + r.text.length, 0);
  if (chars >= 2400) return true;
  return pos.chapterIdx - d.at.chapterIdx >= 2;
}

/**
 * 同一个人、同一个侧重，没有存档在用的小传最多留这么多份（超出丢最早立的）。
 * 以前只留三版，读者回到旧位置时那一份多半已经被挤掉、只能重立；现在一份一个文件，留着不碍事，
 * 这个数只是防止无限长下去。存档正在用的不算在里面，永远不丢。
 */
export const KEEP_UNREFERENCED = 40;

/**
 * 放进一份新立的小传之后，索引里哪些留、哪些丢。纯函数。
 *
 * - 存档引用着的（referenced）一律留：存档钉住的就是它，丢了那场戏就换了底。
 * - 旧版提示词立的、又没有存档在用的：丢。pickDossier 不认旧版，留着只占地方，也不该占名额。
 * - 同一个人、同一侧重、同一位置、同一版本有更新的一份（手动重立）：旧的那份没人用就丢。
 * - 其余的都留，直到超过 KEEP_UNREFERENCED，丢最早立的；刚放进来的这一份不丢。
 *
 * referenced 为 null = 这次没读成存档列表，不知道谁在用：只加不丢。
 */
export function pruneDossiers(
  list: DossierMeta[],
  added: DossierMeta,
  referenced: ReadonlySet<string> | null,
): { keep: DossierMeta[]; drop: DossierMeta[] } {
  const all = [...list.filter((x) => x.id !== added.id), added];
  if (!referenced) return { keep: all, drop: [] };
  const dropIds = new Set<string>();
  const groupOf = (x: DossierMeta) => `${x.name}\u0001${x.focus}`;
  const groups = new Map<string, DossierMeta[]>();
  for (const x of all) {
    if (x.id === added.id || referenced.has(x.id)) continue;
    if (x.promptVersion !== DOSSIER_PROMPT_VERSION) {
      dropIds.add(x.id);
      continue;
    }
    const superseded = all.some(
      (y) =>
        y.id !== x.id && groupOf(y) === groupOf(x) && y.promptVersion === x.promptVersion && comparePos(y.at, x.at) === 0 &&
        (y.createdAt > x.createdAt || (y.createdAt === x.createdAt && y.id === added.id)),
    );
    if (superseded) {
      dropIds.add(x.id);
      continue;
    }
    groups.set(groupOf(x), [...(groups.get(groupOf(x)) ?? []), x]);
  }
  for (const [key, loose] of groups) {
    // 刚放进来的那一份没人引用时也占一个名额
    const room = Math.max(0, KEEP_UNREFERENCED - (groupOf(added) === key && !referenced.has(added.id) ? 1 : 0));
    if (loose.length <= room) continue;
    const oldestFirst = [...loose].sort((a, b) => a.createdAt - b.createdAt || comparePos(a.at, b.at));
    for (const x of oldestFirst.slice(0, loose.length - room)) dropIds.add(x.id);
  }
  return { keep: all.filter((x) => !dropIds.has(x.id)), drop: all.filter((x) => dropIds.has(x.id)) };
}

// ───────────────────────────── 给写手看的样子 ─────────────────────────────

/** 小传正文（不含原文摘录）。 */
export function dossierText(d: Dossier, opts: { brief?: boolean } = {}): string {
  const order: DossierSection[] = opts.brief
    ? ['身份与处境', '相貌与身段', '性情', '说话', '称呼', '与要紧的人', '眼下']
    : ['身份与处境', '相貌与身段', '性情', '说话', '称呼', '身子与情事', '与要紧的人', '眼下'];
  const parts: string[] = [];
  for (const key of order) {
    const text = d.sections[key];
    if (text) parts.push(`〔${key}〕${text}`);
  }
  return parts.join('\n');
}

/** 写的时候带上的原文小段（比立传时少一些，挑最要紧的）。 */
export function dossierExcerpts(d: Dossier, chapters: ChapterRecord[], budgetChars: number): string {
  return formatExcerpts(chooseExcerpts(d.runs, budgetChars), chapters);
}

// ───────────────────────────── 落盘 ─────────────────────────────

/** 磁盘上读回来的东西 → 合法的小传数组；坏的丢掉，永不抛。 */
export function sanitizeDossiers(raw: unknown): Dossier[] {
  if (!Array.isArray(raw)) return [];
  const known = new Set<string>(DOSSIER_SECTIONS);
  const out: Dossier[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const r = item as Record<string, unknown>;
    if (typeof r.name !== 'string' || !r.name.trim()) continue;
    const at = sanitizePos(r.at);
    if (!at) continue;
    const sections: Partial<Record<DossierSection, string>> = {};
    if (r.sections && typeof r.sections === 'object') {
      for (const [k, v] of Object.entries(r.sections as Record<string, unknown>)) {
        if (known.has(k) && k !== '原话' && typeof v === 'string' && v.trim()) sections[k as DossierSection] = v;
      }
    }
    if (Object.keys(sections).length === 0) continue;
    const stamp = {
      name: r.name.trim(),
      focus: typeof r.focus === 'string' ? r.focus : '',
      at,
      promptVersion: typeof r.promptVersion === 'string' ? r.promptVersion : '',
      createdAt: typeof r.createdAt === 'number' && Number.isFinite(r.createdAt) ? r.createdAt : 0,
    };
    out.push({
      // 老版本存的没有编号：照同一个算法补一个
      id: typeof r.id === 'string' && ID_RE.test(r.id) ? r.id : dossierId(stamp),
      ...stamp,
      sections,
      quotes: Array.isArray(r.quotes) ? r.quotes.filter((q): q is string => typeof q === 'string' && q.length > 0).slice(0, 16) : [],
      runs: sanitizeRuns(r.runs),
      partial: r.partial === true,
      model: typeof r.model === 'string' ? r.model : '',
    });
  }
  return out;
}

/** 磁盘上读回来的索引 → 合法的索引行；坏的、重复的丢掉，永不抛。 */
export function sanitizeDossierIndex(raw: unknown): DossierMeta[] {
  if (!Array.isArray(raw)) return [];
  const out: DossierMeta[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const r = item as Record<string, unknown>;
    if (typeof r.id !== 'string' || !ID_RE.test(r.id) || seen.has(r.id)) continue;
    if (typeof r.name !== 'string' || !r.name.trim()) continue;
    const at = sanitizePos(r.at);
    if (!at) continue;
    seen.add(r.id);
    out.push({
      id: r.id,
      name: r.name.trim(),
      focus: typeof r.focus === 'string' ? r.focus : '',
      at,
      partial: r.partial === true,
      promptVersion: typeof r.promptVersion === 'string' ? r.promptVersion : '',
      createdAt: typeof r.createdAt === 'number' && Number.isFinite(r.createdAt) ? r.createdAt : 0,
    });
  }
  return out;
}
