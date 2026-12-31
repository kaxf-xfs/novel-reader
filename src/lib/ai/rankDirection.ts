/**
 * 代码判方向（图鉴第二轮，复审 docs/reports/2026-12-30-atlas-round2-run-review.md §1.3）。
 *
 * 上下级 / 主仆 / 师徒约定「上 → 下」，模型有一成多写反。这里只在说明（note）自己写明了谁在下的时候对调，
 * **拿不准就不动**：
 *  A. 说明是「甲与乙」并列式，两头的身份词都在下面的词表里、分得出高低，低位写在前 → 对调；
 *  B. 说明里带人名，句式看得出谁在下（「乙称甲为主人」「甲是乙的弟子」「甲在乙麾下」「甲受雇于乙」「受其差遣」）；
 *  C. 说明只有一个纯隶属词（麾下 / 手下 / 属下 / 部下）→ from 是 to 的手下，对调；
 *  E.（复审里的可选第 5 条，默认关）并列式里甲的身份词出现在 to 的名字里 → 词序和 from / to 是反的。
 * A 另有一道「名字否决」（一直开着）：名字说明词序和 from / to 是反的（低位那个身份词就在 to 的名字里），A 就不动
 *（「艾伦 → 猫耳娘女仆：女仆与主人」箭头本来是对的）。只会让规则少动，不会多出对调。
 * 同一对人两个方向都有的只留一条（D）不在这里，在 codexExtract 的块内去重和 codexMerge 的去重键里。
 *
 * 专门避开的写法（单测里都有）：说明只有一个下位词（弟子 / 护卫 / 女仆——说的是哪一头看不出）、「其为 X」、
 * 带「副」的职位、没有主语的「奉命」、单说一头的职位（「乙为帮主」）、高低说不清的职位（王子 / 宰相、门主 / 师叔）、
 * 属格后面跟底层词（「乙的第一位弟子」：是说另一头是乙的弟子，还是乙是另一头的弟子，看不出；
 * 「乙最信任的将领」这类官职照判）、师徒里把家教当雇员比（「家庭教师与大小姐」记在师徒下，家教是师）。
 *
 * 词表按通用的职位分档写，不照哪一本书加词。动词表之前先看复审 §1.3「防过拟合」。
 */

export const DIRECTED_KINDS: ReadonlySet<string> = new Set(['上下级', '主仆', '师徒']);

export type DirectionRule = 'A' | 'B' | 'C' | 'E';

export interface DirectionInput {
  kind: string;
  note?: string;
  /** from / to 在文中可能的写法（名字、别名）。 */
  fromForms: readonly string[];
  toForms: readonly string[];
}

const words = (s: string): string[] => s.split(/\s+/u).filter(Boolean);

// ── 职位分档（数字大的在上；同档不比）────────────────────────────────────────────────
/** 4：一把手 */
const TOP = words(
  // 宗门
  '掌门 掌教 宗主 门主 教主 谷主 岛主 庄主 楼主 阁主 宫主 堡主 观主 馆主 盟主 ' +
    // 帮派 / 团伙
    '帮主 寨主 会长 团长 首领 头领 老大 大当家 船长 ' +
    // 官府 / 封地
    '皇帝 女帝 国王 女王 国君 君主 君王 天子 皇上 陛下 城主 领主 ' +
    // 家族
    '家主 族长 ' +
    // 主仆 / 雇佣
    '主人 主子 主上 主公 雇主 东家 老板',
);
/** 3：高层、分部之主、官和将 */
const UPPER = words('长老 护法 堂主 峰主 殿主 舵主 香主 院主 将军 将领 大将 统领 都督 大臣 太守 知府 县令 总管');
/** 2：管事的 */
const MID = words('执事 管事 头目 队长 小队长 组长 管家 掌柜 班头 校尉 百夫长');
/** 1：底层 */
const LOW = words(
  // 宗门 / 师门
  '弟子 门人 门徒 徒弟 徒儿 学生 门生 学徒 杂役 ' +
    // 帮派 / 团伙
    '帮众 喽啰 手下 属下 部下 下属 成员 队员 团员 小弟 打手 亲信 心腹 ' +
    // 官府 / 军中
    '士兵 兵卒 亲兵 衙役 差役 臣子 臣下 骑士 ' +
    // 家族
    '族人 家丁 下人 ' +
    // 主仆 / 雇佣
    '仆人 仆从 仆役 家仆 奴仆 奴隶 奴婢 婢女 侍女 女仆 丫鬟 丫环 护卫 保镖 侍卫 随从 侍从 跟班 小厮 书童 车夫 佣人 ' +
    '伙计 雇员 佣兵 家教 家庭教师 秘书 助手',
);
const RANK = new Map<string, number>();
for (const [list, rank] of [[TOP, 4], [UPPER, 3], [MID, 2], [LOW, 1]] as const) for (const w of list) RANK.set(w, rank);

