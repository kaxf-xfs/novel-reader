/**
 * 原样移植自 ai-writer `src/lib/direct-play-parse.ts`（代码一字未改，只加了这段说明）。
 * 网页端改了解析规则时，这里要跟着同步。
 *
 * 「旧版直写」一轮回复的解析：把模型一次写出来的 A～G 段拆开给页面显示。
 * 只用于显示；存档和发给模型的永远是原文，解析不改原文。
 *
 * 旧平台的结构（夏洛蒂娜 suffix_txt / 神女赋 suffix_txt）：
 *   A. **章节号·章节名**
 *   B. 正文
 *   C～F. <details><summary>男性角色状态 / 女性角色状态 / 长期记忆区 / 短期记忆区</summary> ... </details>
 *   G. # 【当前视角】接下来的行动选择（六选项） / # 下一步剧情走向（五选项）
 *        **1**  【标签】
 *           - 行动表述
 */

export interface DirectSection {
  title: string;
  content: string;
}

export interface DirectOption {
  /** 模型写的序号 */
  num: number;
  /** 标签 / 七言标题（去掉了 ** 和【】外的空白，用于按钮大字） */
  label: string;
  /** 行动表述 / 走向概述 */
  detail: string;
  /** 这一项在回复里的原文（点按钮时原样作为下一轮用户消息） */
  raw: string;
}

export interface ParsedDirectReply {
  /** A 段：章节号·章节名（找不到为空） */
  heading: string;
  /** B 段正文（Markdown） */
  body: string;
  /** C～F 段 */
  sections: DirectSection[];
  /** G 段标题行（找不到为空） */
  optionsHeading: string;
  /** G 段原文（标题行之后的全部文字） */
  optionsRaw: string;
  options: DirectOption[];
  /** 选项没解析出来（或少于 2 个）：页面原样显示 optionsRaw / 全文，并提示 */
  optionsParseFailed: boolean;
}

const DETAILS_RE = /<details>\s*<summary>([\s\S]*?)<\/summary>([\s\S]*?)(?:<\/details>|$)/gi;
/** G 段标题：以 # 开头、或整行粗体，且含「选择 / 走向 / 选项」 */
const OPTIONS_HEADING_RE = /^[ \t]*(?:#{1,6}[ \t]*.*(?:行动选择|剧情走向|选项|走向).*|\*\*[^\n]*(?:行动选择|剧情走向|下一步)[^\n]*\*\*[ \t]*)$/m;
/** 选项起始行：可带列表符号、粗体；序号 1～9 后跟分隔符 / 空白 / 【 / ** */
const OPTION_START_RE = /^[ \t]*(?:[-*+][ \t]+)?(?:\*\*)?[ \t]*(?:选项)?[ \t]*([1-9]|[一二三四五六七八九](?=[ \t]*(?:\*\*)?[ \t]*[.．、:：)）]))[ \t]*(?:\*\*)?[ \t]*(?:[.．、:：)）]|[ \t]|【|\*\*|\+)/;
/** 序号转数字：神女赋那份旧卡让模型用「一、二、」编号 */
const CN_NUM = "一二三四五六七八九";
function optNum(s: string): number {
  const i = CN_NUM.indexOf(s);
  return i >= 0 ? i + 1 : Number(s);
}

