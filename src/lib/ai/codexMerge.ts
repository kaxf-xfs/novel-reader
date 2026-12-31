/**
 * 增量 8 Task 4b: 结构化图鉴的确定性合并（YAGNI：先不引入 LLM 归并 pass，
 * 碎片化/重复人物列为真机验收项，观测到再补）。
 *
 * 红线 A：partials（来自 runPool 并发抽取，天然无序）折叠前必须按块 maxIdx
 * 升序排序，让「first-write-wins」等价于「最早块优先」——否则并发产出顺序
 * 可能让一个后续（更高 idx）块先被折叠，把「未来真名」错误地固化成
 * canonical name，绕开防剧透。
 *
 * 2026-12-30 认人规则重写（审计 docs/reports/2026-12-30-codex-merge-rules.md）。
 * 旧规则是「名字或任何一个别名撞上已有人物的名字或别名就算同一个人，取人物表里排
 * 最前的」，两本长篇里把鲁迪、艾莉丝并进了希露菲，把张铁并进了韩立。现在：
 *   1. 名字完全相同优先；
 *   2. 新来的别名里点了「恰好一个」已有人物的正式名字 → 是那个人
 *      （点到的是「姓 + 称呼」如「孙师兄」时，新来的名字里得带着这个姓才算）；
 *   3. 新来的名字是「恰好一个」已有人物的别名 → 是那个人；
 *      2 和 3 指向两个不同的人 → 信号打架，不并，当新人；
 *   4. 带间隔号的全名和它的第一段（「保罗·格雷拉特」/「保罗」）→ 同一个人；
 *   不做别名对别名。同一块里模型把两个名字分开列成两个人的，不拿 2、3、4 把他们并起来。
 * 别名只收专有的叫法：泛称不收，撞到别人名字或别名的不收，和别人名字只差一个字的
 * 不收，同一块里两个人都要的谁也不给。别名完全相同才算重复（不做子串吞并）。
 * 关系：已经对上正式名字的端点永远不改，只给对不上任何人的端点重新认人。
 *
 * 整个合并是「一块一块往下折」，每一步只看当前图鉴和这一块，所以分几次合并和
 * 一次合并结果一样（中途存档、读回来接着合也一样）。
 */

import type { Character, Codex, NamedAtIdx, Relation, Term, TextAtIdx } from './codex';
import type { CodexBlockResult } from './codexExtract';
import { kinTerm } from './kinTerm';
import { DIRECTED_KINDS } from './rankDirection';

function normalize(s: string): string {
  return s.trim().toLowerCase();
}