/** 师门：师只和徒比（「师父与掌门」不比）。家教对学生是师，对雇主是雇员。 */
const TEACHER: ReadonlySet<string> = new Set(words('师父 师傅 师尊 老师 导师 恩师 教师'));
const TUTOR: ReadonlySet<string> = new Set(words('家教 家庭教师'));
const STUDENT: ReadonlySet<string> = new Set(words('徒弟 徒儿 弟子 学生 门生 学徒 门徒 传人'));
/** 家里的主称：只和家里的仆人一类比（「小姐与管事」「公子与长老」不比）。 */
const HOST: ReadonlySet<string> = new Set(words('小姐 大小姐 少爷 大少爷 公子 老爷 夫人 少夫人 太太 少主'));
const SERVANT: ReadonlySet<string> = new Set(
  words(
    '仆人 仆从 仆役 家仆 奴仆 奴隶 奴婢 婢女 侍女 女仆 丫鬟 丫环 护卫 保镖 侍卫 随从 侍从 跟班 小厮 书童 车夫 佣人 ' +
      '家丁 下人 管家 家教 家庭教师 秘书',
  ),
);

const ALL_WORDS: string[] = [...new Set([...RANK.keys(), ...TEACHER, ...STUDENT, ...HOST])].sort((a, b) => b.length - a.length);

/** 身份词前面带这些字的不认：副帮主、前掌门、少门主、老管家、其…、…的…、代掌门。 */
const BAD_PREFIX_RE = /[副前原代假准伪少老故先其之的未非半与和及是为]/u;
const PREFIX_MAX = 6;

/** 一小段文字是不是「（修饰）+ 身份词」：是就返回那个身份词。 */
function roleWord(text: string): string | null {
  const t = text.trim();
  if (!t) return null;
  const w = ALL_WORDS.find((x) => t.endsWith(x));
  if (!w) return null;
  const prefix = t.slice(0, t.length - w.length);
  if ([...prefix].length > PREFIX_MAX || BAD_PREFIX_RE.test(prefix) || /[\p{P}\s]/u.test(prefix)) return null;
  return w;
}

/** 两个身份词谁高：1 = a 高，-1 = b 高，0 = 不比。 */
function compare(a: string, b: string, kind: string): number {
  const teacherA = TEACHER.has(a) || TUTOR.has(a);
  const teacherB = TEACHER.has(b) || TUTOR.has(b);
  if (teacherA && STUDENT.has(b)) return 1;
  if (teacherB && STUDENT.has(a)) return -1;
  // 师徒类别下家教只算师：不拿它当雇员去和「大小姐」「家主」比
  if (kind === '师徒' && (TUTOR.has(a) || TUTOR.has(b))) return 0;
  if (HOST.has(a) && SERVANT.has(b)) return 1;
  if (HOST.has(b) && SERVANT.has(a)) return -1;
  if (TEACHER.has(a) || TEACHER.has(b) || HOST.has(a) || HOST.has(b)) return 0;
  const ra = RANK.get(a);
  const rb = RANK.get(b);
  if (ra === undefined || rb === undefined || ra === rb) return 0;
  return ra > rb ? 1 : -1;
}

/** 「甲是乙的 W」里的 W 说明甲在上还是在下。 */
function level(w: string, kind: string): 'high' | 'low' | null {
  if (TEACHER.has(w)) return 'high';
  if (TUTOR.has(w)) return kind === '师徒' ? 'high' : null; // 「某某的家教」：教他的，还是他雇的，看不出
  if (HOST.has(w)) return null;
  if (STUDENT.has(w)) return 'low';
  const r = RANK.get(w);
  if (r === undefined) return null;
  return r === 4 ? 'high' : 'low';
}

const SINGLE_HIGH: ReadonlySet<string> = new Set(['主', '师']);
const SINGLE_LOW: ReadonlySet<string> = new Set(['徒', '仆', '奴', '臣']);

/** 最底一档的身份词（弟子 / 护卫 / 女仆 / 骑士一类）。 */
function isBottom(tail: string): boolean {
  if (SINGLE_LOW.has(tail)) return true;
  const w = roleWord(tail);
  return w !== null && (RANK.get(w) === 1 || STUDENT.has(w));
}

