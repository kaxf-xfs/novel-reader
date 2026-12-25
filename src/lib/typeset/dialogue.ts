/**
 * 精排 · 对话着色：把一段正文切成「叙述」和「对话」两种片段。
 *
 * 网文里含对话的段落占 19%–62%（9 本样本实测），对话和叙述用同一个颜色时，
 * 一屏文字是一整块灰。给引号里的话换一种字色，眼睛能直接跳着找「谁说了什么」。
 *
 * 规则：
 *  - 支持 “” 「」 『』 和直引号 "（直引号成对交替）。引号本身算在对话里。
 *  - 嵌套（“…‘…’…”、「…『…』…」）算同一段对话。
 *  - 段尾没闭合的开引号：一直算到段尾（长对白分段时每段只有开引号）。
 *  - 句子中间的短引用（“鸣玉阁”、「筑基」）是专名不是说话，不着色。
 *
 * 纯函数，不依赖 react / react-native。所有片段首尾相接恰好等于原文。
 */

export interface DialogueSpan {
  text: string;
  dialogue: boolean;
}

const OPENERS = '“「『';
const CLOSERS = '”」』';
const STRAIGHT = '"';
/** 引号里出现这些，说明是一句话而不是一个名词。 */
const SENTENCE_PUNCT_RE = /[，。！？…～、；,!?~—]/;
/** 引号前是这些（或在段首），说明后面是说出来的话。 */
const SPEECH_LEAD_RE = /[：:，,]$/;
/** 引号前是句末标点：前一句话已经说完，后面的引号是一句新的话。 */
const SENTENCE_END_RE = /[。！？…—～!?]$/;
/** 开引号后面紧跟这些（或到了段尾），说明它站在闭引号的位置上。 */
const CLOSE_POSITION_RE = /[\s，。！？；：、,.!?;:）)]/;
const NAME_QUOTE_MAX = 8;

interface Range {
  start: number;
  end: number;
  closed: boolean;
}

function findQuoteRanges(text: string): Range[] {
  const ranges: Range[] = [];
  let depth = 0;
  let start = -1;
  let straightOpen = false;

  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === STRAIGHT) {
      if (depth === 0 && !straightOpen) {
        straightOpen = true;
        start = i;
      } else if (straightOpen && depth === 0) {
        straightOpen = false;
        ranges.push({ start, end: i + 1, closed: true });
        start = -1;
      }
      continue;
    }
    if (straightOpen) continue;
    if (OPENERS.includes(c)) {
      // 盗版文本常把闭引号也打成开引号（“你好“，他说）。已经在引号里、又遇到同一种
      // 开引号、它后面还是标点或段尾——那它其实是闭引号，不然整段后半截都会被染成对话。
      const next = i + 1 < text.length ? text[i + 1] : '';
      if (depth === 1 && c === text[start] && (next === '' || CLOSE_POSITION_RE.test(next))) {
        depth = 0;
        ranges.push({ start, end: i + 1, closed: true });
        start = -1;
        continue;
      }
      if (depth === 0) start = i;
      depth += 1;
    } else if (CLOSERS.includes(c) && depth > 0) {
      depth -= 1;
      if (depth === 0) {
        ranges.push({ start, end: i + 1, closed: true });
        start = -1;
      }
    }
  }
  if (start >= 0) ranges.push({ start, end: text.length, closed: false });
  return ranges;
}

/** 句中的短引用（专名）不算对话。 */
function isNameQuote(text: string, r: Range): boolean {
  if (!r.closed) return false;
  const inner = text.slice(r.start + 1, r.end - 1);
  if ([...inner].length > NAME_QUOTE_MAX) return false;
  if (SENTENCE_PUNCT_RE.test(inner)) return false;
  const before = text.slice(0, r.start).trimEnd();
  if (before.length === 0) return false; // 段首
  if (SPEECH_LEAD_RE.test(before)) return false; // 「他说：」「她道，」之后
  if (SENTENCE_END_RE.test(before)) return false; // 上一句已经说完：「他怒喝一声。“滚”」
  if (r.end === text.length) return false; // 段落就停在引号上：「她应了一声“嗯”」
  return true;
}

export function splitDialogue(text: string): DialogueSpan[] {
  if (text.length === 0) return [];
  const ranges = findQuoteRanges(text).filter((r) => !isNameQuote(text, r));
  const out: DialogueSpan[] = [];
  let cursor = 0;
  for (const r of ranges) {
    if (r.start > cursor) out.push({ text: text.slice(cursor, r.start), dialogue: false });
    out.push({ text: text.slice(r.start, r.end), dialogue: true });
    cursor = r.end;
  }
  if (cursor < text.length) out.push({ text: text.slice(cursor), dialogue: false });
  return out;
}