// ── 泛称 ────────────────────────────────────────────────────────────────────
// 代词、辈分和亲属称呼、职位、只描述外貌的叫法：谁都可能被这么叫，不能拿来认人。
// 词表拦不全（「猫娘」「北王」这类书里特有的叫法拦不住），拦不住的靠「不做别名对别名」
// 兜底：两个人就算共用一个别名，也不会因此并成一个人。
const GENERIC_WORDS = new Set(
  (
    '我 他 她 你 它 您 我们 他们 她们 自己 本人 某人 那人 此人 来人 对方 众人 ' +
    '主角 主人公 叙述者 旁白 作者 穿越者 系统 ' +
    '少年 少女 男子 女子 男人 女人 青年 中年人 老者 老人 老头 老头子 老太太 老妇 妇人 ' +
    '小孩 孩子 男孩 女孩 婴儿 姑娘 丫头 小子 小鬼 小家伙 家伙 大汉 壮汉 汉子 胖子 瘦子 丑汉 ' +
    '公子 小姐 大小姐 夫人 太太 老爷 少爷 大人 阁下 殿下 陛下 前辈 晚辈 道友 小友 兄弟 姐妹 朋友 同伴 伙伴 同学 ' +
    '妻子 丈夫 夫君 娘子 老婆 老公 未婚妻 未婚夫 恋人 情人 ' +
    '父亲 母亲 爹 娘 爹爹 娘亲 爸爸 妈妈 老爸 老妈 爷爷 奶奶 外公 外婆 祖父 祖母 ' +
    '儿子 女儿 孙子 孙女 哥哥 姐姐 弟弟 妹妹 兄长 长兄 长姐 ' +
    '叔父 叔叔 伯父 伯伯 舅舅 姑姑 阿姨 婶婶 嫂子 侄子 侄女 堂兄 堂弟 堂姐 堂妹 表兄 表弟 表姐 表妹 逆子 ' +
    '师父 师傅 师尊 老师 先生 徒弟 徒儿 弟子 学生 师兄 师弟 师姐 师妹 师叔 师伯 师侄 师祖 ' +
    '门主 帮主 宗主 掌门 掌柜 长老 堂主 护法 城主 家主 族长 村长 国王 女王 王后 皇帝 皇后 王子 公主 王女 ' +
    '队长 首领 头领 头目 老大 老二 老三 主人 仆人 女仆 管家 侍女 护卫 侍卫 骑士 刺客 杀手 劫匪 大夫 医生 掌事 ' +
    '神 神明 魔王 勇者 公主殿下 王子殿下 国王陛下 女王陛下 白发 黑发 红发 金发 银发 蓝发 绿发'
  ).split(' '),
);
// 「大哥」「三叔」「二师兄」这类排行 + 辈分
const ORDINAL_KIN_RE =
  /^[大二三四五六七八九十小老][哥姐弟妹叔伯舅姨姑婶嫂爷娘兄](?:哥|姐|弟|妹|叔|伯|舅|姨|姑|婶|嫂|爷|娘|父|母)?$|^[大二三四五六七八九十小]师[兄弟姐妹叔伯]$/u;
// 「第一王子」
const RANKED_TITLE_RE = /^第[一二三四五六七八九十]+(?:王子|公主|王女|皇子|皇女|夫人)$/u;
// 「白衣少女」「白发少女」「中年男子」：外貌、年纪 + 泛称
const APPEARANCE_RE =
  /^(?:[白黑红青蓝紫绿金银灰黄粉][衣发袍裙衫]|中年|年轻|年迈|年老|陌生|蒙面|神秘|美貌|貌美|貌丑|高大|矮小|瘦小|[小老那这该某])+的?(.+)$/u;

// 「红发贵族少女」「蓝发魔族小个子少女」：发色 / 衣着开头、泛称收尾，中间夹什么都算外貌描写
const APPEARANCE_LONG_RE =
  /^[白黑红青蓝紫绿金银灰黄粉][衣发袍裙衫].*(?:少女|少年|男子|女子|男人|女人|男性|女性|老者|老人|青年|大汉|汉子|小姐|姑娘|女孩|男孩|中年人|妇人)$/u;

/** 泛称（代词、辈分、职位、外貌）：不进别名，也不拿来当认人的钥匙。 */
export function isGenericAppellation(text: string): boolean {
  const t = normalize(text);
  if (Array.from(t).length <= 1) return true; // 空的、单字的（「我」「神」「娘」）一律算
  if (GENERIC_WORDS.has(t)) return true;
  if (ORDINAL_KIN_RE.test(t) || RANKED_TITLE_RE.test(t) || APPEARANCE_LONG_RE.test(t)) return true;
  const possessive = /^.+的(.+)$/u.exec(t); // 「韩立的三叔」「艾伦的妹妹」
  if (possessive && isGenericAppellation(possessive[1])) return true;
  const appearance = APPEARANCE_RE.exec(t);
  if (appearance && Array.from(appearance[1]).length > 1 && isGenericAppellation(appearance[1])) return true;
  return false;
}