function tailLevel(tail: string, kind: string): 'high' | 'low' | null {
  if (SINGLE_HIGH.has(tail)) return 'high';
  if (SINGLE_LOW.has(tail)) return 'low';
  const w = roleWord(tail);
  return w ? level(w, kind) : null;
}

// ── A / E：并列式 ────────────────────────────────────────────────────────────────────

const PAIR_SEP_RE = /[与和及、/／]/u;

/** 「甲与乙」→ 两头的身份词；切法不唯一、有一头认不出就返回 null。 */
function pairWords(seg: string): [string, string] | null {
  let found: [string, string] | null = null;
  const chars = [...seg];
  for (let i = 1; i < chars.length - 1; i++) {
    if (!PAIR_SEP_RE.test(chars[i])) continue;
    const x = roleWord(chars.slice(0, i).join(''));
    const y = roleWord(chars.slice(i + 1).join(''));
    if (!x || !y) continue;
    if (found) return null;
    found = [x, y];
  }
  return found;
}

// ── B：带人名的句式 ──────────────────────────────────────────────────────────────────

const F = '';
const T = '';
const P = `[${F}${T}]`;

/** 写法 + 带间隔号全名里的每一段（「绍罗斯·伯雷亚斯·格雷拉特」→ 伯雷亚斯）。 */
function expandForms(forms: readonly string[]): Set<string> {
  const out = new Set<string>();
  for (const raw of forms) {
    const f = raw.replace(/\s+/gu, '');
    if ([...f].length < 2) continue;
    out.add(f);
    for (const part of f.split(/[·・•]/u)) if ([...part].length >= 2) out.add(part);
  }
  return out;
}

/** 把说明里两个人的名字换成记号。两头共有的写法不认。 */
function markNames(text: string, fromForms: readonly string[], toForms: readonly string[]): string {
  const f = expandForms(fromForms);
  const t = expandForms(toForms);
  const all: { form: string; mark: string }[] = [];
  for (const x of f) if (!t.has(x)) all.push({ form: x, mark: F });
  for (const x of t) if (!f.has(x)) all.push({ form: x, mark: T });
  all.sort((a, b) => b.form.length - a.form.length);
  let out = text;
  for (const { form, mark } of all) out = out.split(form).join(mark);
  return out;
}

const SERVE_VERBS =
  '受雇于|效力于|效忠于|效忠|听命于|隶属于|隶属|臣服于|臣服|归顺于|归顺|服从于|服从|听从|服侍|侍奉|追随|投靠|投效|依附于|依附|受命于|辅佐';
const UNDER_WORDS = '麾下|手下|门下|座下|帐下|部下';
const ORDERED = '差遣|使唤|驱使|雇佣|雇用|管辖|节制|指挥|统领|调遣|管束|统辖|领导|号令';

const RE_SERVE = new RegExp(`^(${P})?(?:现|已|一直|暗中|誓死)?(?:${SERVE_VERBS})(${P})`, 'u');
const RE_UNDER = new RegExp(`^(${P})?(?:现|已)?(?:在|拜入|投入|投身|归入)(${P})(?:的|之)?(?:${UNDER_WORDS})`, 'u');
const RE_ORDERED = new RegExp(`^(${P})?受(${P})(?:的)?(?:${ORDERED})`, 'u');
const RE_ORDERED_QI = new RegExp(`^(${P})?受其(?:${ORDERED})`, 'u');
const RE_TITLE = new RegExp(`^(${P})(.{0,2}?)(称呼|称|认|奉|尊|拜|收|册封|封|任命|提拔)(${P})(?:为|作|做)(.{1,6})$`, 'u');
const RE_IS = new RegExp(`^(${P})?(?:是|为|乃|系|成为|成了|做了|当了|做|当|担任|作为|身为)(${P})(?:的|之)?(.{1,8})$`, 'u');
const RE_GENITIVE = new RegExp(`^(${P})([^的之与和及是为称收拜${F}${T}]{0,6})(?:的|之)(.{1,8})$`, 'u');
const RE_GENITIVE_UNDER = new RegExp(`^(${P})(?:的|之)?(?:${UNDER_WORDS}|属下)(.{0,6})$`, 'u');

const other = (who: string): string => (who === F ? T : F);

