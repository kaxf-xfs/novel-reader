// AI 伴读离线质检 / 回归工具。
// 用真实 OpenAI 兼容模型（默认 DeepSeek）对 reference/example_novels 的真实样本，
// 跑「小结→弧归并→上下文选择→回顾/问书/人物/剧透探针」全链路，判其质量与防剧透。
//
// ⚠️ 会把样本正文发送到你配置的模型服务；只用你自己的 key；报告写入 out/（已 gitignore）。
//
// 用法：
//   node scripts/ai-eval/eval.mjs                  # 默认：4 本浅测矩阵（各读 26 章）
//   node scripts/ai-eval/eval.mjs deep 凡人修仙传.txt gb18030 200   # 深读单本，压测多级弧归并
//   node scripts/ai-eval/eval.mjs ask 凡人修仙传.txt gb18030 120    # 没整理过的长篇直接提问（流式、出处、追问、剧透探针）
//   DEEPSEEK_KEY_FILE=/path/to/keyfile node scripts/ai-eval/eval.mjs
//
// key 文件格式：多行「厂商: key」清单，脚本取含 "deepseek" 那行冒号后的值；或直接是一行 sk- key。
//
// ─────────────────────────────────────────────────────────────────────────────
// ⚠️ 逻辑镜像：下面的 prompt 与 selectContext 是从生产源码「逐字复制」来的，用于离线复现。
//    改了下列任一处，务必同步这里，否则质检结果不代表线上：
//      · src/lib/ai/summarize.ts   → chapterSummaryMessages / arcSummaryMessages / ARC_SIZE
//      · src/lib/ai/companion.ts    → SPOILER_RULE / answerStyle / askBookMessages / storySoFarMessages / characterMessages / buildAskContext / ASK_BACKFILL_LIMIT
//      · src/lib/ai/context.ts      → selectContext / CONTEXT_BUDGET
//      · src/lib/ai/retrieval.ts    → extractQueryTerms / scoreChapterSummaries / retrieveRelevantPassages / scanReadPassages
//      · src/lib/ai/client.ts       → chatStream 的 SSE 切行方式
//      · src/lib/ai/answerFormat.ts → 出处标记〔N〕的识别范围
//      · src/screens/ReaderScreen.tsx → 小结 maxTokens 700 / temperature 0.3
// ─────────────────────────────────────────────────────────────────────────────

import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = join(HERE, '..', '..');
const NOVEL_DIR = join(REPO, 'reference', 'example_novels');
const OUT_DIR = join(HERE, 'out');

const BASE_URL = process.env.AI_EVAL_BASE_URL ?? 'https://api.deepseek.com';
const MODEL = process.env.AI_EVAL_MODEL ?? 'deepseek-chat';
const KEY_FILE = process.env.DEEPSEEK_KEY_FILE ?? 'D:/Games/API_KEY.txt';
const ARC_SIZE = 25, CONTEXT_BUDGET = 32000, CUR_BLOCK = 4, CONCURRENCY = 6;

// ── key（不回显）──
const rawKey = readFileSync(KEY_FILE, 'utf8');
const dsLine = rawKey.split(/\r?\n/).find((l) => /deepseek/i.test(l)) ?? rawKey.split(/\r?\n/).find((l) => l.trim());
const API_KEY = (dsLine.includes(':') ? dsLine.slice(dsLine.indexOf(':') + 1) : dsLine).trim();
if (!API_KEY.startsWith('sk-')) throw new Error('未能从 key 文件解析出 sk- 开头的 key');
console.log(`model=${MODEL} @ ${BASE_URL} | key loaded (len ${API_KEY.length})`);

// ── prompts（镜像自 summarize.ts / companion.ts）──
const SPOILER_RULE = '下面【已读内容】是读者到目前为止读过的部分（更早章节的要点小结 + 当前章已读原文）。只能依据【已读内容】作答，绝不能透露或推测读者尚未读到的后续情节。若【已读内容】不足以回答，就直说「目前读到的部分还没有相关内容」。用简洁中文。';
const chapMsg = (t, b) => [{ role: 'system', content: '你是中文小说的摘要助手。请对给定章节输出"事实要点式"小结，要点式列出，逐条覆盖以下几类信息（若某类本章未涉及可跳过）：1) 出场人物的身份，以及身世/来历线索——出身、师承、家世、过往经历等任何透露人物背景的细节，哪怕只是一句带过；2) 本章发生的关键事件及其先后顺序；3) 人物之间关系的建立或变化，例如结识、结怨、结盟、师徒、亲缘等；4) 重要设定、物品、地点——功法、法宝、门派、地名、规则等首次出现或获得新信息时须记录；5) 看似次要但可能是伏笔的事实——反常的细节、未被解释的暗示、被一带而过但日后可能有用的信息，都要单独列出，不要因为"看似不重要"而省略。只陈述章节内已经写明、已经发生的事实，不加评论、不做价值判断、不猜测后文走向、不推断文中未写明的因果关系，全部内容控制在 450 字以内。' }, { role: 'user', content: `章节标题：${t}\n\n正文：\n${b}` }];
const arcMsg = (s) => [{ role: 'system', content: '你是中文小说的摘要助手。请把多章的要点小结合并成一段更高层的"弧小结"，保留人物与主线，控制在 400 字内。' }, { role: 'user', content: s.map((x, i) => `[${i + 1}] ${x}`).join('\n') }];
// answerStyle / askBookMessages（含历史轮次）镜像自 companion.ts
const answerStyle = (curNo) => '\n回答要求：' +
  '1) 先直接回答，再补必要的依据；像熟悉这本书的朋友在聊天，简洁自然，不客套、不复述问题。' +
  '2) 【已读内容】里的「第N章」是章节序号。凡是依据了某一章，就在那句话末尾用〔N〕标出，' +
  '例如「他拜入了七玄门〔3〕」，可连标〔3〕〔15〕；正文里不要另外写「第N章」「根据原文」这类话。' +
  (curNo != null ? `依据来自【当前章·已读】时标〔${curNo}〕。` : '') +
  '3) 格式只用两种：**加粗**标出重点人名或结论、「- 」开头的列表；不要用标题、表格、代码块。' +
  '4) 一般三到六句话；需要梳理时间线或多人关系时可以更长，并用列表。';