// 「姓 + 称呼」：「孙师兄」「辛师弟」「钟师姑」「嫣小姐」「王长老」「李兄」。同姓的师兄、长老可以有好几个，
// 这种名字不算专名。「老张」「小李」不在内（和「小明」这种小名分不开）；「青松道人」「玄天真人」这类道号也不算。
const TITLED_NAME_RE =
  /^(.{1,2}?)(师兄|师弟|师姐|师妹|师叔|师伯|师姑|师侄|师祖|师父|师傅|师尊|师太|师娘|长老|护法|堂主|掌柜|管家|道友|道长|前辈|小姐|公子|姑娘|少爷|老爷|夫人|太太|先生|老师|大夫|大人|大哥|大姐|大嫂|大叔|大伯|大娘|大婶|大爷|老头|老汉|老者|婆婆)$|^(.)(兄|哥|姐|叔|伯|婶|嫂|爷)$/u;

/** 名字是「1～2 个字 + 称呼」就给出前面那 1～2 个字（姓，或名里的一个字）；不是就给 null。 */
function surnameOfTitledName(nameKey: string): string | null {
  const m = TITLED_NAME_RE.exec(nameKey);
  if (!m) return null;
  return m[1] ?? m[3];
}

/**
 * 「只差一个字」：三四个字、一样长、恰好一个字不同（「希露弗」对「希露菲」）。
 * 两个字的不算（同姓的两个人太常见）；带间隔号的全名不算（同姓兄妹的全名本来就像）。
 */
function isNearName(a: string, b: string): boolean {
  const x = Array.from(normalize(a));
  const y = Array.from(normalize(b));
  if (x.length !== y.length || x.length < 3 || x.length > 4) return false;
  let diff = 0;
  for (let i = 0; i < x.length; i++) if (x[i] !== y[i]) diff++;
  return diff === 1;
}

// ── 人物表索引 ───────────────────────────────────────────────────────────────

interface Roster {
  /** 规范化名字 → 人物表下标（旧图鉴里万一有同名的，取最前那条）。 */
  byName: Map<string, number>;
  /** 规范化别名 → 有这个别名的人物下标。泛称别名（旧图鉴里可能有）不进这张表。 */
  aliasOwners: Map<string, Set<number>>;
}

function buildRoster(chars: Character[]): Roster {
  const byName = new Map<string, number>();
  const aliasOwners = new Map<string, Set<number>>();
  chars.forEach((c, i) => {
    const key = normalize(c.name);
    if (!byName.has(key)) byName.set(key, i);
  });
  chars.forEach((c, i) => {
    for (const a of c.aliases) {
      if (isGenericAppellation(a.text)) continue;
      const key = normalize(a.text);
      let owners = aliasOwners.get(key);
      if (!owners) aliasOwners.set(key, (owners = new Set()));
      owners.add(i);
    }
  });
  return { byName, aliasOwners };
}

/** 这个叫法是不是「恰好一个人」的别名；是就给那个人的下标。 */
function soleAliasOwner(roster: Roster, key: string): number {
  const owners = roster.aliasOwners.get(key);
  if (!owners || owners.size !== 1) return -1;
  return owners.values().next().value as number;
}

/**
 * 认人。blockNames 是这一块里所有新来人物的名字：模型在同一块里把两个名字分开列，
 * 就是认为他们是两个人，不拿别名把他们并起来（凡人里韩立挂了错别名「曲魂」，
 * 后面每一块韩立和曲魂都同时出场）。
 */
