/**
 * 「亲属」关系的说明 → 亲属词。
 *
 * 同一对人的亲属关系，模型每隔几块会换个说法再记一次（「生父」「父子」「父子，表面不认亲」
 * 「父子，暗中庇佑」）。按说明全文比，这些都算不同的说法：图鉴里越攒越多，章小结背景又把它们
 * 当成「说法不一」整对不写。这里把说明归成一个短词，合并去重、背景比较、人物卡显示都按它算。
 *
 * 只归有把握的：头一段是常见称谓、或常见关系词加修饰的才归；归不了的（「被保罗一家视为家人」
 * 「称其为儿子」）原样留着，各算各的，不硬猜。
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
  哥哥: '兄弟', 兄长: '兄弟', 弟弟: '兄弟', 兄: '兄弟', 长兄: '兄弟',
  姐姐: '姐妹', 妹妹: '姐妹', 长姐: '姐妹', 姊妹: '姐妹',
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
 * 归不了的给头一段原文（「被保罗一家视为家人」「称其为儿子」）。
 */
export function kinTerm(note: string | undefined): string {
  const text = (note ?? '').trim();
  if (!text) return '';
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