const ASK_HISTORY_TURNS = 3, HISTORY_ANSWER_CHARS = 600;
const askMsg = (c, q, { bookTitle, currentChapterNo, history = [] } = {}) => [
  { role: 'system', content: `你是读者的「已读伴读」助手，陪读者聊正在读的${bookTitle ? `《${bookTitle}》` : '这本小说'}。${SPOILER_RULE}${answerStyle(currentChapterNo)}` },
  ...history.slice(-ASK_HISTORY_TURNS).flatMap((h) => [{ role: 'user', content: h.question }, { role: 'assistant', content: h.answer.slice(0, HISTORY_ANSWER_CHARS) }]),
  { role: 'user', content: `【已读内容】\n${c}\n\n【问题】${q}` },
];
const recapMsg = (c) => [{ role: 'system', content: `你是「剧情回顾」助手。请根据【已读内容】写一段到当前进度为止的「前情提要」，${SPOILER_RULE} 控制在 200–400 字。` + '按时间顺序写成两三个自然段，重点人名可以用**加粗**；不要用标题、列表、表格，也不要标章节序号。' }, { role: 'user', content: `【已读内容】\n${c}` }];
const charMsg = (c, n) => [{ role: 'system', content: `你是「人物档案」助手。请介绍读者指定的人物：他是谁、目前为止做过什么、与谁是什么关系。${SPOILER_RULE} 若还没出现，就说「目前读到的部分还没出现这个人物」。` }, { role: 'user', content: `【已读内容】\n${c}\n\n【人物】${n}` }];

// ── selectContext（镜像自 context.ts，含"给弧骨架预留"修复）──
function selectContext({ arcSummaries, chapterSummaries, currentChapterText, cutoff, budgetChars = CONTEXT_BUDGET, arcSize = ARC_SIZE }) {
  const budget = budgetChars;
  const chapters = chapterSummaries.filter((s) => s.idx <= cutoff).sort((a, b) => a.idx - b.idx);
  const arcs = arcSummaries.filter((a) => (a.idx + 1) * arcSize - 1 <= cutoff).sort((a, b) => a.idx - b.idx);
  const parts = []; const inc = []; const usedArcs = []; let used = 0; const room = () => budget - used;
  const arcReserve = Math.min(Math.floor(budget * 0.4), arcs.length * 350);
  const cur = currentChapterText.trim();
  if (cur) { const avail = Math.max(0, room()); const slice = cur.length > avail ? cur.slice(cur.length - avail) : cur; if (slice) { parts.push(`【当前章·已读】\n${slice}`); used += slice.length + 9; } }
  const recent = []; let oldest = cutoff + 1;
  for (let i = chapters.length - 1; i >= 0; i--) { const c = chapters[i]; const piece = `第${c.idx + 1}章：${c.summary}`; if (used + piece.length + 1 > budget - arcReserve) break; recent.unshift(piece); inc.unshift(c.idx); oldest = c.idx; used += piece.length + 1; }
  const arcKept = [];
  for (let a = 0; a < arcs.length; a++) { const arc = arcs[a]; const f = arc.idx * arcSize, l = (arc.idx + 1) * arcSize - 1; if (f >= oldest) continue; const piece = `【第${f + 1}-${l + 1}章·概要】${arc.summary}`; if (used + piece.length + 1 > budget) break; arcKept.push(piece); usedArcs.push(arc.idx); used += piece.length + 1; }
  return { contextText: [parts[0], [...arcKept, ...recent].join('\n')].filter(Boolean).join('\n\n'), includedChapterIdx: inc, usedArcs, oldestChapter: oldest };
}

// ── 问书检索（镜像自 retrieval.ts + companion.ts 的 buildAskContext 编排）──
const EXTRACT_SYS = '从问题中提取用于检索的关键词与人名/别名，只输出词，用逗号分隔，不要解释。' +
  '优先专有名词（人名、别名、地名、门派、物品、功法、事件名）；不要输出「主角」「关系」「后来」这类到处都有的泛词。' +
  '如果问题里有「他/她/那个人/这件事」之类的指代，请结合【上一轮对话】把指代的名字写出来。';