function findCharacterIndex(
  chars: Character[],
  roster: Roster,
  incoming: Character,
  blockNames: Set<string>,
): number {
  const nameKey = normalize(incoming.name);
  const nameIsGeneric = isGenericAppellation(incoming.name);
  const exact = roster.byName.get(nameKey) ?? -1;

  // 别名里点到的已有人物正式名字（泛称名字、这一块里另列的人不算）。
  // 点到的名字是「姓 + 称呼」（「孙师兄」）时，光凭它认不了人：同姓的师兄不止一个。新来的名字里
  // 带着同一个姓（或名里的那个字）才算数——「司马天，别名司马师兄」「白嫣儿，别名嫣小姐」认，
  // 「血河殿青年，别名孙师兄」不认（魔天记把血河殿的孙师兄并进了蛮鬼宗的孙师兄）。
  const named = new Set<number>();
  for (const a of incoming.aliases) {
    const key = normalize(a.text);
    if (key === nameKey || blockNames.has(key) || isGenericAppellation(a.text)) continue;
    const i = roster.byName.get(key);
    if (i === undefined) continue;
    const surname = surnameOfTitledName(key);
    if (surname !== null && !nameKey.includes(surname)) continue;
    named.add(i);
  }
  const byNamedAlias = named.size === 1 ? (named.values().next().value as number) : -1;

  // 名字是泛称（「少女」「大哥」）又在别名里点了某人的正式名字：听正式名字的，
  // 别掉进同名的泛称条目里。
  if (nameIsGeneric && byNamedAlias !== -1) return byNamedAlias;
  if (exact !== -1) return exact;
  // 新来的名字是「恰好一个」已有人物的别名（那个人没在这一块里另列）
  let byOwnName = -1;
  if (!nameIsGeneric) {
    const owner = soleAliasOwner(roster, nameKey);
    if (owner !== -1 && !blockNames.has(normalize(chars[owner].name))) byOwnName = owner;
  }
  // 别名说是甲、名字说是乙：两个信号打架，谁也不并，当新人（并错了会把两个人的事搅在一起，
  // 多出一条只是零碎；新人的名字照旧从乙的别名里收回，见 mergeCodex）。
  if (byNamedAlias !== -1 && byOwnName !== -1 && byNamedAlias !== byOwnName) return -1;
  if (byNamedAlias !== -1) return byNamedAlias;
  if (byOwnName !== -1) return byOwnName;
  if (!nameIsGeneric) {
    const viaFullName = matchByGivenName(chars, roster, nameKey);
    if (viaFullName !== -1 && !blockNames.has(normalize(chars[viaFullName].name))) return viaFullName;
  }
  return -1;
}

/**
 * 带间隔号的译名：「保罗·格雷拉特」的第一段「保罗」恰好是一个已有人物的名字（或独有别名），
 * 或者反过来，新来的「保罗」恰好是一个已有人物全名的第一段 → 同一个人。
 * 头几十章是几块同时抽、互相看不到名册，有的块写全名、有的块只写名，这条把它们接上
 * （无职里保罗、菲利普、列妲、伊佐露缇都是这么拆成几条的）。只看第一段，同姓不算。
 */
function matchByGivenName(chars: Character[], roster: Roster, nameKey: string): number {
  const SEP = /[·・‧•]/u;
  // 第一段是称号（「水神·伊佐露缇」的「水神」）：称号会换人当（无职里水神、剑神、北神都不止一任），
  // 不能凭它认人。两个方向都不认：「水神·伊佐露缇」不并进「水神」，新来的「水神」也不并进「水神·伊佐露缇」。
  const TITLE_END = /[神王帝皇圣尊后君侯爵仙祖]$/u;
  if (SEP.test(nameKey)) {
    const given = nameKey.split(SEP)[0].trim();
    if (Array.from(given).length < 2 || isGenericAppellation(given) || TITLE_END.test(given)) return -1;
    const byName = roster.byName.get(given);
    return byName !== undefined ? byName : soleAliasOwner(roster, given);
  }
  if (TITLE_END.test(nameKey)) return -1;
  let found = -1;
  for (const [otherKey, i] of roster.byName) {
    if (!SEP.test(otherKey) || otherKey.split(SEP)[0].trim() !== nameKey) continue;
    if (found !== -1 && found !== i) return -1; // 不止一个人的全名以它开头：拿不准，不认
    found = i;
  }
  return found;
}

