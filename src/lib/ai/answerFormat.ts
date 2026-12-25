/**
 * 把模型的回答文本解析成界面能排版的结构（纯函数）。
 *
 * 只支持提示词里允许的两种轻格式——**加粗** 和列表——外加出处标记〔N〕；
 * 模型不听话时（标题、反引号）也收敛成干净的正文，不让读者看到一堆星号井号。
 *
 * 出处标记：〔12〕、〔12、15〕、〔第12章〕、[12]。N 是章节序号（idx + 1）。
 * 只有落在读者已读范围内（idx ≤ maxCitableIdx）的才算数；超出范围或乱写的标记直接丢掉，
 * 既不显示一个点不了的数字，也不让模型编出来的「后面的章节号」露出来。
 *
 * 流式友好：回答还在生成时，末尾半截的「〔1」「**韩」不会闪成乱码。
 */

export type AnswerSpan =
  | { type: 'text'; text: string; bold: boolean }
  /** ordinal = 这条出处在本回答里的编号（按首次出现顺序，从 1 起；同一章复用同一个号）。 */
  | { type: 'cite'; chapterIdx: number; ordinal: number };

export interface AnswerBlock {
  type: 'paragraph' | 'bullet' | 'ordered';
  /** ordered 列表项的序号文本，如 "1"。 */
  marker?: string;
  spans: AnswerSpan[];
}

export interface ParsedAnswer {
  blocks: AnswerBlock[];
  /** 本回答引用到的章 idx，按首次出现顺序；citations[k] 的编号是 k + 1。 */
  citations: number[];
}

const CITE_RE = /〔([^〔〕]{1,40})〕|\[(\d{1,5}(?:\s*[,，、]\s*\d{1,5})*)\]/g;

/**
 * 括号里的内容是不是出处标记。是 → 返回其中的章节序号（可能为空数组：形状对但号无效）；
 * 不是（含其它实义文字，例如〔笑〕）→ 返回 null，调用方原样保留。
 */
function citeNumbers(inner: string): number[] | null {
  // 「第12章」「12」「12、15」「12-15」都收：把所有数字抠出来。
  const stripped = inner.replace(/第|章|节|回|\s|[,，、;；\-–~～至到和及]/g, '');
  if (!/^\d+$/.test(stripped)) return null;
  const nums = inner.match(/\d{1,5}/g) ?? [];
  return nums.map((n) => parseInt(n, 10)).filter((n) => Number.isFinite(n) && n > 0);
}

/** 去掉流式回答末尾还没写完的出处标记（「〔1」「〔12、」），等下一批到了再一起显示。 */
function trimDanglingCite(text: string): string {
  const open = text.lastIndexOf('〔');
  if (open === -1) return text;
  if (text.indexOf('〕', open) !== -1) return text;
  // 只裁「看起来是出处开头」的半截；正文里正常使用的〔不动。
  return /^〔[第\d\s,，、\-章]{0,12}$/.test(text.slice(open)) ? text.slice(0, open) : text;
}

function parseInline(
  line: string,
  boldAll: boolean,
  maxCitableIdx: number,
  citations: number[],
): AnswerSpan[] {
  const spans: AnswerSpan[] = [];
  const pushText = (text: string, bold: boolean) => {
    if (!text) return;
    const last = spans[spans.length - 1];
    if (last && last.type === 'text' && last.bold === bold) last.text += text;
    else spans.push({ type: 'text', text, bold });
  };

  // 先按 ** 切出加粗段（奇数个 ** 时，最后一段视为「正在加粗」——流式中途不闪星号）。
  const parts = line.replace(/`([^`]*)`/g, '$1').split('**');
  parts.forEach((part, i) => {
    const bold = boldAll || i % 2 === 1;
    let cursor = 0;
    CITE_RE.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = CITE_RE.exec(part)) !== null) {
      const nums = citeNumbers(m[1] ?? m[2] ?? '');
      if (nums === null) continue; // 〔正文里的普通括注〕原样保留
      pushText(part.slice(cursor, m.index), bold);
      cursor = m.index + m[0].length;
      for (const n of nums) {
        const idx = n - 1;
        if (idx < 0 || idx > maxCitableIdx) continue; // 越界/编造的章号：丢掉
        let ordinal = citations.indexOf(idx) + 1;
        if (ordinal === 0) {
          citations.push(idx);
          ordinal = citations.length;
        }
        const last = spans[spans.length - 1];
        if (last && last.type === 'cite' && last.chapterIdx === idx) continue; // 紧挨着的重复标记
        spans.push({ type: 'cite', chapterIdx: idx, ordinal });
      }
    }
    pushText(part.slice(cursor), bold);
  });
  return spans;
}

/**
 * @param maxCitableIdx 读者当前正在读的章 idx（出处不能指向它之后）。传 -1 表示不渲染任何出处。
 * @param streaming 回答是否还在生成（true 时裁掉末尾半截的出处标记）。
 */
export function parseAnswer(text: string, maxCitableIdx: number, streaming = false): ParsedAnswer {
  const citations: number[] = [];
  const blocks: AnswerBlock[] = [];
  const source = streaming ? trimDanglingCite(text) : text;

  for (const rawLine of source.split(/\r\n|\r|\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    if (/^[-*_]{3,}$/.test(line)) continue; // 分隔线
    if (/^```/.test(line)) continue; // 代码围栏本身不显示

    let type: AnswerBlock['type'] = 'paragraph';
    let marker: string | undefined;
    let body = line;
    let boldAll = false;

    const heading = /^#{1,6}\s+(.*)$/.exec(line);
    const bullet = /^[-*•·]\s+(.*)$/.exec(line);
    const ordered = /^(\d{1,3})[.、)）]\s*(.*)$/.exec(line);
    if (heading) {
      body = heading[1];
      boldAll = true;
    } else if (bullet) {
      type = 'bullet';
      body = bullet[1];
    } else if (ordered && ordered[2]) {
      type = 'ordered';
      marker = ordered[1];
      body = ordered[2];
    }

    const spans = parseInline(body, boldAll, maxCitableIdx, citations);
    // 整行只剩被丢掉的出处标记时，不留空块。
    if (spans.length === 0 || spans.every((s) => s.type === 'text' && !s.text.trim())) continue;
    blocks.push(marker !== undefined ? { type, marker, spans } : { type, spans });
  }
  return { blocks, citations };
}

/** 去掉所有格式和出处标记后的纯文本（用于复制、无障碍朗读）。 */
export function answerPlainText(text: string): string {
  const parsed = parseAnswer(text, -1);
  return parsed.blocks
    .map((b) => {
      const body = b.spans.map((s) => (s.type === 'text' ? s.text : '')).join('');
      if (b.type === 'bullet') return `· ${body}`;
      if (b.type === 'ordered') return `${b.marker}. ${body}`;
      return body;
    })
    .join('\n');
}