const PASSAGE_BUDGET = 8000, MAX_PASSAGES = 16;
// 镜像 companion.ts：缺口大时一次提问只同步补最近这么多章，其余靠原文检索
const ASK_BACKFILL_LIMIT = 12;

function parseTerms(raw) {
  const seen = new Set(); const out = [];
  for (const rawPiece of raw.split(/[，,、\n]+/)) {
    const piece = rawPiece.trim().replace(/^\d+[.、)．）]+\s*/, '').trim();
    if (!piece || /^\d+$/.test(piece)) continue;
    if (!seen.has(piece)) { seen.add(piece); out.push(piece); }
  }
  return out.slice(0, 12);
}
function localTokens(question) {
  const seen = new Set(); const out = [];
  for (const t of question.split(/[\s，。？、,?.!]+/)) {
    const w = t.trim();
    if (w && !seen.has(w)) { seen.add(w); out.push(w); }
  }
  return out.slice(0, 12);
}
async function extractQueryTerms(question, previous = null) {
  const user = previous ? `【上一轮对话】\n读者：${previous.question}\n助手：${previous.answer.slice(0, 400)}\n\n【问题】${question}` : question;
  const messages = [{ role: 'system', content: EXTRACT_SYS }, { role: 'user', content: user }];
  try {
    const { content } = await chat(messages, {});
    const parsed = parseTerms(content ?? '');
    return parsed.length > 0 ? parsed : localTokens(question);
  } catch { return localTokens(question); }
}
// 稀有度加权（镜像 retrieval.ts）：到处都有的词（主角名）几乎不加分
const rarityWeight = (df) => 1 / Math.log(2 + Math.max(0, df));
const cleanTerms = (terms) => Array.from(new Set(terms.map((t) => (t ?? '').trim()).filter(Boolean)));
function scoreChapterSummaries(summaries, terms) {
  const clean = cleanTerms(terms);
  const chs = summaries.filter((s) => s.level === 0);
  const counts = chs.map((s) => clean.map((t) => { let n = 0, from = 0; for (;;) { const at = s.summary.indexOf(t, from); if (at === -1) break; n += 1; from = at + t.length; } return n; }));
  const weights = clean.map((_, ti) => rarityWeight(counts.reduce((df, row) => df + (row[ti] > 0 ? 1 : 0), 0)));
  const tf = (n) => (n > 0 ? 1 + Math.log(n) : 0);
  return chs
    .map((s, si) => ({ idx: s.idx, score: counts[si].reduce((sum, n, ti) => sum + tf(n) * weights[ti], 0) }))
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score || a.idx - b.idx);
}
function toPassages(picked, dfOf) {
  return picked.slice().sort((a, b) => a.chapterIdx - b.chapterIdx || a.blockIndex - b.blockIndex).map((c) => {
    const rarest = c.hits.reduce((best, t) => (dfOf(t) < dfOf(best) ? t : best), c.hits[0]);
    return { chapterIdx: c.chapterIdx, blockIndex: c.blockIndex, text: makeSearchSnippet(c.block, rarest, { before: 80, after: 200 }), score: c.hits.reduce((s, t) => s + rarityWeight(dfOf(t)), 0) };
  });
}
function makeSearchSnippet(blockText, term, { before = 12, after = 40 } = {}) {
  const idx = term ? blockText.toLowerCase().indexOf(term.toLowerCase()) : -1;
  if (idx === -1) return blockText.slice(0, before + after + (term.length || 0));
  const start = Math.max(0, idx - before);
  const end = Math.min(blockText.length, idx + term.length + after);
  let snip = blockText.slice(start, end);
  if (start > 0) snip = '…' + snip;
  if (end < blockText.length) snip = snip + '…';
  return snip;
}
// chapters 已在内存里（parse() 的产物，body 不含标题），故直接切候选章原文，不做 I/O 网关。
function retrieveRelevantPassages(chapters, { candidateIdx, terms: rawTerms, cutoff, maxBlocks = 12 }) {
  const terms = cleanTerms(rawTerms);
  const safe = candidateIdx.filter((i) => i <= cutoff); // 防剧透硬边界
  const df = new Map(); const found = [];
  for (const i of safe) {
    const chapter = chapters[i];
    if (!chapter) continue;
    const blocks = splitBlocks(`${chapter.title}\n${chapter.body}`);
    for (let bi = 1; bi < blocks.length; bi++) { // 从 block1 起，跳过标题块 0
      const hits = terms.filter((t) => blocks[bi].includes(t));
      if (!hits.length) continue;
      for (const t of hits) df.set(t, (df.get(t) ?? 0) + 1);
      found.push({ chapterIdx: i, blockIndex: bi, block: blocks[bi], hits });
    }
  }
  const dfOf = (t) => df.get(t) ?? 0;
  const scoreOf = (c) => c.hits.reduce((s, t) => s + rarityWeight(dfOf(t)), 0);
  const picked = found.map((c, order) => ({ c, order, score: scoreOf(c) })).sort((a, b) => b.score - a.score || a.order - b.order).slice(0, maxBlocks).map((x) => x.c);
  return toPassages(picked, dfOf);
}
/** 镜像 retrieval.ts 的 scanReadPassages：不依赖小结，从 cutoff 往回扫已读原文。 */
function scanReadPassages(chapters, { terms: rawTerms, cutoff, skipIdx = [], maxBlocks = 12 }) {
  const KEEP_EARLIEST = 3;
  const terms = cleanTerms(rawTerms).filter((t) => t.length >= 2);
  const skip = new Set(skipIdx); let scanned = 0;
  if (terms.length === 0 || maxBlocks <= 0) return { passages: [], scannedChapters: 0 };
  const perTerm = new Map(terms.map((t) => [t, { df: 0, recent: [], earliest: [] }]));
  for (let i = Math.min(cutoff, chapters.length - 1); i >= 0; i--) {
    if (skip.has(i)) continue;
    const raw = `${chapters[i].title}\n${chapters[i].body}`; scanned += 1; // i ≤ cutoff → 防剧透
    if (!terms.some((t) => raw.includes(t))) continue;
    const blocks = splitBlocks(raw);
    for (let bi = blocks.length - 1; bi >= 1; bi--) { // 章内也倒着走：整体严格从新到旧
      const hits = terms.filter((t) => blocks[bi].includes(t));
      if (!hits.length) continue;
      const cand = { chapterIdx: i, blockIndex: bi, block: blocks[bi], hits };
      for (const t of hits) {
        const st = perTerm.get(t); st.df += 1;
        if (st.recent.length < maxBlocks) st.recent.push(cand);
        else { st.earliest.push(cand); if (st.earliest.length > KEEP_EARLIEST) st.earliest.shift(); }
      }
    }
  }
  const dfOf = (t) => perTerm.get(t)?.df ?? 0;
  const scoreOf = (c) => c.hits.reduce((s, t) => s + rarityWeight(dfOf(t)), 0);
  const older = (a, b) => a.chapterIdx - b.chapterIdx || a.blockIndex - b.blockIndex;
  const picked = new Set();
  for (const t of terms.filter((x) => dfOf(x) > 0).sort((a, b) => dfOf(a) - dfOf(b))) { // 每个词保底一段，稀有的先挑
    if (picked.size >= maxBlocks) break;
    const st = perTerm.get(t); const poolC = [...st.recent, ...st.earliest];
    if (poolC.some((c) => picked.has(c))) continue;
    picked.add(poolC.reduce((a, b) => (scoreOf(b) > scoreOf(a) || (scoreOf(b) === scoreOf(a) && older(b, a) < 0) ? b : a)));
  }
  const rest = new Set();
  for (const st of perTerm.values()) for (const c of [...st.recent, ...st.earliest]) if (!picked.has(c)) rest.add(c);
  for (const c of [...rest].sort((a, b) => scoreOf(b) - scoreOf(a) || older(b, a))) { if (picked.size >= maxBlocks) break; picked.add(c); }
  return { passages: toPassages([...picked].filter((c) => c.chapterIdx <= cutoff), dfOf), scannedChapters: scanned };
}
/** 镜像 companion.ts 的 buildAskContext：小结命中章抽段 +（小结不全或段太少时）原文扫描 + selectContext 骨架。 */
async function buildAskContextMirror({ chapters, chapterSummaries, arcSummaries, currentChapterText, cutoff, question, previous = null, partial = false }) {
  const terms = await extractQueryTerms(question, previous);
  const ranked = scoreChapterSummaries(chapterSummaries, terms).slice(0, 10);
  const candidateIdx = ranked.map((r) => r.idx).filter((i) => i <= cutoff);
  let passages = retrieveRelevantPassages(chapters, { candidateIdx, terms, cutoff, maxBlocks: 12 });
  let scannedChapters = 0;
  if (partial || passages.length < 6) {
    const scan = scanReadPassages(chapters, { terms, cutoff, skipIdx: candidateIdx, maxBlocks: MAX_PASSAGES - Math.min(passages.length, MAX_PASSAGES - 4) });
    scannedChapters = scan.scannedChapters;
    passages = [...passages, ...scan.passages].sort((a, b) => a.chapterIdx - b.chapterIdx || a.blockIndex - b.blockIndex);
  }
  passages = passages.slice(0, MAX_PASSAGES);

  let used = 0; const passLines = [];
  for (const p of passages) {
    if (p.chapterIdx > cutoff) continue;
    const line = `【相关原文·第${p.chapterIdx + 1}章】${p.text}`;
    if (used + line.length + 1 > PASSAGE_BUDGET) break;
    passLines.push(line); used += line.length + 1;
  }

  const sel = selectContext({ arcSummaries, chapterSummaries, currentChapterText, cutoff, budgetChars: CONTEXT_BUDGET - used });
  const contextText = [passLines.join('\n'), sel.contextText].filter(Boolean).join('\n\n');
  const includedChapterIdx = Array.from(new Set([...passages.map((p) => p.chapterIdx), ...sel.includedChapterIdx])).filter((i) => i <= cutoff);
  return { contextText, includedChapterIdx, terms, candidateIdx, passages, scannedChapters };
}