/**
 * 给 target（人物表下标；-1 = 还没进表的新人）挑能收的别名。
 * 不收：空的、和自己名字一样的、泛称、别人的名字（人物表里的和这一块里另列的）、
 * 别人已有的别名、和别人名字只差一个字的、这一块里不止一个人要的、已经有的。
 */
function acceptAliases(
  chars: Character[],
  roster: Roster,
  target: number,
  ownName: string,
  have: TextAtIdx[],
  candidates: TextAtIdx[],
  blockNames: Set<string>,
  contested: Set<string>,
): TextAtIdx[] {
  const ownKey = normalize(ownName);
  const seen = new Set(have.map((a) => normalize(a.text)));
  const out = [...have];
  for (const a of candidates) {
    const key = normalize(a.text);
    if (!key || key === ownKey || seen.has(key)) continue;
    if (isGenericAppellation(a.text)) continue;
    if (contested.has(key)) continue;
    const nameOwner = roster.byName.get(key);
    if (nameOwner !== undefined && nameOwner !== target) continue;
    if (blockNames.has(key)) continue;
    const owners = roster.aliasOwners.get(key);
    if (owners && !(owners.size === 1 && owners.has(target))) continue;
    let near = false;
    for (const [otherKey, i] of roster.byName) {
      if (i !== target && otherKey !== ownKey && isNearName(key, otherKey)) { near = true; break; }
    }
    if (!near) for (const otherKey of blockNames) {
      if (otherKey !== ownKey && isNearName(key, otherKey)) { near = true; break; }
    }
    if (near) continue;
    seen.add(key);
    out.push({ text: a.text.trim(), idx: a.idx });
  }
  return out;
}

// 规范化：去首尾空白 + 去掉句末标点 + 再次去首尾空白，用于判断"是否互为子串"，
// 不用于最终展示文本。二次 trim 是必须的：形如「出身贫寒 。」（标点前带空格）
// 剥掉句末标点后会留下尾部空格，若不再 trim 一次就无法归一到「出身贫寒」。
function normalizeForContainment(s: string): string {
  return s
    .trim()
    .replace(/[。！？，；、,.!?;]+$/u, '')
    .trim();
}

/**
 * 包含关系去重：新碎片的规范化文本若是已存在碎片的子串（或反之），只保留更长者。
 * 红线：保留更长者时，idx 取被保留的那条（更长的那条）自身的 idx——绝不取两者
 * 中的较小值，也绝不沿用被丢弃的较短碎片的 idx。更长的文本承载的信息就是在它
 * 自己的 idx 才被揭示的，去重不能让信息提前于其被揭示的时间点展示。
 *
 * 一条新碎片可能同时文本包含多条已存在的碎片（例如新碎片是多条旧碎片拼接后的
 * 概括），此时必须把所有被包含的旧碎片都找出来并移除，只插入一次新碎片——
 * 而不是只处理第一条匹配就 break，导致其余被包含的旧碎片沦为冗余的"未去重"条目。
 *
 * 只用于身份、来历、经历、设定释义。**别名不走这里**：「鲁迪」是「鲁迪乌斯·格雷拉特」
 * 的子串，按这条规则会被删掉，之后单叫「鲁迪」的就对不上人（别名见 acceptAliases）。
 */
function dedupeTextAtIdx(base: TextAtIdx[], incoming: TextAtIdx[]): TextAtIdx[] {
  let out = [...base];
  for (const x of incoming) {
    const xNorm = normalizeForContainment(x.text);

    // 精确重复（含规范化后相同）→ 丢弃新条目，保留旧条目原样（fold 顺序中先出现的那条）
    const exactDup = out.some((e) => normalizeForContainment(e.text) === xNorm);
    if (exactDup) continue;

    // 已存在某条严格更长且包含新条目 → 新条目已被吸收，直接丢弃
    const dominatedByExisting = out.some((e) => {
      const eNorm = normalizeForContainment(e.text);
      return eNorm.length > xNorm.length && eNorm.includes(xNorm);
    });
    if (dominatedByExisting) continue;

    // 新条目严格更长且包含某些旧条目 → 找出全部（可能不止一条）被吸收的旧条目，
    // 一次性移除，只插入一次新条目（自带它自己的 idx）
    const subsumed = out.filter((e) => {
      const eNorm = normalizeForContainment(e.text);
      return xNorm.length > eNorm.length && xNorm.includes(eNorm);
    });
    if (subsumed.length > 0) {
      out = out.filter((e) => !subsumed.includes(e));
    }
    out.push(x);
  }
  return out;
}