/** 一段说明里谁在下：返回 F / T，看不出返回 null。 */
function lowerSide(seg: string, kind: string): string | null {
  if (seg.includes('奉命')) return null; // 奉的是谁的命、谁奉命，常常说不清
  if (seg.includes('其')) {
    // 只认「受其差遣」这一种（其 = to）；「扶其为帮主」「收其为徒」不认
    const m = RE_ORDERED_QI.exec(seg);
    return m && (m[1] === undefined || m[1] === F) ? F : null;
  }
  let m = RE_SERVE.exec(seg) ?? RE_UNDER.exec(seg) ?? RE_ORDERED.exec(seg);
  if (m) {
    const subject = m[1] ?? other(m[2]);
    return subject === m[2] ? null : subject;
  }
  m = RE_TITLE.exec(seg);
  if (m) {
    const [, p1, , verb, p2, tail] = m;
    if (p1 === p2) return null;
    const lv = tailLevel(tail, kind);
    if (!lv) return null;
    const bestows = ['收', '册封', '封', '任命', '提拔'].includes(verb);
    if (lv === 'high') return bestows ? null : p1; // 「甲称 / 认 / 拜乙为主人 / 师」：甲在下
    // 「乙收 / 封 / 任命甲为 X」：甲在下；「乙称甲为骑士 / 弟子」只认最底一档
    if (bestows) return p2;
    return verb.startsWith('称') && isBottom(tail) ? p2 : null;
  }
  m = RE_IS.exec(seg);
  if (m) {
    const subject = m[1] ?? other(m[2]);
    if (subject === m[2]) return null;
    const lv = tailLevel(m[3], kind);
    if (!lv) return null;
    return lv === 'low' ? subject : m[2];
  }
  // 只写了一头的名字：「乙最信任的将领」「乙麾下大将」说的是另一头
  const marks = [...seg].filter((ch) => ch === F || ch === T).length;
  if (marks !== 1) return null;
  m = RE_GENITIVE_UNDER.exec(seg);
  if (m) {
    if (m[2] && tailLevel(m[2], kind) !== 'low') return null;
    return other(m[1]);
  }
  m = RE_GENITIVE.exec(seg);
  if (m) {
    const lv = tailLevel(m[3], kind);
    if (!lv) return null;
    // 「乙的第一位弟子」：和「说明只有一个下位词」是同一种歧义（也可能是说乙是另一头的弟子），不判；
    // 官职（「乙最信任的将领」）照判
    if (lv === 'low' && isBottom(m[3])) return null;
    return lv === 'low' ? other(m[1]) : m[1];
  }
  return null;
}

const PURE_UNDER: ReadonlySet<string> = new Set(['麾下', '手下', '属下', '部下']);
const SEG_SPLIT_RE = /[，,；;。：:（）()]/u;

/**
 * 这条关系该不该对调。返回规则名（该对调）或 null（不动）。只看上下级 / 主仆 / 师徒。
 * nameHint：打开可选的第 5 条（默认关）。
 */
export function rankDirection(input: DirectionInput, opts: { nameHint?: boolean } = {}): DirectionRule | null {
  if (!DIRECTED_KINDS.has(input.kind)) return null;
  const note = (input.note ?? '').replace(/\s+/gu, '').replace(/["'“”‘’「」『』]/gu, '');
  if (!note) return null;
  const segs = note.split(SEG_SPLIT_RE).filter(Boolean);
  if (!segs.length) return null;

  // B：每个半句各判一次；说法打架就不动
  const sides = new Set<string>();
  for (const seg of segs) {
    const side = lowerSide(markNames(seg, input.fromForms, input.toForms), input.kind);
    if (side) sides.add(side);
  }
  if (sides.size > 1) return null;
  if (sides.size === 1) return sides.has(F) ? 'B' : null;

  // C：整条说明只有一个纯隶属词
  if (PURE_UNDER.has(note)) return 'C';

  // A / E：第一个半句是并列式
  const pair = pairWords(segs[0]);
  if (!pair) return null;
  const [x, y] = pair;
  const c = compare(x, y, input.kind);
  if (c === 0) return null;
  // 名字和词序矛盾（甲的身份词在 to 的名字里，或乙的在 from 的名字里）：词序没跟着 from 走。
  // 第 5 条打开时按名字读（E）；默认只当否决用——A 不动，不新增对调。
  const inForms = (w: string, forms: readonly string[]) => forms.some((f) => f.includes(w));
  const xSaysTo = inForms(x, input.toForms) && !inForms(x, input.fromForms) && !inForms(y, input.toForms);
  const ySaysFrom = inForms(y, input.fromForms) && !inForms(y, input.toForms) && !inForms(x, input.fromForms);
  if (xSaysTo || ySaysFrom) return opts.nameHint && c === 1 ? 'E' : null;
  return c === -1 ? 'A' : null;
}
