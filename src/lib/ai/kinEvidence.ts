/**
 * 亲属 / 夫妻 / 恋人的原句核对（v4，F2）。
 *
 * 审计（docs/reports/2026-12-31-atlas-next-round-plan.md §1.1）：无职主要人物之间还错的 15 条亲属里，
 * 13 条是抽取那一步自己补出来的——那几章的小结里根本没写这层关系。所以抽取每记一条亲属 / 夫妻 / 恋人，
 * 都要抄一句小结原句当出处（evidence），这里核三件事，不全中就不收这条关系：
 *  ① 原句真的是这一块某一条小结要点里的片段（去掉空白、引号后能找到），不是编的、拼的；
 *  ② 原句里两个人的名字或别名都在；
 *  ③ 原句里有和这层关系对得上的字眼（说是父子就得有「父 / 母 / 子 / 女」这类字；
 *     「叔父」「师父」「父亲大人」这些称呼不算「父」）。
 * 人物身份里带亲属字眼、点了另一个人名字的（「艾伦之父」），同样要在这一块小结里找得到同时
 * 写着两个人、带同一层字眼的一句话，找不到就去掉这一段。
 *
 * ② 有两处放宽（见文件里「放宽」一节）：出处里有代词时，缺的那个人可以去同一条要点里找；没有名字的人物
 *（「少女摊主」这类描述式条目名）不要求名字在出处里。
 *
 * 出处只用来核对，不存进图鉴。纯代码，不发请求。
 */
import { kinClass, kinTerm, type KinClass } from './kinTerm';

export type EvidenceKind = '亲属' | '夫妻' | '恋人';
export const EVIDENCE_KINDS: ReadonlySet<string> = new Set(['亲属', '夫妻', '恋人']);

/** 出处最长多少字（去掉空白后）。太长等于把整条要点抄过来，两个名字凑巧同框就过关了。 */
const EVIDENCE_MAX = 120;
const EVIDENCE_MIN = 4;

export type EvidenceVerdict =
  | 'ok'
  | 'no-evidence' // 没给出处
  | 'too-long'
  | 'not-in-summary' // 出处不是小结原文
  | 'name-missing' // 出处里没有同时写着两个人
  | 'no-cue'; // 出处里没有对得上的亲属 / 婚恋字眼