function dedupeNamedAtIdx(base: NamedAtIdx[], incoming: NamedAtIdx[]): NamedAtIdx[] {
  const seen = new Set(base.map((x) => `${x.name} ${x.idx}`));
  const out = [...base];
  for (const x of incoming) {
    const key = `${x.name} ${x.idx}`;
    if (!seen.has(key)) {
      seen.add(key);
      out.push(x);
    }
  }
  return out;
}

function mergeCharacterInto(base: Character, incoming: Character, aliases: TextAtIdx[]): Character {
  return {
    name: base.name, // A 红线：永不被后续块覆盖（partials 已按 maxIdx 升序折叠，base 恒是最早块）
    aliases,
    identity: dedupeTextAtIdx(base.identity, incoming.identity),
    origin: dedupeTextAtIdx(base.origin ?? [], incoming.origin ?? []),
    groups: dedupeNamedAtIdx(base.groups, incoming.groups),
    firstChapterIdx: Math.min(base.firstChapterIdx, incoming.firstChapterIdx),
    events: dedupeTextAtIdx(base.events ?? [], incoming.events ?? []),
  };
}

/**
 * 关系去重键。「亲属」把亲属词也算进去：父子、兄妹、叔侄现在都叫「亲属」，只按 from / to / kind 去重的话
 * 同一对人只留得住最早那条说明，第一条读错了（父女）后面对的（兄妹）就进不来。不同的亲属词都留下，
 * 哪条对由用的地方自己判断（summaryBackground 遇到说法不一的这一对干脆不写）。其它 kind 不变。
 *
 * 比的是亲属词（kinTerm），不是说明全文：「生父」「父子」「父子，表面不认亲」是同一件事，只留最早那条
 * ——按全文比的时候，同一对人每隔几块就多一条（无职：艾伦和菲利普 8 条、亲属类 92 条）。
 * 留最早那条、不换成后来更详细的说明：后来的说明里可能带着后面才揭示的事，而留下的这条盖的是早的章号。
 *
 * 「亲属」的键不分方向：模型常从主角这头写（「艾伦 → 菲利普：父子」），和约定的长 → 幼相反，
 * 按方向分的话同一件事正反各存一条。方向写反过这件事本身要记住（哪条对说不准，背景不能写这一对），
 * 记在留下的那条上：flippedAt = 最早一次写反是在哪一章（见 pushRelation）。
 */
function relationKey(r: Relation): string {
  const kind = normalize(r.kind);
  const [a, b] = [normalize(r.from), normalize(r.to)].sort();
  // 上下级 / 主仆 / 师徒也不分方向：同一对人正反各写一条的只留最早那条（界面的 buildGroupedRoster 本来就这么取）。
  if (DIRECTED_KINDS.has(kind)) return `${a} ${b} ${kind}`;
  if (kind !== '亲属') return `${normalize(r.from)} ${normalize(r.to)} ${kind}`;
  return `${a} ${b} 亲属 ${normalize(kinTerm(r.note))}`;
}

/**
 * 往关系表里收一条：键没见过就收；见过就不收（留最早那条）。重复的那条是「亲属」而且方向和留下的相反，
 * 就在留下的那条上记 flippedAt（那条的章号；记最早的一次）。at 是「键 → 在 out 里的下标」。
 */
