/**
 * 把模型写出来的正文（轻量 Markdown）拆成阅读器能直接画的块。
 *
 * 实际样本里只有三样东西：空行分段、首行一个粗体章名（**第一回 · ……**）、
 * 偶尔的行内粗体 / 斜体 / 分割线。这里只认这些，其余原样当正文，
 * 不引入完整的 Markdown 解析器。
 */

export type InlineSpan = { text: string; bold?: boolean; italic?: boolean };

export type Block =
  | { type: 'heading'; text: string }
  | { type: 'paragraph'; spans: InlineSpan[] }
  | { type: 'rule' };

const RULE_RE = /^\s*(?:[-*_]\s*){3,}$/;
const ATX_RE = /^\s*#{1,6}\s+(.+?)\s*#*\s*$/;
const BOLD_LINE_RE = /^\s*\*\*([^*\n]{1,80})\*\*\s*$/;
const FENCE_RE = /^\s*```/;

/** 行内：**粗体**、*斜体*。不成对的星号原样保留。 */
export function parseInline(text: string): InlineSpan[] {
  const spans: InlineSpan[] = [];
  const re = /\*\*([^*\n]+?)\*\*|\*([^*\n]+?)\*/g;
  let last = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    if (m.index > last) spans.push({ text: text.slice(last, m.index) });
    if (m[1] !== undefined) spans.push({ text: m[1], bold: true });
    else spans.push({ text: m[2], italic: true });
    last = re.lastIndex;
  }
  if (last < text.length) spans.push({ text: text.slice(last) });
  return spans.length > 0 ? spans : [{ text }];
}

export function parseBlocks(text: string): Block[] {
  const blocks: Block[] = [];
  const lines = (text ?? '').replace(/\r\n?/g, '\n').split('\n');
  let para: string[] = [];
  const flush = () => {
    if (para.length === 0) return;
    // 段内换行在中文正文里没有意义，直接接起来
    const joined = para.map((l) => l.trim()).join('');
    para = [];
    if (joined) blocks.push({ type: 'paragraph', spans: parseInline(joined) });
  };
  for (const line of lines) {
    if (!line.trim()) {
      flush();
      continue;
    }
    if (FENCE_RE.test(line)) {
      flush();
      continue; // 模型偶尔把整篇包在 ```markdown 里：围栏行丢掉，内容照常
    }
    if (RULE_RE.test(line)) {
      flush();
      blocks.push({ type: 'rule' });
      continue;
    }
    const atx = ATX_RE.exec(line);
    if (atx) {
      flush();
      blocks.push({ type: 'heading', text: stripMarks(atx[1]) });
      continue;
    }
    const bold = BOLD_LINE_RE.exec(line);
    if (bold && para.length === 0) {
      blocks.push({ type: 'heading', text: bold[1].trim() });
      continue;
    }
    // 起点式排版自己加首行缩进，原文里的全角空格缩进去掉
    para.push(line.replace(/^[\s　]+/, ''));
  }
  flush();
  return blocks;
}

function stripMarks(s: string): string {
  return s.replace(/\*\*/g, '').trim();
}

export interface ChapterContent {
  /** 章名：正文首行的章名优先（「第一回 · ……」是模型起的完整回目），没有就用列表里的标题。 */
  heading: string;
  blocks: Block[];
}

/** 一章的正文：把首行的章名提出来当标题，其余是正文块。 */
export function chapterContent(body: string, fallbackTitle: string): ChapterContent {
  const blocks = parseBlocks(body);
  if (blocks.length > 0 && blocks[0].type === 'heading') {
    return { heading: blocks[0].text, blocks: blocks.slice(1) };
  }
  return { heading: fallbackTitle, blocks };
}

/** 字数里要数的字符：汉字、英文字母和数字（含全角）；空白、标点、Markdown 符号都不算。 */
function isCountedChar(cp: number): boolean {
  return (
    (cp >= 0x30 && cp <= 0x39) || // 0-9
    (cp >= 0x41 && cp <= 0x5a) || // A-Z
    (cp >= 0x61 && cp <= 0x7a) || // a-z
    (cp >= 0xff10 && cp <= 0xff19) || // ０-９
    (cp >= 0xff21 && cp <= 0xff3a) || // Ａ-Ｚ
    (cp >= 0xff41 && cp <= 0xff5a) || // ａ-ｚ
    (cp >= 0x3400 && cp <= 0x4dbf) || // 汉字扩展 A
    (cp >= 0x4e00 && cp <= 0x9fff) || // 基本汉字
    (cp >= 0xf900 && cp <= 0xfaff) || // 兼容汉字
    cp === 0x3007 || // 〇
    (cp >= 0x20000 && cp <= 0x2ebef) // 汉字扩展 B～F
  );
}

/**
 * 数字数：按中文习惯只数汉字、英文字母和数字，不算空白、标点和 Markdown 符号。
 * 写作区各处（章名下面那一行、目录、进度卡、章节页顶栏「本章字数」）都用这一个函数，保证同一个数。
 */
export function countChars(text: string): number {
  let n = 0;
  for (const ch of text ?? '') {
    const cp = ch.codePointAt(0);
    if (cp !== undefined && isCountedChar(cp)) n += 1;
  }
  return n;
}
