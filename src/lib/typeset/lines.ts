/**
 * 精排 · 整行识别：场景分隔行、站点水印行。
 *
 * 两个都只看「这一整行是不是」，不改任何文字，段落序号也不变——
 * 阅读进度、书签、全文搜索、AI 的防剧透边界都按段落序号算，这里绝不增删段落。
 *
 * 纯函数，不依赖 react / react-native。
 */

/** 作者用来隔开场景的符号行：※　　※、＊＊＊、————、====。 */
const DIVIDER_CHARS = '*＊\\-—–－=＝_＿~～※☆★◆◇○●#＃+＋';
const DIVIDER_LINE_RE = new RegExp(`^[\\s\\u3000${DIVIDER_CHARS}]+$`);
const DIVIDER_CHAR_RE = new RegExp(`[${DIVIDER_CHARS}]`, 'g');

export function isSceneDivider(line: string): boolean {
  if (!DIVIDER_LINE_RE.test(line)) return false;
  const marks = line.match(DIVIDER_CHAR_RE)?.length ?? 0;
  // ※ 这类大符号两个就够；其余至少三个，免得把一个破折号当成分隔。
  return marks >= 3 || (marks >= 2 && /[※☆★◆◇○●]/.test(line));
}

/** 水印行一般很短；超过这个长度的当正文，宁可漏掉也不误伤。 */
const WATERMARK_MAX_LEN = 90;
const TLDS = 'com|net|org|cc|cn|zip|tw|xyz|info|me|la|vip|top|io|co|app|site|club';
const URL_RE = /https?:\/\/|www\./;
const DOMAIN_RE = new RegExp(`[a-z0-9][a-z0-9-]{2,}\\.(?:${TLDS})(?![a-z])`);
const FRAME_RE = /^-{3,}.*(章节内容开始|章节内容结束|内容开始|内容结束).*-*$/;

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
  return URL_RE.test(folded) || DOMAIN_RE.test(folded);
}