const QUOTES_RE = /["'“”‘’「」『』]/gu;
const HALF_TO_FULL: Readonly<Record<string, string>> = { ',': '，', ':': '：', ';': '；', '(': '（', ')': '）', '!': '！', '?': '？' };

/** 比对用的归一：去空白、去引号、半角标点换全角。 */
export function normalizeForEvidence(text: string): string {
  return text
    .replace(/\s+/gu, '')
    .replace(QUOTES_RE, '')
    .replace(/[,:;()!?]/gu, (ch) => HALF_TO_FULL[ch] ?? ch);
}

/** 小结 → 一条条要点（按行），归一过。 */
export function summaryLines(summaries: readonly string[]): string[] {
  const out: string[] = [];
  for (const s of summaries) {
    for (const line of s.split(/\r?\n/u)) {
      const n = normalizeForEvidence(line.replace(/^\s*[-*•·]\s*/u, ''));
      if (n) out.push(n);
    }
  }
  return out;
}

/** 要点 → 更小的句子：按句号、分号切，再按括号外的顿号切（「出场人物：甲（乙长子）、丙（甲称叔父）」要拆开）。 */
function clausesOf(line: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let cur = '';
  for (const ch of line) {
    if (ch === '（') depth += 1;
    else if (ch === '）') depth = Math.max(0, depth - 1);
    const hardStop = ch === '。' || ch === '；' || ch === '！' || ch === '？';
    if (hardStop || (ch === '、' && depth === 0)) {
      if (hardStop) depth = 0;
      if (cur) out.push(cur);
      cur = '';
      continue;
    }
    cur += ch;
  }
  if (cur) out.push(cur);
  return out;
}

// ── 字眼 ────────────────────────────────────────────────────────────────────────────────

/** 是称呼、头衔或别的词，不是亲属关系：验字眼之前先抹掉。 */
const NOT_KIN_RE =
  /师父|师傅|师母|师娘|神父|教父|父老|[父母]亲大人|[兄姐]长大人|师兄|师弟|师姐|师妹|师叔|师伯|师侄|师祖|姑娘|兄弟们|弟兄们?|弟子|徒弟|子弟|小姐|大姐头|公子|王子|太子|世子|皇子|女子|男子|女士|女仆|女王|女神|少女|妇女|美女|老伯|伯爵|叔叔阿姨|大爷|老爷|少爷|娘娘|新娘/gu;
/** 这些带「父 / 母」字的是别的亲属（叔父不是父），验「亲子」时不算。 */
const NOT_PARENT_RE = /[叔伯舅姑姨祖岳][父母]|外祖[父母]|[父母]辈/gu;
/** 堂 / 表兄弟不是亲兄弟，验「平辈」时不算。 */
const NOT_SIBLING_RE = /(?:远[房方])?[堂表][兄弟姐妹哥姊]+/gu;

const CUE: Readonly<Record<Exclude<KinClass, ''>, RegExp>> = {
  亲子: /[父母爹娘爸妈]|儿子|女儿|[之长次三幼独养义继嫡庶亲]子|[之长次三幼独养义继嫡庶亲]女|子女|儿女|私生|所生|生下|孩子|子嗣|骨肉/u,
  祖孙: /祖父|祖母|爷爷|奶奶|外公|外婆|祖孙|爷孙|[之长嫡外]孙|孙[子女儿]/u,
  // 不能只看「伯」「姑」：「伯雷亚斯」「伯爵」「姑娘」都带这个字
  叔侄: /叔|伯[父母伯侄]|舅|姑[姑母父侄妈]|姨|侄|甥/u,
  平辈: /[兄弟姐妹哥姊]/u,
  堂表: /[堂表]|远房|远亲|亲戚/u,
  姻亲: /[媳婿岳嫂]|公公|婆婆|妯娌|连襟|丈人|姐夫|妹夫/u,
  亲戚: /亲戚|亲属|远亲|远房|[堂表]|同族|族人|同宗|家族|血缘|血亲|亲人/u,
};
const KIN_CLASSES = Object.keys(CUE) as Exclude<KinClass, ''>[];
const MARRIAGE_CUE = /夫妻|夫妇|妻|丈夫|夫君|夫人|婚|提亲|[嫁娶]|老公|老婆|配偶|新娘|新郎|[纳为]妾|侧室|正室|王妃|皇后|道侣|伴侣|双修/u;
const LOVE_CUE =
  /恋|爱慕|爱恋|相爱|爱上|爱意|爱人|深爱|情人|情侣|情愫|私情|钟情|喜欢|倾心|心仪|倾慕|交往|告白|表白|婚约|未婚|定亲|订婚|订亲|女伴|男伴|男友|女友|伴侣|道侣|相好|心上人|意中人|亲吻|[拥接]吻|同床|定情|私奔|亲昵|卿卿我我|双修|夫妻|夫妇|妻|丈夫|婚/u;

/** 一段文字里写了哪几层亲属 / 婚恋字眼（先抹掉称呼）。 */
function cueClasses(text: string): Set<string> {
  const base = text.replace(NOT_KIN_RE, '');
  const out = new Set<string>();
  for (const c of KIN_CLASSES) {
    const t = c === '亲子' ? base.replace(NOT_PARENT_RE, '') : c === '平辈' ? base.replace(NOT_SIBLING_RE, '') : base;
    if (CUE[c].test(t)) out.add(c);
  }
  if (MARRIAGE_CUE.test(text)) out.add('夫妻'); // 「新娘」在称呼表里（为了不让「娘」算成母亲），这里看原文
  if (LOVE_CUE.test(base)) out.add('恋人');
  return out;
}

/** 这条关系要在出处里见到哪几层字眼里的一层。 */
function wantedClasses(kind: EvidenceKind, note: string | undefined): string[] {
  if (kind === '夫妻') return ['夫妻'];
  if (kind === '恋人') return ['恋人'];
  const cls = kinClass(kinTerm(note));
  if (cls === '亲戚' || cls === '') return [...KIN_CLASSES]; // 泛泛的「亲戚」、认不出的说明：有任何一层亲属字眼就行
  if (cls === '堂表') return ['堂表'];
  return [cls];
}

// ── 人名 ────────────────────────────────────────────────────────────────────────────────

/** 一个人在小结里可能的写法：名字、别名，加上带间隔号的全名的头一段（「菲利普·伯雷亚斯·格雷拉特」→「菲利普」）。 */
export function nameForms(name: string, aliases: readonly string[]): string[] {
  const out = new Set<string>();
  for (const raw of [name, ...aliases]) {
    const n = normalizeForEvidence(raw);
    if ([...n].length < 2) continue;
    out.add(n);
    const first = n.split(/[·・•]/u)[0];
    if (first !== n && [...first].length >= 2) out.add(first);
  }
  return [...out].sort((a, b) => b.length - a.length);
}

function without(text: string, form: string): string {
  return text.split(form).join('\u0000');
}

/** 名字以亲属称谓收尾（三叔、大哥、韩父、巨汉兄长）。 */
const TITLE_TAIL_RE = /(?:兄长|[父母爹娘爸妈叔伯舅姑姨哥姐弟妹兄嫂爷奶公婆])$/u;

/**
 * 名字本身就是亲属称谓的写法（凡人：「三叔」「大哥」「韩父」）。抹名字的时候这种写法要留着——
 *「韩立的三叔因触犯帮规…」里的字眼就在名字上，抹掉就什么都不剩了。
 * 「艾伦哥」「保罗叔父」这种「名字 + 称呼」的别名不算（去掉称呼剩下的还是这个人的名字）；「圭师兄」也不算。
 */
function titleForms(forms: readonly string[]): string[] {
  return forms.filter((f) => {
    if (f.replace(NOT_KIN_RE, '') !== f || !TITLE_TAIL_RE.test(f)) return false;
    return !forms.includes(f.replace(TITLE_TAIL_RE, ''));
  });
}

/**
 * 从头扫一遍，把两个人的写法抹掉（验字眼用），顺带记下各自见没见到。一个人的写法可能是另一个人写法的一部分
 *（「索玛尔太太」和「索玛尔」、「菲利普·伯雷亚斯·格雷拉特」和别人的「伯雷亚斯·格雷拉特」），所以每个位置只认
 * 最长的那个写法、认了就整个跳过去：全名里夹着的短写法不另算一个人。
 */
function stripNames(text: string, a: readonly string[], b: readonly string[]): { rest: string; seen: [boolean, boolean] } {
  const keep = new Set([...titleForms(a), ...titleForms(b)]);
  const forms = [...a.map((f) => ({ f, who: 0 })), ...b.map((f) => ({ f, who: 1 }))].sort((x, y) => y.f.length - x.f.length);
  const seen: [boolean, boolean] = [false, false];
  let rest = '';
  for (let i = 0; i < text.length; ) {
    const hit = forms.find(({ f }) => text.startsWith(f, i));
    if (!hit) {
      rest += text[i];
      i += 1;
      continue;
    }
    // 两个人共用的写法（同一个别名挂在两个人身上）不能证明是谁，两边都不记
    if (!forms.some((o) => o.f === hit.f && o.who !== hit.who)) seen[hit.who] = true;
    rest += keep.has(hit.f) ? hit.f : '\u0000';
    i += hit.f.length;
  }
  return { rest, seen };
}

/** 这段文字里是不是两个人都写着：是就返回抹掉两个人之后剩下的文字，不是返回 null。 */
function stripBoth(text: string, a: readonly string[], b: readonly string[]): string | null {
  const { rest, seen } = stripNames(text, a, b);
  return seen[0] && seen[1] ? rest : null;
}

// ── 放宽（复审 docs/reports/2026-12-30-atlas-extract-pilot-review.md §2.1 的「B + 婚约 + 无名只核字眼」）──────
//
// 「两个人的名字都在出处里」卡掉了不少真关系：小结用代词（「其父柳阳宗」「她是艾伦此身的亲生母亲」「二人…为夫妇」），
// 或者人物根本没有名字（「少女摊主」「化一宗男子」，小结里每次写法都不一样）。只对这两种情况放一道口子：
//  · 出处里有代词，才允许缺的那个人去「包含这句出处的那一条要点」里找名字；
//  · 没有名字的人物（条目名和别名全是描述式的）不要求名字在出处里；有名字的那一个照旧要在。
// 走这道口子的另加两条：出处带否定词（「不是」「并非」）的不放宽；「婚约 / 订婚 / 定亲」不算夫妻。
// 出处是小结原文、字眼对得上这两件事不放宽；两个名字本来就都在出处里的，完全照旧。

/** 「其他」「尤其」这类词里的「其」「他」不是代词，找代词前先抹掉。 */
const NOT_PRONOUN_RE = /其[他她它余中实次间后]|尤其|极其|与其|何其|莫名其妙|自我|我[国方军]/gu;
const PRONOUN_RE = /[他她其我]|二人|两人|俩|自己/u;
const NEGATION_RE = /不是|并非|并不|而非|绝非|不算|不再是/u;
const ENGAGED_RE = /婚约|订婚|定婚|定亲|订亲|未婚[夫妻]/u;
/** 描述式的条目名：没有名字，只有「衣着 / 门派 / 长相 + 泛称」。 */
const DESCRIPTIVE_RE = /少女|少年|男子|女子|老者|老头|老人|老妪|弟子|青年|中年|大汉|巨汉|壮汉|摊主|[丑少美老]妇|妇人|童子|男孩|女孩|修士|身影/u;

function isUnnamed(forms: readonly string[]): boolean {
  return forms.length > 0 && forms.every((f) => DESCRIPTIVE_RE.test(f));
}

/** 出处里没有同时写着两个人时，放宽之后算不算「两个人都对得上」。 */
function relaxedNames(ev: string, rest: string, seen: readonly [boolean, boolean], input: EvidenceInput): boolean {
  if (NEGATION_RE.test(ev)) return false;
  const forms = [input.fromForms, input.toForms];
  const need = [0, 1].filter((i) => !seen[i] && !isUnnamed(forms[i])); // 还得找到名字的人
  if (!need.length) return true;
  if (!PRONOUN_RE.test(rest.replace(NOT_PRONOUN_RE, ''))) return false;
  return input.lines.some((line) => {
    if (!line.includes(ev)) return false;
    const inLine = stripNames(line, input.fromForms, input.toForms).seen;
    return need.every((i) => inLine[i]);
  });
}

// ── 核对 ────────────────────────────────────────────────────────────────────────────────

export interface EvidenceInput {
  kind: EvidenceKind;
  note?: string;
  evidence: unknown;
  fromForms: readonly string[];
  toForms: readonly string[];
  /** summaryLines() 的结果：这一块小结的全部要点。 */
  lines: readonly string[];
}

export function checkEvidence(input: EvidenceInput): EvidenceVerdict {
  if (typeof input.evidence !== 'string') return 'no-evidence';
  // 句尾的标点不算改字：模型抄半句时常把原文的「；」收成「。」
  const ev = normalizeForEvidence(input.evidence.replace(/^\s*[-*•]\s*/u, '')).replace(/[。；，、！？…]+$/u, '');
  if ([...ev].length < EVIDENCE_MIN) return 'no-evidence';
  if ([...ev].length > EVIDENCE_MAX) return 'too-long';
  if (!input.lines.some((line) => line.includes(ev))) return 'not-in-summary';
  const { rest, seen } = stripNames(ev, input.fromForms, input.toForms);
  if (!(seen[0] && seen[1])) {
    // 出处里没有同时写着两个人：只有放宽的两种情况能过（见上面「放宽」一节）
    if (!relaxedNames(ev, rest, seen, input)) return 'name-missing';
    if (input.kind === '夫妻' && (ENGAGED_RE.test(ev) || ENGAGED_RE.test(input.note ?? ''))) return 'no-cue';
  }
  const have = cueClasses(rest);
  return wantedClasses(input.kind, input.note).some((c) => have.has(c)) ? 'ok' : 'no-cue';
}

/** 身份里一段一段地看：按逗号、分号、顿号、斜杠切。 */
const IDENTITY_SPLIT_RE = /([，,；;、/])/u;

/**
 * 人物身份的核对。身份里某一段点了另一个已知人物的名字、又带亲属 / 婚姻字眼（「艾伦之父」「保罗的妻子」），
 * 就要在这一块小结里找到一句同时写着这两个人、带同一层字眼的话；找不到就去掉这一段。
 * 没点别人名字的（「伯雷亚斯家长子」「孤儿」）没法核、也不涉及谁和谁，原样留着。
 * 返回留下的文字；整条都去掉了返回空串。
 */
export function checkIdentity(
  text: string,
  selfForms: readonly string[],
  others: readonly (readonly string[])[],
  lines: readonly string[],
): string {
  const parts = text.split(IDENTITY_SPLIT_RE); // 偶数位是内容，奇数位是分隔符
  const kept: string[] = [];
  let clauses: string[] | null = null;
  for (let i = 0; i < parts.length; i += 2) {
    const seg = parts[i];
    const n = normalizeForEvidence(seg);
    let ok = true;
    if (n) {
      const mentioned = others.filter((forms) => forms.some((f) => n.includes(f)));
      if (mentioned.length) {
        let bare = n;
        for (const f of mentioned.flat().sort((x, y) => y.length - x.length)) bare = without(bare, f);
        const want = cueClasses(bare);
        want.delete('恋人'); // 身份里的「喜欢」「交往」不是亲属说法，不在这里管
        if (want.size) {
          clauses ??= lines.flatMap(clausesOf);
          ok = mentioned.every((forms) =>
            clauses!.some((cl) => {
              const rest = stripBoth(cl, selfForms, forms);
              if (rest === null) return false;
              const have = cueClasses(rest);
              return [...want].some((c) => have.has(c));
            }),
          );
        }
      }
    }
    if (ok && seg.trim()) kept.push(seg.trim());
  }
  return kept.join('，');
}
