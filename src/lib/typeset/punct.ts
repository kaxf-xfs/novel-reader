/**
 * 精排 · 标点规范：只改显示，不改文件。
 *
 * 盗版 txt 的标点常是全半角混着来的（真实样本里都有）：
 *   啊.....啊.....   →  啊……啊……
 *   柜门大开.        →  柜门大开。
 *   更足,把自己      →  更足，把自己
 *   笑道:"好好好"    →  笑道：“好好好”
 *   妻子──我啦       →  妻子——我啦
 *
 * 原则是「拿不准就不动」：数字、英文、网址里的符号一律保留；句中的半角点、
 * 夹在两个汉字之间的半角问号（往往是转码丢掉的间隔号）也不猜。
 *
 * 纯函数；规则循环到不再变化为止，所以是幂等的。不用 lookbehind（老版本 Hermes 不支持）。
 */

/** 汉字。 */
const HAN = '\\u3400-\\u9fff';
/** 可以出现在半角标点前面的中文语境：汉字或中文标点。 */
const CJK_BEFORE = `${HAN}，。！？；：、…—”’」』）》`;
const CLOSERS = '”’」』）》"';

const DOT_RUN_RE = new RegExp(`([${CJK_BEFORE}“‘「『（《])(?:\\.{2,}|．{2,})`, 'g');
const FULL_STOP_RUN_RE = /。{3,}/g;
const END_PERIOD_RE = new RegExp(`([${HAN}])\\.(?=$|[${CLOSERS}])`, 'g');
const COMMA_RE = new RegExp(`([${CJK_BEFORE}]),`, 'g');
const BANG_RE = new RegExp(`([${CJK_BEFORE}?])!`, 'g');
const QUESTION_RE = new RegExp(`([${CJK_BEFORE}])\\?(?=$|[\\s${CLOSERS}！？!?])`, 'g');
const COLON_RE = new RegExp(`([${HAN}]):(?=$|[${HAN}“‘「『"])`, 'g');
const SEMICOLON_RE = new RegExp(`([${HAN}]);(?=$|[${HAN}“「『])`, 'g');
const BOX_DASH_RE = /[─―━]+/g;
const LONG_DASH_RE = /—{3,}/g;
const HYPHEN_RUN_RE = new RegExp(`(^|[${CJK_BEFORE}“「『\\s])-{2,}(?=$|[${CJK_BEFORE}“「『\\s])`, 'g');

/** 直引号前面是这些（或在段首）→ 它是开引号。 */
const OPEN_BEFORE_RE = /[\s：:，,（(「『“]/;
/** 直引号后面是这些（或在段尾）→ 它是闭引号。 */
const CLOSE_AFTER_RE = /[\s，。！？；：、,.!?;:）)」』”]/;

function curlStraightQuotes(text: string): string {
  if (!text.includes('"')) return text;
  let out = '';
  let open = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c !== '"') {
      out += c;
      continue;
    }
    const prev = i > 0 ? text[i - 1] : '';
    const next = i < text.length - 1 ? text[i + 1] : '';
    let asOpen: boolean;
    if (open) {
      asOpen = false;
    } else if (prev === '' || OPEN_BEFORE_RE.test(prev)) {
      // 段首 / 冒号逗号之后：开引号（哪怕后面跟着空格，如 `" 师兄`）
      asOpen = true;
    } else if (next === '' || CLOSE_AFTER_RE.test(next)) {
      // 没有配对的开引号，却贴在句末：上一段开的引号在这里闭合
      asOpen = false;
    } else {
      asOpen = true;
    }
    out += asOpen ? '“' : '”';
    open = asOpen;
  }
  // 直引号转过来的，顺手去掉引号内侧多余的空格
  return out.replace(/“[ \t　]+/g, '“').replace(/[ \t　]+”/g, '”');
}

/** 把所有规则过一遍。前一条规则的结果可能给后一条创造条件，所以外面要循环到不再变化。 */
function passOnce(input: string): string {
  // 先把直引号配成弯引号：后面的规则要靠引号判断「这里是不是句末」。
  let s = curlStraightQuotes(input);
  s = s.replace(DOT_RUN_RE, '$1……');
  s = s.replace(FULL_STOP_RUN_RE, '……');
  s = s.replace(BOX_DASH_RE, '——');
  s = s.replace(LONG_DASH_RE, '——');
  s = s.replace(HYPHEN_RUN_RE, '$1——');
  s = s.replace(COMMA_RE, '$1，');
  // 一串 !!! / ?! 每次只能认出最前面那一个（后面的要等前一个变成全角才有上下文），转到稳定为止。
  for (let prev = ''; prev !== s; ) {
    prev = s;
    s = s.replace(QUESTION_RE, '$1？').replace(BANG_RE, '$1！');
  }
  s = s.replace(/？!/g, '？！').replace(/\?！/g, '？！');
  s = s.replace(COLON_RE, '$1：');
  s = s.replace(SEMICOLON_RE, '$1；');
  s = s.replace(END_PERIOD_RE, '$1。');
  return s;
}

/** 一般一两轮就稳定了；上限只是保险。 */
const MAX_PASSES = 6;

export function normalizePunct(input: string): string {
  // 快路径：绝大多数精校文本一个需要动的符号都没有。
  if (!/[.,!?:;"\-─―━．]|。{3}|—{3}/.test(input)) return input;

  let s = input;
  for (let i = 0; i < MAX_PASSES; i++) {
    const next = passOnce(s);
    if (next === s) break;
    s = next;
  }
  return s;
}