function pushRelation(out: Relation[], at: Map<string, number>, r: Relation): void {
  const key = relationKey(r);
  const i = at.get(key);
  if (i === undefined) {
    at.set(key, out.length);
    out.push(r);
    return;
  }
  if (normalize(r.kind) !== '亲属') return;
  const kept = out[i];
  const flipped = normalize(kept.from) !== normalize(r.from);
  // 被并掉的这条自己也可能带着记号（旧图鉴里正反各存了一条、各自又并过别的）
  const candidates = [kept.flippedAt, r.flippedAt, flipped ? r.idx : undefined].filter((x): x is number => x !== undefined);
  if (!candidates.length) return;
  const flippedAt = Math.min(...candidates);
  if (flippedAt !== kept.flippedAt) out[i] = { ...kept, flippedAt };
}

/** 按去重键只留最早出现的那条（顺序不变），同时给出「键 → 下标」。 */
function dedupeRelations(relations: Relation[]): { relations: Relation[]; at: Map<string, number> } {
  const out: Relation[] = [];
  const at = new Map<string, number>();
  for (const r of relations) pushRelation(out, at, r);
  return { relations: out, at };
}

/**
 * 只给「对不上任何人」的端点重新认人：端点已经是某人的正式名字就永远不动（一次错并
 * 不会回头改写整本书）；对不上的，如果是恰好一个人的别名，就换成那个人的名字
 * （关系里先用了绰号、绰号后来才挂到人身上，这样能接上）。换完会变成自己对自己的不换。
 */
function reattachDanglingRelations(relations: Relation[], chars: Character[], roster: Roster): Relation[] {
  const fix = (endpoint: string): string => {
    const key = normalize(endpoint);
    if (roster.byName.has(key)) return endpoint;
    const owner = soleAliasOwner(roster, key);
    return owner === -1 ? endpoint : chars[owner].name;
  };
  let changed = false;
  const mapped = relations.map((r) => {
    const from = fix(r.from);
    const to = fix(r.to);
    if (from === r.from && to === r.to) return r;
    if (normalize(from) === normalize(to)) return r;
    changed = true;
    return { ...r, from, to };
  });
  if (!changed) return relations;
  return dedupeRelations(mapped).relations;
}

