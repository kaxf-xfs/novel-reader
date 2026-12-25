/**
 * 精排：把阅读器里的一个文本块（一行标题或一个段落）变成「该怎么画」的描述。
 *
 * 这是整个模块对外唯一的入口。它只决定显示，不动文件、不增删段落：
 * 一个块进来，一个节点出去，段落序号和原来完全一致。所以阅读进度、书签、
 * 全文搜索的落点、AI 伴读的防剧透边界都不受影响。
 *
 * 三个开关互相独立，全关时输出和改造前的阅读器一模一样：
 *  - layout    章首版式 + 场景分隔
 *  - dialogue  对话着色
 *  - cleanup   标点规范 + 隐藏站点水印
 */

import { splitHighlight } from '../reader/search';
import { splitDialogue, type DialogueSpan } from './dialogue';
import { parseHeading, type HeadingParts } from './heading';
import { isSceneDivider, isSiteWatermark } from './lines';
import { normalizePunct } from './punct';

export type { HeadingParts, HeadingKind } from './heading';

export interface TypesetOptions {
  layout: boolean;
  dialogue: boolean;
  cleanup: boolean;
}

export const TYPESET_OFF: TypesetOptions = { layout: false, dialogue: false, cleanup: false };

/** 段落里样式一致的一小段。 */
export interface TextRun {
  text: string;
  /** 引号里的话。 */
  dialogue: boolean;
  /** 命中全文搜索的词。 */
  match: boolean;
}

export type TypesetNode =
  | { kind: 'heading'; parts: HeadingParts }
  | { kind: 'rawHeading'; text: string }
  | { kind: 'divider' }
  | { kind: 'hidden' }
  | { kind: 'paragraph'; runs: TextRun[] };

/** 把「对话/叙述」和「命中/未命中」两套切分叠在一起，按字符位置对齐。 */
function compose(spans: DialogueSpan[], term: string | null | undefined): TextRun[] {
  if (!term) return spans.map((s) => ({ text: s.text, dialogue: s.dialogue, match: false }));

  const full = spans.map((s) => s.text).join('');
  const hits = splitHighlight(full, term);
  const runs: TextRun[] = [];
  let si = 0; // 当前对话片段
  let sOff = 0; // 片段内已消耗的字符数
  for (const hit of hits) {
    let remaining = hit.text.length;
    let hOff = 0;
    while (remaining > 0 && si < spans.length) {
      const span = spans[si];
      const take = Math.min(remaining, span.text.length - sOff);
      if (take > 0) {
        runs.push({ text: hit.text.slice(hOff, hOff + take), dialogue: span.dialogue, match: hit.match });
      }
      remaining -= take;
      hOff += take;
      sOff += take;
      if (sOff >= span.text.length) {
        si += 1;
        sOff = 0;
      }
    }
  }
  return runs;
}

export function typesetBlock(
  text: string,
  isTitle: boolean,
  opts: TypesetOptions,
  highlightTerm?: string | null,
): TypesetNode {
  if (isTitle) {
    return opts.layout ? { kind: 'heading', parts: parseHeading(text) } : { kind: 'rawHeading', text };
  }

  if (opts.layout && isSceneDivider(text)) return { kind: 'divider' };

  if (opts.cleanup && isSiteWatermark(text)) {
    // 读者搜的就是这一行时照常显示，不能让搜索结果跳到一片空白上。
    const searched = !!highlightTerm && text.toLowerCase().includes(highlightTerm.toLowerCase());
    if (!searched) return { kind: 'hidden' };
  }

  const shown = opts.cleanup ? normalizePunct(text) : text;
  const spans: DialogueSpan[] = opts.dialogue ? splitDialogue(shown) : [{ text: shown, dialogue: false }];
  return { kind: 'paragraph', runs: compose(spans, highlightTerm) };
}