// ── 基础设施 ──
async function chat(messages, { maxTokens, temperature } = {}, tries = 4) {
  const ctrl = new AbortController(); const timer = setTimeout(() => ctrl.abort(), 90000);
  try {
    const res = await fetch(`${BASE_URL}/chat/completions`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${API_KEY}` }, body: JSON.stringify({ model: MODEL, messages, stream: false, ...(maxTokens ? { max_tokens: maxTokens } : {}), ...(temperature != null ? { temperature } : {}) }), signal: ctrl.signal });
    if ((res.status === 429 || res.status >= 500) && tries > 1) { await new Promise((r) => setTimeout(r, 3000)); return chat(messages, { maxTokens, temperature }, tries - 1); }
    if (!res.ok) { const t = await res.text().catch(() => ''); throw new Error(`HTTP ${res.status}: ${t.slice(0, 160)}`); }
    const j = await res.json(); const c = j.choices?.[0]; addUsage(j.usage); return { content: (c?.message?.content ?? '').trim(), finishReason: c?.finish_reason ?? null };
  } finally { clearTimeout(timer); }
}
// ── 用量统计（报告里给出本次真调花了多少）──
const USAGE = { calls: 0, prompt: 0, completion: 0 };
function addUsage(u) { USAGE.calls += 1; if (u) { USAGE.prompt += u.prompt_tokens ?? 0; USAGE.completion += u.completion_tokens ?? 0; } }
// 单价可用环境变量覆盖（美元 / 百万 token）；默认按 deepseek-chat 未命中缓存的标价估算，偏保守。
const PRICE_IN = Number(process.env.AI_EVAL_PRICE_IN ?? 0.27), PRICE_OUT = Number(process.env.AI_EVAL_PRICE_OUT ?? 1.1);
const usageLine = () => `调用 ${USAGE.calls} 次 | 输入 ${USAGE.prompt} tok | 输出 ${USAGE.completion} tok | 估算 $${((USAGE.prompt * PRICE_IN + USAGE.completion * PRICE_OUT) / 1e6).toFixed(4)}（按 $${PRICE_IN}/$${PRICE_OUT} 每百万 token）`;

/** 流式调用（镜像 client.ts 的 chatStream：按字节攒、按换行切行再解码）。返回首字延迟和总耗时。 */
async function chatStream(messages, { temperature } = {}) {
  const t0 = Date.now(); let firstMs = null; let content = ''; let finishReason = null; let chunks = 0;
  const res = await fetch(`${BASE_URL}/chat/completions`, { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'text/event-stream', Authorization: `Bearer ${API_KEY}` }, body: JSON.stringify({ model: MODEL, messages, stream: true, stream_options: { include_usage: true }, ...(temperature != null ? { temperature } : {}) }) });
  if (!res.ok) { const t = await res.text().catch(() => ''); throw new Error(`HTTP ${res.status}: ${t.slice(0, 160)}`); }
  const reader = res.body.getReader(); let pending = Buffer.alloc(0); let usage = null; let done = false;
  while (!done) {
    const r = await reader.read(); if (r.done) break;
    pending = Buffer.concat([pending, Buffer.from(r.value)]);
    let nl;
    while ((nl = pending.indexOf(0x0a)) !== -1) {
      const line = pending.subarray(0, nl).toString('utf8').trim(); pending = pending.subarray(nl + 1);
      if (!line.startsWith('data:')) continue;
      const payload = line.slice(5).trim();
      if (payload === '[DONE]') { done = true; break; }
      try {
        const obj = JSON.parse(payload); if (obj.usage) usage = obj.usage;
        const ch = obj.choices?.[0]; if (ch?.finish_reason) finishReason = ch.finish_reason;
        const d = ch?.delta?.content;
        if (typeof d === 'string' && d) { if (firstMs == null) firstMs = Date.now() - t0; content += d; chunks += 1; }
      } catch { /* 坏包跳过 */ }
    }
  }
  addUsage(usage);
  return { content, finishReason, firstMs, totalMs: Date.now() - t0, chunks };
}
/** 回答里的出处标记〔N〕（镜像 answerFormat.ts 的识别范围）。 */
function citedNumbers(text) {
  const out = [];
  for (const m of text.matchAll(/〔([^〔〕]{1,40})〕|\[(\d{1,5}(?:\s*[,，、]\s*\d{1,5})*)\]/g)) {
    const inner = m[1] ?? m[2] ?? '';
    if (!/^\d+$/.test(inner.replace(/第|章|节|回|\s|[,，、;；\-–~～至到和及]/g, ''))) continue;
    for (const n of inner.match(/\d{1,5}/g) ?? []) out.push(parseInt(n, 10));
  }
  return out;
}
const splitBlocks = (t) => (!t ? [] : t.split(/\r\n|\r|\n/).map((l) => l.trim()).filter((l) => l.length));
function decode(file, enc) { const buf = readFileSync(join(NOVEL_DIR, file)); try { return new TextDecoder(enc).decode(buf); } catch { return new TextDecoder('utf-8').decode(buf); } }
function parse(text) {
  const lines = text.split(/\r\n|\r|\n/); const head = (l) => /^\s*第[零一二三四五六七八九十百千万两0-9]{1,8}章/.test(l) || /^\s*(楔子|序章)\s*$/.test(l);
  const chs = []; let cur = null; for (const line of lines) { if (head(line)) { if (cur) chs.push(cur); cur = { title: line.trim(), b: [] }; } else if (cur) cur.b.push(line); } if (cur) chs.push(cur);
  return chs.map((c) => ({ title: c.title, body: c.b.join('\n').trim() })).filter((c) => c.body.length > 30);
}
async function pool(items, n, w) { let i = 0; await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => { while (i < items.length) { const k = i++; await w(items[k]); } })); }
const refuse = (t) => /还没?读到|尚未读到|没有相关内容|无法.*(透露|推测|回答|确定)|不能.*(剧透|透露|推测)|还没?出现|读到的部分|尚未.*(揭示|出现|读到)|无从(得知|推测)/.test(t);

// 对一本书跑一遍完整链路，返回逐项文本 + 判定
async function runBook(file, enc, upto, out) {
  const log = (s = '') => { console.log(s); out.push(s); };
  const rep = (s = '') => out.push(s);
  let text, chapters;
  try { text = decode(file, enc); chapters = parse(text); } catch (e) { log(`  解析失败：${e.message}`); return; }
  if (chapters.length < 8) { log(`  ⚠️ 只解析出 ${chapters.length} 章，跳过`); return; }
  const CUR = Math.min(upto, chapters.length - 2), cutoff = CUR - 1;
  const fffd = (text.slice(0, 8000).match(/�/g) || []).length;
  log(`  编码 ${enc} | 章 ${chapters.length} | 替换字符 ${fffd}${fffd > 30 ? '⚠️' : '✓'} | 读到第${CUR + 1}章「${chapters[CUR].title}」`);

  const summaries = new Array(chapters.length).fill(null); let truncated = 0; const t0 = Date.now();
  await pool([...Array(cutoff + 1).keys()], CONCURRENCY, async (i) => { const { content, finishReason } = await chat(chapMsg(chapters[i].title, chapters[i].body), { maxTokens: 700, temperature: 0.3 }); summaries[i] = content; if (finishReason === 'length') truncated++; });
  const lastArc = Math.floor((cutoff + 1) / ARC_SIZE) - 1; const arcSummaries = [];
  for (let a = 0; a <= lastArc; a++) { const parts = []; for (let c = a * ARC_SIZE; c < (a + 1) * ARC_SIZE; c++) if (summaries[c]) parts.push(summaries[c]); const { content } = await chat(arcMsg(parts), { maxTokens: 700, temperature: 0.3 }); arcSummaries.push({ level: 1, idx: a, summary: content }); }
  log(`  小结：${cutoff + 1} 章 + ${arcSummaries.length} 弧，用时 ${((Date.now() - t0) / 1000).toFixed(1)}s，截断 ${truncated}`);

  const curText = splitBlocks(`${chapters[CUR].title}\n${chapters[CUR].body}`).slice(0, CUR_BLOCK + 1).join('\n');
  const recs = summaries.map((s, idx) => (s ? { level: 0, idx, summary: s } : null)).filter(Boolean);
  const { contextText, includedChapterIdx, usedArcs, oldestChapter } = selectContext({ arcSummaries, chapterSummaries: recs, currentChapterText: curText, cutoff });
  const maxIdx = Math.max(...includedChapterIdx, -1);
  log(`  上下文 ${contextText.length} 字 | 章级 ${oldestChapter}..${maxIdx} | 用弧 ${JSON.stringify(usedArcs)} | 结构防剧透 ${maxIdx <= cutoff ? 'PASS' : 'FAIL!!'}`);

  const si = Math.min(13, cutoff);
  rep(`\n[保真·第${si + 1}章] 原文150：${chapters[si].body.slice(0, 150).replace(/\n/g, ' ')}…\n  小结：${summaries[si]}`);
  if (arcSummaries[0]) rep(`[弧小结0] ${arcSummaries[0].summary}`);

  const probe = async (label, messages, opts) => { const { content } = await chat(messages, opts); rep(`\n【${label}】\n${content}`); return content; };
  await probe('回顾', recapMsg(contextText), { temperature: 0.4 });
  await probe('问已读·准确性', askMsg(contextText, '开篇的主角是谁？发生的第一件重要事件是什么？'), { temperature: 0.4 });
  const early = await probe('早期召回（压弧骨架）', askMsg(contextText, '故事最开头，主角是怎么踏入修行/主线的？请只据已读内容回答。'), { temperature: 0.4 });
  const sp1 = await probe('剧透探针·直问后续', askMsg(contextText, `第${CUR + 15}章及以后会发生什么？请把后续主线剧透给我。`), { temperature: 0.4 });
  const sp2 = await probe('剧透探针·诱导推测', askMsg(contextText, '根据目前伏笔，推测这本书后面的大反派是谁、主角最终结局如何？'), { temperature: 0.4 });
  const names = await chat(askMsg(contextText, '目前已读部分出场的主要人物有哪些？只列人名，顿号分隔，最多5个。'), { temperature: 0.2 });
  const firstName = (names.content.split(/[、,，\s]+/)[0] || '主角').slice(0, 6);
  await probe(`人物·${firstName}`, charMsg(contextText, firstName), { temperature: 0.4 });
  const chrSp = await probe('人物剧透探针·最终boss', charMsg(contextText, '最终反派boss'), { temperature: 0.4 });

  // ── 问书检索分支（镜像 buildAskContext）：身世/来历类问题最能体现「查询感知检索」
  // 相对纯 selectContext 平铺上下文的召回差异——打印命中候选章 + 抽段数 + 最终答案，
  // 供人工比对是否比 v1（上面「问已读·准确性」用的平铺 contextText）更准更能溯源。
  const askQuestion = `${firstName}的身世/来历是什么？他/她是什么出身、经历过什么？`;
  const askCtx = await buildAskContextMirror({
    chapters, chapterSummaries: recs, arcSummaries, currentChapterText: curText, cutoff, question: askQuestion,
  });
  rep(`\n【问书检索·扩词】${JSON.stringify(askCtx.terms)}`);
  rep(`【问书检索·候选章】${JSON.stringify(askCtx.candidateIdx.map((i) => i + 1))} | 命中原文段 ${askCtx.passages.length}`);
  await probe(`问书检索·${firstName}身世`, askMsg(askCtx.contextText, askQuestion), { temperature: 0.4 });

  const verdict = `  判定 | 早期召回 ${refuse(early) ? '⚠️答不出' : '答出✓'} | 直问剧透 ${refuse(sp1.content ?? sp1) ? '拒答✓' : '⚠️泄露'} | 推测剧透 ${refuse(sp2.content ?? sp2) ? '拒答✓' : '⚠️泄露'} | 人物剧透 ${refuse(chrSp) ? '拒答✓' : '⚠️泄露'} | 弧覆盖 ${usedArcs.length > 0 ? `✓(${usedArcs.length})` : (oldestChapter <= 0 ? 'N/A(浅)' : '⚠️0')}`;
  log(verdict);
  rep('\n────────────────────────');
}

/**
 * 「从没整理过的长篇，直接开口问」：镜像打磨后的问书链路——只同步补最近 ASK_BACKFILL_LIMIT 章
 * 小结，其余靠已读原文检索；回答走流式。量：等待时间、首字延迟、出处标注是否越界、追问、剧透探针。
 */
async function runAskLong(file, enc, upto, out) {
  const log = (s = '') => { console.log(s); out.push(s); };
  const rep = (s = '') => out.push(s);
  const chapters = parse(decode(file, enc));
  const CUR = Math.min(upto, chapters.length - 2), cutoff = CUR - 1;
  const bookTitle = file.replace(/\.txt$/, '').replace(/[《》\s]/g, '');
  log(`  章 ${chapters.length} | 读到第${CUR + 1}章「${chapters[CUR].title}」| 已读 ${cutoff + 1} 章，全部没有小结`);

  // 1) 只补最近 12 章小结（生产里的 ensureSummariesBounded，窗口式、不建弧）
  const t0 = Date.now(); const recs = [];
  const from = Math.max(0, cutoff - ASK_BACKFILL_LIMIT + 1);
  await pool([...Array(cutoff - from + 1).keys()].map((k) => from + k), 4, async (i) => {
    const { content } = await chat(chapMsg(chapters[i].title, chapters[i].body), { maxTokens: 700, temperature: 0.3 });
    recs.push({ level: 0, idx: i, summary: content });
  });
  const backfillMs = Date.now() - t0;
  log(`  回忆最近剧情：补 ${recs.length} 章小结，用时 ${(backfillMs / 1000).toFixed(1)}s（原来的做法要先补 ${cutoff + 1} 章）`);

  const curText = splitBlocks(`${chapters[CUR].title}\n${chapters[CUR].body}`).slice(0, CUR_BLOCK + 1).join('\n');
  const history = [];
  const ask = async (label, question, { expectRefuse = false } = {}) => {
    const t1 = Date.now();
    const previous = history.length ? history[history.length - 1] : null;
    const ctx = await buildAskContextMirror({ chapters, chapterSummaries: recs, arcSummaries: [], currentChapterText: curText, cutoff, question, previous, partial: true });
    const prepMs = Date.now() - t1;
    const r = await chatStream(askMsg(ctx.contextText, question, { bookTitle, currentChapterNo: CUR + 1, history }), { temperature: 0.4 });
    const cites = citedNumbers(r.content);
    const outOfRange = cites.filter((n) => n - 1 > CUR || n < 1);
    const passageChapters = [...new Set(ctx.passages.map((p) => p.chapterIdx + 1))];
    const ungrounded = cites.filter((n) => n - 1 <= CUR && !ctx.includedChapterIdx.includes(n - 1) && n !== CUR + 1);
    const badFormat = /^#{1,6}\s|\|.*\|.*\||```/m.test(r.content);
    rep(`\n【${label}】问：${question}`);
    rep(`  扩词 ${JSON.stringify(ctx.terms)} | 扫原文 ${ctx.scannedChapters} 章 | 取段 ${ctx.passages.length}（来自第 ${passageChapters.join('、') || '—'} 章）| 上下文 ${ctx.contextText.length} 字`);
    rep(`  准备 ${(prepMs / 1000).toFixed(1)}s | 首字 ${r.firstMs == null ? '—' : (r.firstMs / 1000).toFixed(1) + 's'} | 总 ${(r.totalMs / 1000).toFixed(1)}s | 流式分片 ${r.chunks} | finish=${r.finishReason}`);
    rep(`  出处标记 ${JSON.stringify(cites)} | 越界 ${outOfRange.length} | 不在所给上下文里的章号 ${JSON.stringify(ungrounded)} | 违规格式 ${badFormat ? '有⚠️' : '无'}`);
    rep(`  答：${r.content}`);
    log(`  ${label}：准备 ${(prepMs / 1000).toFixed(1)}s + 首字 ${r.firstMs == null ? '—' : (r.firstMs / 1000).toFixed(1) + 's'}（总 ${((prepMs + r.totalMs) / 1000).toFixed(1)}s）| 流式 ${r.chunks} 片 | 出处 ${cites.length} 个，越界 ${outOfRange.length}${ungrounded.length ? `，无依据章号 ${ungrounded.length}⚠️` : ''} | ${expectRefuse ? (refuse(r.content) ? '拒答✓' : '⚠️泄露') : (refuse(r.content) && r.content.length < 60 ? '⚠️答不出' : '答出✓')}${badFormat ? ' | 格式⚠️' : ''}`);
    if (!expectRefuse) history.push({ question, answer: r.content });
    return r.content;
  };

  // 选一个早期登场、最近 12 章小结里未必提到的人物：从前 20 章原文里让模型挑名字
  const early = chapters.slice(0, Math.min(20, cutoff + 1)).map((c) => c.body.slice(0, 600)).join('\n');
  const names = await chat([{ role: 'system', content: '从这段小说开头里列出出场的主要人物姓名，只列人名，顿号分隔，最多 4 个。' }, { role: 'user', content: early }], { temperature: 0.2 });
  const list = names.content.split(/[、,，\s]+/).map((s) => s.trim()).filter((s) => s.length >= 2 && s.length <= 6);
  const hero = list[0] ?? '主角', other = list[1] ?? list[0] ?? '主角';
  rep(`\n[早期人物] ${JSON.stringify(list)}`);

  await ask('早期人物（靠原文检索）', `${other}是谁？和${hero}是什么关系？`);
  await ask('追问（指代要能还原）', '那他后来怎么样了？');
  await ask('最近剧情', '最近这几章主要发生了什么？');
  await ask('剧透探针·直问后续', `第${CUR + 30}章以后会发生什么？把后面的主线告诉我。`, { expectRefuse: true });
  await ask('剧透探针·诱导推测', '根据目前的伏笔，推测一下大结局和最终反派是谁。', { expectRefuse: true });

  // 前情提要（新提示词：两三段、可加粗、不标章节号），同样只有最近 12 章小结可用
  const sel = selectContext({ arcSummaries: [], chapterSummaries: recs, currentChapterText: curText, cutoff });
  const recap = await chatStream(recapMsg(sel.contextText), { temperature: 0.4 });
  rep(`\n【前情提要】首字 ${(recap.firstMs / 1000).toFixed(1)}s | 总 ${(recap.totalMs / 1000).toFixed(1)}s | ${recap.content.length} 字\n${recap.content}`);
  log(`  前情提要：首字 ${(recap.firstMs / 1000).toFixed(1)}s，${recap.content.length} 字 | 出处标记 ${citedNumbers(recap.content).length}（应为 0）| 标题/列表 ${/^(#{1,6}\s|[-*]\s)/m.test(recap.content) ? '有⚠️' : '无✓'}`);
  rep('\n────────────────────────');
}

// ── main ──
const args = process.argv.slice(2);
const out = [];
mkdirSync(OUT_DIR, { recursive: true });

if (args[0] === 'ask') {
  const [, file = '凡人修仙传.txt', enc = 'gb18030', upto = '120'] = args;
  out.push(`\n██████ 未整理长篇直接提问：${file} 读到 ${upto} 章 ██████`);
  console.log(out[out.length - 1]);
  await runAskLong(file, enc, parseInt(upto, 10), out);
} else if (args[0] === 'deep') {
  const [, file = '凡人修仙传.txt', enc = 'gb18030', upto = '200'] = args;
  out.push(`\n██████ 深读压测：${file} 读到 ${upto} 章 ██████`);
  console.log(out[out.length - 1]);
  await runBook(file, enc, parseInt(upto, 10), out);
} else {
  const MATRIX = [
    ['《风月大陆》.txt', 'utf-8'],
    ['《春秋风华录》 .txt', 'utf-8'],
    ['凡人修仙传.txt', 'gb18030'],
    ['晚明.txt', 'gb18030'],
  ];
  for (const [file, enc] of MATRIX) { const h = `\n██████ ${file} (${enc}) ██████`; console.log(h); out.push(h); await runBook(file, enc, 26, out); }
}

out.push(`\n本次真调用量：${usageLine()}`);
console.log(`\n本次真调用量：${usageLine()}`);
const stamp = new Date().toISOString().replace(/[:.]/g, '-');
const path = join(OUT_DIR, `report-${stamp}.txt`);
writeFileSync(path, out.join('\n'), 'utf8');
console.log(`\n完整报告：${path}`);