export function mergeCodex(existing: Codex, blockResults: CodexBlockResult[]): Codex {
  const sorted = [...blockResults].sort((a, b) => a.maxIdx - b.maxIdx); // 红线 A

  const characters: Character[] = existing.characters.map((c) => ({ ...c }));
  const terms: Term[] = existing.terms.map((t) => ({ ...t }));
  // 已有图鉴先按现行的键去一遍重：改规则之前存下的图鉴里，同一对人的同一个亲属词有好几条。
  let relations: Relation[] = dedupeRelations(existing.relations).relations;

  for (const { partial } of sorted) {
    const incomingChars = (partial.characters ?? []).filter((c) => normalize(c.name) !== '');
    const blockNames = new Set(incomingChars.map((c) => normalize(c.name)));
    // 这一块里不止一个人要的别名（艾莉丝和艾伦同一批都得了绰号「小首席」）：谁也不给
    const claims = new Map<string, Set<string>>();
    for (const c of incomingChars) {
      for (const a of c.aliases) {
        const key = normalize(a.text);
        let who = claims.get(key);
        if (!who) claims.set(key, (who = new Set()));
        who.add(normalize(c.name));
      }
    }
    const contested = new Set<string>();
    for (const [key, who] of claims) if (who.size > 1) contested.add(key);

    /** 这一块里的名字 → 并进了人物表里的谁（名字不一样时才记），给这一块的关系对人用。 */
    const renamed = new Map<string, string>();

    for (const incoming of incomingChars) {
      const roster = buildRoster(characters);
      const idx = findCharacterIndex(characters, roster, incoming, blockNames);
      const nameKey = normalize(incoming.name);
      // 自己的名字单独算：并进别人时，它是「这个人的另一个叫法」，不受 blockNames 限制
      const otherBlockNames = new Set(blockNames);
      otherBlockNames.delete(nameKey);

      if (idx === -1) {
        const fresh: Character = {
          ...incoming,
          aliases: acceptAliases(characters, roster, -1, incoming.name, [], incoming.aliases, otherBlockNames, contested),
        };
        // 新人的名字就是他的了：别人身上和它完全一样的别名拿掉。「只差一个字」只用来挡新别名
        //（acceptAliases），不删已有的：新来一个读错的「希露弗」，不能把希露菲叶特的正确别名「希露菲」删了。
        for (let i = 0; i < characters.length; i++) {
          const c = characters[i];
          const kept = c.aliases.filter((a) => normalize(a.text) !== nameKey);
          if (kept.length !== c.aliases.length) characters[i] = { ...c, aliases: kept };
        }
        characters.push(fresh);
      } else {
        const base = characters[idx];
        const candidates =
          normalize(base.name) === nameKey
            ? incoming.aliases
            : [...incoming.aliases, { text: incoming.name, idx: incoming.firstChapterIdx }];
        const aliases = acceptAliases(characters, roster, idx, base.name, base.aliases, candidates, otherBlockNames, contested);
        characters[idx] = mergeCharacterInto(base, incoming, aliases);
        if (normalize(base.name) !== nameKey) {
          renamed.set(nameKey, base.name);
          // 这一块点名说「这个叫法是 base」，可它早先挂在别人身上（凡人：「曲魂」挂在韩立身上，
          // 这里来的是「曲魂，别名张铁」）：两边说法打架，这个别名从别人身上拿掉，谁也不留。
          const owners = roster.aliasOwners.get(nameKey);
          if (owners) {
            for (const o of owners) {
              if (o === idx) continue;
              const c = characters[o];
              characters[o] = { ...c, aliases: c.aliases.filter((a) => normalize(a.text) !== nameKey) };
            }
          }
        }
      }
    }

    for (const incomingTerm of partial.terms ?? []) {
      const idx = terms.findIndex((t) => normalize(t.name) === normalize(incomingTerm.name));
      if (idx === -1) {
        terms.push({ ...incomingTerm });
      } else {
        terms[idx] = {
          name: terms[idx].name,
          category: terms[idx].category, // first-write-wins：不被后块改判
          def: dedupeTextAtIdx(terms[idx].def, incomingTerm.def),
          firstChapterIdx: Math.min(terms[idx].firstChapterIdx, incomingTerm.firstChapterIdx),
        };
      }
    }

    const roster = buildRoster(characters);
    // 先把以前对不上人的端点重新认一遍（人物表这一块刚变过），再收这一块的关系
    relations = reattachDanglingRelations(relations, characters, roster);

    const deduped = dedupeRelations(relations);
    relations = deduped.relations;
    const resolve = (endpoint: string): string => {
      const key = normalize(endpoint);
      const viaBlock = renamed.get(key);
      if (viaBlock !== undefined) return viaBlock;
      const byName = roster.byName.get(key);
      if (byName !== undefined) return characters[byName].name;
      const owner = soleAliasOwner(roster, key);
      return owner === -1 ? endpoint : characters[owner].name;
    };
    for (const incomingRel of partial.relations ?? []) {
      if (normalize(incomingRel.from) === normalize(incomingRel.to)) continue; // 自己对自己
      let from = resolve(incomingRel.from);
      let to = resolve(incomingRel.to);
      if (normalize(from) === normalize(to)) {
        // 对完人变成自己对自己（多半是错别名）：保留原来的写法，宁可先悬着
        from = incomingRel.from;
        to = incomingRel.to;
      }
      pushRelation(relations, deduped.at, { ...incomingRel, from, to });
    }
  }

  return { characters, terms, relations };
}
