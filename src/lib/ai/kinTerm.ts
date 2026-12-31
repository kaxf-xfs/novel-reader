/**
 * 「亲属」关系的说明 → 亲属词。
 *
 * 同一对人的亲属关系，模型每隔几块会换个说法再记一次（「生父」「父子」「父子，表面不认亲」
 * 「父子，暗中庇佑」）。按说明全文比，这些都算不同的说法：图鉴里越攒越多，章小结背景又把它们
 * 当成「说法不一」整对不写。这里把说明归成一个短词，合并去重、背景比较、人物卡显示都按它算。
 *
 * 只归有把握的：头一段是常见称谓、或常见关系词加修饰的才归；归不了的（「被保罗一家视为家人」
 * 「称其为儿子」）原样留着，各算各的，不硬猜。说明里在否定、存疑亲属词本身的（「父子，实为叔侄」
 * 「母子（假的）」）也不归：整句原样留着，自成一个说法，不和真的「父子」并成一条。
 */

/** 说明里头一段之后的都是补充（「父子，关系疏远」「母子（尚未相认）」）。 */
const HEAD_END_RE = /[，,（(；;。：:]/u;

/** 说的是同一层关系、只是强调「亲的」：去掉。 */
const BLOOD_PREFIX_RE = /^(?:亲生|同胞|嫡亲|亲|生)(?=[父母兄弟姐妹姊子女祖孙叔伯舅姑姨哥爷奶爸妈爹娘])/u;
/** 「远房堂兄弟」和「堂兄弟」是一回事；「远方」是「远房」的错字。 */
const DISTANT_PREFIX_RE = /^远[房方](?=[堂表])/u;
/** 这些前缀是另一层关系（养父子不是父子），留着。 */
const FOSTER_PREFIX_RE = /^(养|义|继|干|名义)(?:上的?)?(?=[父母兄弟姐妹姊子女祖孙叔伯舅姑姨哥爷奶爸妈爹娘堂表])/u;

/** 只说了一头的称谓 → 两头的关系词。晚辈性别不知道的按「子」算（生父 → 父子）。 */
const ONE_SIDED: Readonly<Record<string, string>> = {
  父: '父子', 父亲: '父子', 爸爸: '父子', 爹: '父子', 爹爹: '父子',
  母: '母子', 母亲: '母子', 妈妈: '母子', 娘: '母子', 娘亲: '母子',
  祖父: '祖孙', 祖母: '祖孙', 爷爷: '祖孙', 奶奶: '祖孙', 外公: '祖孙', 外婆: '祖孙', 外祖父: '祖孙', 外祖母: '祖孙',
  爷孙: '祖孙', 祖父孙: '祖孙',
  哥哥: '兄弟', 兄长: '兄弟', 弟弟: '兄弟', 兄: '兄弟', 长兄: '兄弟', 大哥: '兄弟',
  姐姐: '姐妹', 妹妹: '姐妹', 长姐: '姐妹', 姊妹: '姐妹',
  堂兄: '堂兄弟', 堂哥: '堂兄弟', 堂弟: '堂兄弟', 堂姐: '堂姐妹', 堂妹: '堂姐妹',
  表兄: '表兄弟', 表哥: '表兄弟', 表弟: '表兄弟', 表姐: '表姐妹', 表妹: '表姐妹',
  祖辈: '祖孙', 叔伯: '叔侄',
  叔叔: '叔侄', 叔父: '叔侄', 伯父: '叔侄', 伯伯: '叔侄', 伯侄: '叔侄',
  舅舅: '舅甥', 舅父: '舅甥',
  姑姑: '姑侄', 姑母: '姑侄',
  姨母: '姨甥', 阿姨: '姨甥',
};

/** 「祖父与孙子」「养母与养子」这种两头都写的：两头各认一个字，拼成关系词。 */
const ELDER: Readonly<Record<string, string>> = {
  父: '父', 父亲: '父', 母: '母', 母亲: '母',
  祖父: '祖', 祖母: '祖', 爷爷: '祖', 奶奶: '祖', 外公: '祖', 外婆: '祖',
  叔叔: '叔', 叔父: '叔', 伯父: '叔', 舅舅: '舅', 舅父: '舅', 姑姑: '姑', 姑母: '姑',
};
const YOUNGER: Readonly<Record<string, string>> = {
  子: '子', 儿子: '子', 女: '女', 女儿: '女', 子女: '子',
  孙: '孙', 孙子: '孙', 孙女: '孙', 孙儿: '孙',
  侄: '侄', 侄子: '侄', 侄女: '侄', 侄儿: '侄', 外甥: '甥', 外甥女: '甥',
};
const PAIR_OK: ReadonlySet<string> = new Set(['父子', '父女', '母子', '母女', '祖孙', '叔侄', '舅甥', '姑侄']);

/** 泛泛的「是亲戚」。 */
const VAGUE: Readonly<Record<string, string>> = {
  亲戚: '亲戚', 亲属: '亲戚', 远亲: '亲戚', 远房亲戚: '亲戚', 远方亲戚: '亲戚', 远房亲属: '亲戚', 家人: '亲戚',
  堂亲: '堂亲', 远房堂亲: '堂亲', 远方堂亲: '堂亲', 表亲: '表亲', 远房表亲: '表亲', 远方表亲: '表亲',
  同族: '同族', 族人: '同族', 同宗: '同族',
};

/**
 * 否定、存疑亲属词本身的字眼。只收说「这层关系不是真的 / 说不准」的词，
 * 「误会」「不认亲」「隐瞒」这类说两人处得怎样的不算。
 */
const NEGATION_RE =
  /实为|实则|实际上?[是为]|其实|并非|并不是|不是|而非|误认|误以为|误传|假的|假扮|假冒|假称|冒充|冒认|谎称|伪装|疑似|疑为|自称|传言|谣传|据传/u;

/** 这条亲属说明是不是在否定、存疑亲属词本身（「父子，实为叔侄」「母子（假的）」「自称兄妹」）。 */
export function kinNegated(note: string | undefined): boolean {
  return NEGATION_RE.test((note ?? '').replace(/\s+/gu, ''));
}

function splitFoster(text: string): { prefix: string; core: string } {
  const m = FOSTER_PREFIX_RE.exec(text);
  if (!m || m[0].length === text.length) return { prefix: '', core: text };
  return { prefix: m[1], core: text.slice(m[0].length) };
}

function stripBlood(text: string): string {
  return text.replace(BLOOD_PREFIX_RE, '').replace(DISTANT_PREFIX_RE, '');
}

/** 两头都写的（「甲与乙」）：认得出就给关系词（带「养」这类前缀），认不出给 null。 */
function fromPair(head: string): string | null {
  const parts = head.split(/[与和跟及]/u);
  if (parts.length !== 2) return null;
  const left = splitFoster(parts[0].trim());
  const right = splitFoster(parts[1].trim());
  const elder = ELDER[stripBlood(left.core)];
  const younger = YOUNGER[stripBlood(right.core)];
  if (!elder || !younger) return null;
  const word = `${elder}${younger}`;
  if (!PAIR_OK.has(word)) return null;
  return `${left.prefix || right.prefix}${word}`;
}

/**
 * 亲属说明 → 亲属词。空说明给空串。
 * 「生父」「父子，表面不认亲」「父子关系」→「父子」；「养父」「养父子」「养母与养子」→「养父子」/「养母子」；
 * 「远方堂兄妹」→「堂兄妹」；「同胞兄弟」「哥哥」→「兄弟」；「远房亲戚」→「亲戚」。
 * 归不了的给头一段原文（「被保罗一家视为家人」「称其为儿子」）；带否定字眼的（「父子，实为叔侄」）给整句原文。
 */
export function kinTerm(note: string | undefined): string {
  const text = (note ?? '').trim();
  if (!text) return '';
  if (kinNegated(text)) return text;
  const cut = text.search(HEAD_END_RE);
  let head = (cut > 0 ? text.slice(0, cut) : text).replace(/\s+/gu, '');
  if (!head) return text;
  if (head.length > 2 && head.endsWith('关系')) head = head.slice(0, -2);

  const vague = VAGUE[head];
  if (vague) return vague;

  if (/[与和跟及]/u.test(head)) return fromPair(head) ?? head;

  const { prefix, core } = splitFoster(head);
  const plain = stripBlood(core);
  return `${prefix}${ONE_SIDED[plain] ?? plain}`;
}

/**
 * 两条「亲属」关系比是不是同一个说法用的键。v3 的 kind 就是「亲属」、说明在 note 里；
 * 别的关系词（含旧图鉴的自由文本 kind）不归一，给 null。
 */
export function kinTermOf(r: { kind: string; note?: string }): string | null {
  return r.kind.trim() === '亲属' ? kinTerm(r.note) : null;
}

// ── 单边称谓（v4）────────────────────────────────────────────────────────────────────────
// 抽取提示词让模型把亲属的说明写成「from 是 to 的 X」里的 X（父亲 / 儿子 / 妹妹）。谁长谁幼由这里判：
// X 是晚辈一头的称谓，就把两头对调、说明换成长辈一头的称谓，存下来的一律是「长 → 幼」。
// 模型不用再守「长辈写在前面」的约定（主角是视角人物，模型总把他写在前面）。

/** 长辈 / 年长一头的称谓：方向已经对了，不用动。 */
const ELDER_TITLES: ReadonlySet<string> = new Set(
  (
    '父 父亲 爸爸 爹 爹爹 母 母亲 妈妈 娘 娘亲 父母 祖父 祖母 爷爷 奶奶 外公 外婆 外祖父 外祖母 祖辈 ' +
    '叔叔 叔父 伯父 伯伯 舅舅 舅父 姑姑 姑母 姨母 阿姨 叔伯 哥哥 兄长 兄 长兄 大哥 姐姐 长姐 姐 兄姐 ' +
    '堂兄 堂哥 堂姐 表兄 表哥 表姐 岳父 岳母 公公 婆婆'
  ).split(' '),
);

interface ElderGuess {
  /** [出处原句里要有的字, 长辈称谓]：恰好只中一个才算数。 */
  byHint: readonly (readonly [RegExp, string])[];
  /** 出处里看不出是哪位长辈时的说法（不猜性别）。 */
  fallback: string;
}
const PARENT: ElderGuess = { byHint: [[/[父爹爸]/u, '父亲'], [/[母娘妈]/u, '母亲']], fallback: '父母' };
const GRAND: ElderGuess = { byHint: [[/祖父|爷爷|外公/u, '祖父'], [/祖母|奶奶|外婆/u, '祖母']], fallback: '祖辈' };
const UNCLE: ElderGuess = { byHint: [[/叔/u, '叔父'], [/伯/u, '伯父'], [/姑/u, '姑姑']], fallback: '叔伯' };
const UNCLE_M: ElderGuess = { byHint: [[/舅/u, '舅舅'], [/姨/u, '姨母']], fallback: '舅舅' };
const SIBLING: ElderGuess = { byHint: [[/[哥兄]/u, '哥哥'], [/[姐姊]/u, '姐姐']], fallback: '兄姐' };
const COUSIN_T: ElderGuess = { byHint: [[/堂[哥兄]/u, '堂兄'], [/堂[姐姊]/u, '堂姐']], fallback: '堂兄' };
const COUSIN_B: ElderGuess = { byHint: [[/表[哥兄]/u, '表兄'], [/表[姐姊]/u, '表姐']], fallback: '表兄' };
const IN_LAW_S: ElderGuess = { byHint: [[/岳父/u, '岳父'], [/岳母/u, '岳母']], fallback: '岳父' };
const IN_LAW_D: ElderGuess = { byHint: [[/公公/u, '公公'], [/婆婆/u, '婆婆']], fallback: '婆婆' };

/** 晚辈 / 年幼一头的称谓 → 对面那位长辈怎么叫。 */
const YOUNGER_TITLES: Readonly<Record<string, ElderGuess>> = {
  子: PARENT, 儿子: PARENT, 长子: PARENT, 次子: PARENT, 三子: PARENT, 幼子: PARENT, 独子: PARENT, 私生子: PARENT,
  女: PARENT, 女儿: PARENT, 长女: PARENT, 次女: PARENT, 三女: PARENT, 幼女: PARENT, 独女: PARENT, 私生女: PARENT,
  孩子: PARENT, 子女: PARENT,
  孙: GRAND, 孙子: GRAND, 孙女: GRAND, 孙儿: GRAND, 外孙: GRAND, 外孙女: GRAND,
  侄: UNCLE, 侄子: UNCLE, 侄女: UNCLE, 侄儿: UNCLE, 外甥: UNCLE_M, 外甥女: UNCLE_M,
  弟: SIBLING, 弟弟: SIBLING, 妹: SIBLING, 妹妹: SIBLING, 小妹: SIBLING, 小弟: SIBLING,
  堂弟: COUSIN_T, 堂妹: COUSIN_T, 表弟: COUSIN_B, 表妹: COUSIN_B,
  女婿: IN_LAW_S, 儿媳: IN_LAW_D, 媳妇: IN_LAW_D,
};

/** 出处里这些是称呼或别的词，不能拿来认长辈是谁。 */
const HONORIFIC_RE = /师父|师傅|师母|神父|教父|父老|父辈|[父母]亲大人|师兄|师姐|师弟|师妹/gu;

const ROLE_RE = /^(名义上的?|名义|养|义|继|干)?(远[房方])?(亲生|同胞|嫡亲|亲|生)?(.+)$/u;

export interface KinRole {
  /** from 是长辈 / 年长的一头，还是晚辈 / 年幼的一头。 */
  side: 'elder' | 'younger';
  /** 按「长 → 幼」存时用的说明：长辈一头的称谓（带原来的修饰和后半句）。 */
  note: string;
}

/**
 * 认「from 是 to 的 X」里的 X。认得出是单边称谓才有结果；两头并称的词（父子、兄妹）、认不出的说明给 null
 *（方向照模型写的，不动）。evidence 是这条关系的出处原句：X 是晚辈称谓时拿它看对面是父还是母、兄还是姐。
 */
export function kinRole(note: string | undefined, evidence?: string): KinRole | null {
  const text = (note ?? '').trim();
  if (!text) return null;
  const cut = text.search(HEAD_END_RE);
  const headRaw = cut > 0 ? text.slice(0, cut) : text;
  const tail = cut > 0 ? text.slice(cut) : '';
  const head = headRaw.replace(/\s+/gu, '');
  if (!head || /[与和跟及]/u.test(head)) return null;

  // 修饰（名义上的 / 养 / 远房 / 亲生）+ 称谓。这里自己拆，不用上面给 kinTerm 用的那几个正则：
  // 它们只认后面跟着「父母兄弟…」的前缀，「名义上的儿子」「亲侄」拆不开。
  const m = ROLE_RE.exec(head);
  if (!m) return null;
  const [, fosterWord = '', distant = '', blood = '', core] = m;

  if (ELDER_TITLES.has(core)) return { side: 'elder', note: text };
  const guess = YOUNGER_TITLES[core];
  if (!guess) return null;
  const hintText = (evidence ?? '').replace(HONORIFIC_RE, '');
  const hits = guess.byHint.filter(([re]) => re.test(hintText));
  const elder = hits.length === 1 ? hits[0][1] : guess.fallback;
  // 「亲生」「生」只在认出了具体是父还是母时才带回去（「生父母」不像话）
  const keepBlood = blood && elder !== guess.fallback ? blood : '';
  return { side: 'younger', note: `${fosterWord}${distant}${keepBlood}${elder}${tail}` };
}

/**
 * 亲属词（kinTerm 的结果）→ 是哪一层关系。原句核对挑「该有哪些字眼」按它算；章小结背景比「说法打不打架」
 * 也按它（父子 / 养父子 / 名义父子是同一层，父子和兄弟、祖孙才是两回事）。认不出给空串。
 */
export type KinClass = '亲子' | '祖孙' | '叔侄' | '平辈' | '堂表' | '姻亲' | '亲戚' | '';

/** 带排行的称谓（「二哥」「三叔」「小妹」）→ 不带排行的说法。 */
const ORDINAL_RE = /^[大二三四五六七八九十小幺]([哥姐弟妹叔伯舅姑姨])$/u;
const ORDINAL_PLAIN: Readonly<Record<string, string>> = {
  哥: '哥哥', 姐: '姐姐', 弟: '弟弟', 妹: '妹妹', 叔: '叔叔', 伯: '伯父', 舅: '舅舅', 姑: '姑姑', 姨: '姨母',
};

/**
 * 一条亲属说明是哪一层关系（章小结背景比「说法打不打架」用）。比 kinClass(kinTerm(note)) 多认带排行的称谓
 *（「二哥」「三叔」）——合并去重的键还是 kinTerm，这里只管分层。认不出给空串。
 */
export function kinClassOfNote(note: string | undefined): KinClass {
  const term = kinTerm(note);
  const cls = kinClass(term);
  if (cls) return cls;
  const m = ORDINAL_RE.exec(term);
  return m ? kinClass(kinTerm(ORDINAL_PLAIN[m[1]])) : '';
}

export function kinClass(term: string): KinClass {
  const core = stripBlood(splitFoster(term.trim()).core);
  if (!core) return '';
  if (/^(?:亲戚|堂亲|表亲|同族)$/u.test(core)) return '亲戚';
  if (/^[堂表]/u.test(core)) return '堂表';
  if (/[媳婿岳嫂]|公公|婆婆|妯娌|连襟/u.test(core)) return '姻亲';
  if (/^(?:祖孙|爷孙|外祖孙|祖辈)$/u.test(core)) return '祖孙';
  if (/^(?:叔侄|伯侄|姑侄|舅甥|姨甥|叔伯)$/u.test(core)) return '叔侄';
  if (/^(?:父子|父女|母子|母女|父母)$/u.test(core)) return '亲子';
  if (/^(?:兄弟|姐妹|姊妹|兄妹|姐弟|兄弟姐妹|兄姐)$/u.test(core)) return '平辈';
  return '';
}