function stripFences(s: string): string {
  return s.replace(/^[ \t]*```[a-zA-Z]*[ \t]*$/gm, "").replace(/\n{3,}/g, "\n\n").trim();
}

function cleanInline(s: string): string {
  return s.replace(/\*\*/g, "").replace(/^[ \t]*[-*+][ \t]+/, "").replace(/[ \t]+/g, " ").trim();
}

export function parseDirectReply(text: string): ParsedDirectReply {
  let t = text.replace(/\r\n/g, "\n");
  // 回复模板本身套在 ```markdown 里，模型有时把整篇也包进去
  t = t.replace(/^\s*```(?:markdown|md)?[ \t]*\n/, "").replace(/\n```\s*$/, "");

  // ── G 段：取最后一个 </details> 之后（没有 details 就全文）找标题 ──
  const lastDetailsEnd = t.toLowerCase().lastIndexOf("</details>");
  const searchFrom = lastDetailsEnd >= 0 ? lastDetailsEnd + "</details>".length : 0;
  const tail = t.slice(searchFrom);
  const hm = OPTIONS_HEADING_RE.exec(tail);
  let optionsHeading = "";
  let optionsRaw = "";
  let main = t;
  if (hm) {
    const start = searchFrom + hm.index;
    optionsHeading = hm[0].replace(/^[ \t]*#+[ \t]*/, "").replace(/\*\*/g, "").trim();
    optionsRaw = t.slice(start + hm[0].length).trim();
    main = t.slice(0, start);
  } else if (lastDetailsEnd >= 0) {
    // 没有标题行但 details 后面还有字：当成 G 段原文
    optionsRaw = tail.trim();
    main = t.slice(0, searchFrom);
  }

  // ── C～F 段 ──
  const sections: DirectSection[] = [];
  let firstDetails = -1;
  for (const m of main.matchAll(DETAILS_RE)) {
    if (firstDetails < 0) firstDetails = m.index ?? -1;
    sections.push({ title: m[1].replace(/<[^>]+>/g, "").trim(), content: stripFences(m[2]) });
  }
  let bodyPart = firstDetails >= 0 ? main.slice(0, firstDetails) : main;

  // ── A 段：第一行粗体（或 # 标题），且看起来像章节号 ──
  let heading = "";
  const lines = bodyPart.replace(/^\s+/, "").split("\n");
  const first = (lines[0] ?? "").trim();
  if (/^(?:#{1,6}\s*)?\*\*[^\n]{1,60}\*\*$/.test(first) || /^#{1,6}\s*第[^\n]{1,40}$/.test(first)) {
    heading = first.replace(/^#+\s*/, "").replace(/\*\*/g, "").trim();
    bodyPart = lines.slice(1).join("\n");
  }
  // 正文和 details 之间的分割线
  const body = bodyPart.replace(/\n[ \t]*-{3,}[ \t]*\s*$/, "").trim();

  const options = parseOptions(optionsRaw);
  return {
    heading,
    body,
    sections,
    optionsHeading,
    optionsRaw,
    options,
    optionsParseFailed: options.length < 2,
  };
}

export function parseOptions(raw: string): DirectOption[] {
  if (!raw.trim()) return [];
  const lines = raw.split("\n");
  const items: { num: number; lines: string[] }[] = [];
  for (const line of lines) {
    const m = OPTION_START_RE.exec(line);
    // 序号行要求：前面没有开着的项、或序号正好比上一项大 1（避免把描述里的「1」当新项）
    const prev = items[items.length - 1];
    const n = m ? optNum(m[1]) : 0;
    if (m && (!prev || n === prev.num + 1 || n === 1 && items.length === 0)) {
      items.push({ num: n, lines: [line] });
    } else if (prev) {
      prev.lines.push(line);
    }
  }
  return items.map(({ num, lines: ls }) => {
    const raw = ls.map((l) => l.trimEnd()).join("\n").trim();
    const head = ls[0]
      .replace(/\*\*/g, "")
      .replace(/^[ \t]*(?:[-*+][ \t]+)?(?:选项)?[ \t]*(?:[1-9]|[一二三四五六七八九](?=[ \t]*[.．、:：)）]))[ \t]*(?:[.．、:：)）+])?/, "")
      .replace(/[ \t]+/g, " ")
      .trim();
    const detail = ls.slice(1).map(cleanInline).filter(Boolean).join("\n");
    return { num, label: head || detail.split("\n")[0] || `选项 ${num}`, detail: head ? detail : detail.split("\n").slice(1).join("\n"), raw };
  }).filter((o) => o.raw.length > 0);
}
