/**
 * 精排 · 整行识别：场景分隔行、站点水印行。
 *
 * 两个都只看「这一整行是不是」，不改任何文字，段落序号也不变——
 * 阅读进度、书签、全文搜索、AI 的防剧透边界都按段落序号算，这里绝不增删段落。
 *
 * 纯函数，不依赖 react / react-native。
 */

/** 作者用来隔开场景的符号行：※　　※、＊＊＊、————、====、━━━━。 */
const DIVIDER_CHARS = '*＊\\-—–－─━―=＝_＿~～※☆★◆◇○●#＃+＋';
const DIVIDER_LINE_RE = new RegExp(`^[\\s\\u3000${DIVIDER_CHARS}]+$`);
const DIVIDER_CHAR_RE = new RegExp(`[${DIVIDER_CHARS}]`, 'g');

export function isSceneDivider(line: string): boolean {
  if (!DIVIDER_LINE_RE.test(line)) return false;
  const marks = line.match(DIVIDER_CHAR_RE)?.length ?? 0;
  // ※ 这类大符号两个就够；其余至少三个，免得把一个破折号当成分隔。
  return marks >= 3 || (marks >= 2 && /[※☆★◆◇○●]/.test(line));
}

/**
 * 站点水印：下载站插在正文里的「更多小说尽在某某：xxx.com」。
 *
 * 光看「这一行有网址」是不够的——都市文里人物会上网、会留邮箱，
 * 「他打开了 www.baidu.com，搜了半天也没找到。」是正文，绝不能藏。
 * 所以要同时满足「有网址」和下面两条之一：
 *  (a) 这一行除了网址几乎没别的（「网址：xxx.com」「某某书屋(xxx.com)」）；
 *  (b) 有推广用语（下载、访问、小说、网址…），而且网址是被冒号 / 括号引出来的，
 *      或者整行以网址收尾——广告都是这个句式，叙述里的网址后面还跟着话。
 * 宁可漏掉，不可误伤。
 */

/** 水印行一般很短；超过这个长度的当正文。 */
const WATERMARK_MAX_LEN = 90;
const TLDS = 'com|net|org|cc|cn|zip|tw|xyz|info|me|la|vip|top|io|co|app|site|club';
/** 网址里除了开头以外允许出现的字符。 */
const URL_BODY = '[a-z0-9._~%/?#=&-]';
/** 网址或域名（在折成半角小写之后的文本上匹配）。 */
const LINK_RE = new RegExp(
  `https?://${URL_BODY}+|www\\.${URL_BODY}+|[a-z0-9][a-z0-9-]{2,}(?:\\.[a-z0-9-]+)*\\.(?:${TLDS})(?![a-z])(?:/${URL_BODY}*)?`,
  'g',
);
const FRAME_RE = /^-{3,}.*(章节内容开始|章节内容结束|内容开始|内容结束).*-*$/;
/** 广告里才会和网址一起出现的词。 */
const PROMO_RE = /下载|访问|小说|电子书|书屋|藏书|连载|阅读网|网址|地址|浏览器|精校|更多|文章|最新|最全|免费|本站|网站/;
/** 标点和空白：算「除了网址还剩多少字」时不计。 */
const FILLER_RE = /[\s　，。！？；：、,.!?;:()（）[\]【】《》<>"“”'‘’—_~·|/-]/g;
/** 网址前面是这些，说明它是被「引出来」的（「地址：」「某某书屋(」）。 */
const LEAD_IN_RE = /[：:（(【[]$/;
/** (a) 里「几乎没别的」的上限：一个站名的长度。 */
const LABEL_MAX = 6;

/** 全角字母数字和全角句点转成半角，对付 DＩUＳHUWU．COＭ 这种防屏蔽写法。 */
function foldWidth(s: string): string {
  let out = '';
  for (const ch of s) {
    const code = ch.charCodeAt(0);
    if (code >= 0xff01 && code <= 0xff5e) out += String.fromCharCode(code - 0xfee0);
    else out += ch;
  }
  return out.toLowerCase();
}

/** 网址和域名里至少有两个连着的拉丁字母（半角或全角）；没有的行不用往下查。 */
const LATIN_RUN_RE = /[a-zA-Zａ-ｚＡ-Ｚ]{2}/;

export function isSiteWatermark(line: string): boolean {
  const s = line.trim();
  // 每个段落都要过这里，先用便宜的条件把绝大多数正文挡掉。
  if (s.length === 0 || s.length > WATERMARK_MAX_LEN * 2) return false;
  if (FRAME_RE.test(s)) return true;
  if (!LATIN_RUN_RE.test(s) || [...s].length > WATERMARK_MAX_LEN) return false;

  const folded = foldWidth(s);
  const links: Array<{ start: number; end: number }> = [];
  LINK_RE.lastIndex = 0;
  for (let m = LINK_RE.exec(folded); m !== null; m = LINK_RE.exec(folded)) {
    // 邮箱（abc@163.com）里的域名不算网址。
    if (m.index === 0 || folded[m.index - 1] !== '@') links.push({ start: m.index, end: m.index + m[0].length });
    if (m[0].length === 0) LINK_RE.lastIndex += 1;
  }
  if (links.length === 0) return false;

  let before = '';
  let cursor = 0;
  for (const l of links) {
    before += folded.slice(cursor, l.start);
    cursor = l.end;
  }
  const after = folded.slice(cursor);
  const rest = (before + after).replace(FILLER_RE, '');

  // (a) 除了网址几乎没别的
  if (rest.length <= LABEL_MAX) return true;
  // (b) 推广用语 + 广告句式
  if (!PROMO_RE.test(rest)) return false;
  const ledIn = links.some((l) => LEAD_IN_RE.test(folded.slice(0, l.start).trimEnd()));
  const endsWithLink = after.replace(FILLER_RE, '').length === 0;
  return ledIn || endsWithLink;
}
