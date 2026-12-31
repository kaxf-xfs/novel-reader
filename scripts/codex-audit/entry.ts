/**
 * 图鉴离线重跑的主体（由 run.mjs 打包后执行）。直接调 src/lib/ai 的生产代码，
 * 调模型的参数照 ReaderScreen.tsx 里那三个适配器（aiChat / codexChat / polishChat）。
 */
import { existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import { AiError, chatComplete, type ChatMessage, type ChatResult } from '../../src/lib/ai/client';
import { codexForCutoff, type Codex } from '../../src/lib/ai/codex';
import { rankCharacters } from '../../src/lib/ai/codexRank';
import { buildGroupedRoster } from '../../src/lib/ai/codexRelations';
import type { AiConfig } from '../../src/lib/ai/config';
import { DEFAULT_AI_CONFIG } from '../../src/lib/ai/config';
import { extractCodex, type CodexBlock, type CodexBlockResult, type DirectionFixed, type DirectionOptions } from '../../src/lib/ai/codexExtract';
import { mergeCodex } from '../../src/lib/ai/codexMerge';
import { ensureCodex, rosterFrom } from '../../src/lib/ai/ensureCodex';
import { nameForms } from '../../src/lib/ai/kinEvidence';
import { kinClass, kinTerm } from '../../src/lib/ai/kinTerm';
import { DIRECTED_KINDS, rankDirection } from '../../src/lib/ai/rankDirection';
import { ensureSummaries } from '../../src/lib/ai/summarize';
import { summaryBackground } from '../../src/lib/ai/summaryBackground';
import { decodeToUtf8, detectEncoding } from '../../src/lib/encoding';
import { buildChapterIndex } from '../../src/lib/import/buildIndex';
import type { FileGateway } from '../../src/lib/import/importBook';
import type { BookRecord, BookRepository, ChapterRecord, CodexRecord, SummaryRecord } from '../../src/lib/import/repository';
import { codexNotes } from '../../src/lib/roleplay/codexNotes';

const KEY_FILE = process.env.DEEPSEEK_KEY_FILE ?? 'D:/Games/API_KEY.txt';

function arg(argv: string[], name: string, fallback?: string): string {
  const i = argv.indexOf(`--${name}`);
  if (i >= 0 && argv[i + 1]) return argv[i + 1];
  if (fallback !== undefined) return fallback;
  throw new Error(`缺参数 --${name}`);
}

function loadBook(file: string): { book: BookRecord; chapters: ChapterRecord[]; fs: FileGateway; text: string } {
  const bytes = new Uint8Array(readFileSync(file));
  const det = detectEncoding(bytes);
  const text = decodeToUtf8(bytes, det.encoding);
  const utf8 = Buffer.from(text, 'utf8');
  const index = buildChapterIndex(text);
  const bookId = 'audit-book';
  const chapters: ChapterRecord[] = index.entries.map((e, i) => ({
    bookId, index: i, title: e.title, level: e.level, byteStart: e.byteStart, byteEnd: e.byteEnd,
  }));
  const book: BookRecord = {
    id: bookId, title: path.basename(file).replace(/\.txt$/i, ''), originalName: path.basename(file), encoding: det.encoding,
    sizeBytes: utf8.length, importedAt: 0, coverColor: '#888888', strategy: index.strategy, normalizedPath: 'mem://book',
  };
  const fs: FileGateway = {
    async readBytes() { return new Uint8Array(utf8); },
    async writeNormalized() { return 'mem://book'; },
    async readRange(_uri, start, end) { return new Uint8Array(utf8.subarray(start, end)); },
  };
  return { book, chapters, fs, text };
}

function loadKey(): string {
  const lines = readFileSync(KEY_FILE, 'utf8').split(/\r?\n/);
  const line = lines.find((l) => /^\s*deepseek\(latest\)/i.test(l)) ?? lines.find((l) => /deepseek/i.test(l)) ?? '';
  const key = (line.includes(':') ? line.slice(line.indexOf(':') + 1) : line).trim();
  if (!key.startsWith('sk-')) throw new Error('没能从 key 文件里取到 sk- 开头的 key');
  return key;
}

function writeJson(file: string, data: unknown): void {
  const tmp = `${file}.tmp`;
  writeFileSync(tmp, JSON.stringify(data, null, 1));
  renameSync(tmp, file);
}

/** 只实现图鉴流水线用到的那几个方法；章小结落盘，断了可以接着跑。 */
function diskRepo(dir: string): BookRepository & { flush(): void } {
  const sumFile = path.join(dir, 'summaries.json');
  const codexFile = path.join(dir, 'codex-record.json');
  const summaries: SummaryRecord[] = existsSync(sumFile) ? (JSON.parse(readFileSync(sumFile, 'utf8')) as SummaryRecord[]) : [];
  let codex: CodexRecord | null = existsSync(codexFile) ? (JSON.parse(readFileSync(codexFile, 'utf8')) as CodexRecord) : null;
  let dirty = 0;
  const flush = () => { writeJson(sumFile, [...summaries].sort((a, b) => a.level - b.level || a.idx - b.idx)); dirty = 0; };
  const no = () => { throw new Error('diskRepo: 没实现'); };
  const repo = {
    flush,
    async putSummary(s: SummaryRecord) {
      const i = summaries.findIndex((x) => x.level === s.level && x.idx === s.idx);
      if (i >= 0) summaries[i] = s; else summaries.push(s);
      if (++dirty >= 10) flush();
    },
    async getSummary(_b: string, level: 0 | 1, idx: number) { return summaries.find((x) => x.level === level && x.idx === idx) ?? null; },
    async listSummaries(_b: string, level: 0 | 1, upto: number) {
      return summaries.filter((x) => x.level === level && x.idx <= upto).sort((a, b) => a.idx - b.idx);
    },
    async putCodex(r: CodexRecord) { codex = r; writeJson(codexFile, r); },
    async getCodex() { return codex; },
    addBook: no, addChapters: no, listBooks: no, getChapters: no, deleteBook: no, updateBookTitle: no, saveProgress: no,
    getProgress: no, addBookmark: no, listBookmarks: no, deleteBookmark: no, addSession: no, listSessions: no,
  };
  return repo as unknown as BookRepository & { flush(): void };
}

interface Usage { label: string; model: string; hit: number; miss: number; out: number; usd: number; ms: number }
// 美元 / 百万 token（DeepSeek 官网价，同 scripts/roleplay-eval）。deepseek-chat 按 flash 档算。
const PRICE = { hit: 0.0028, miss: 0.14, out: 0.28 };

function meteredFetch(log: Usage[], labelRef: { current: string }): typeof fetch {
  const f = async (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
    const label = labelRef.current;
    const started = Date.now();
    let res: Response | null = null;
    // 429 / 5xx 退避重试（生产里没有重试；这里只为了一次长跑不被偶发限流打断，不改请求内容）。
    for (let attempt = 0; attempt < 4; attempt++) {
      res = await fetch(input, init);
      if (res.status !== 429 && res.status < 500) break;
      await new Promise((r) => setTimeout(r, 1500 * (attempt + 1)));
    }
    if (!res || !res.ok) return res as Response;
    const text = await res.text();
    try {
      const o = JSON.parse(text) as { model?: string; usage?: Record<string, number> };
      const u = o.usage;
      if (u) {
        const hit = u.prompt_cache_hit_tokens ?? 0;
        const miss = u.prompt_cache_miss_tokens ?? (u.prompt_tokens ?? 0) - hit;
        const out = u.completion_tokens ?? 0;
        log.push({ label, model: o.model ?? '', hit, miss, out, usd: (hit * PRICE.hit + miss * PRICE.miss + out * PRICE.out) / 1e6, ms: Date.now() - started });
      }
    } catch { /* 不是 JSON，照原样交回去 */ }
    return new Response(text, { status: res.status, statusText: res.statusText, headers: res.headers });
  };
  return f as typeof fetch;
}

interface CallError { label: string; kind: string; ms: number }

/** 线上没有这层重试（超时 / 断网直接报给用户）；这里只为长跑不被偶发故障打断。每次失败都记下来，报告里要数。 */
async function withRetry<T>(fn: () => Promise<T>, onError?: (kind: string, ms: number) => void): Promise<T> {
  let last: unknown;
  for (let i = 0; i < 3; i++) {
    const started = Date.now();
    try { return await fn(); } catch (e) {
      last = e;
      if (e instanceof AiError) onError?.(e.kind, Date.now() - started);
      if (!(e instanceof AiError) || !['timeout', 'network', 'empty-response', 'bad-response'].includes(e.kind)) throw e;
    }
  }
  throw last;
}

interface TracedCall { kind: string; messages: ChatMessage[]; content: string; finishReason: string | null; out?: number; ms?: number }

function readJson<T>(file: string, fallback: T): T {
  return existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) as T) : fallback;
}

/**
 * 单实例锁：输出目录里放一个 build.pid。里面记的进程还活着就拒绝启动——同一个目录两个 build 一起跑，
 * 各记各的账、后写的盖掉先写的，钱花两份（第二轮实跑多花的 $0.05 就是这么来的）。返回释放函数。
 */
function acquireBuildLock(outDir: string): () => void {
  const file = path.join(outDir, 'build.pid');
  if (existsSync(file)) {
    const pid = Number(readFileSync(file, 'utf8').trim());
    let alive = false;
    if (Number.isInteger(pid) && pid > 0 && pid !== process.pid) {
      // 信号 0 只探测不发信号；EPERM 也说明进程在（只是没权限）
      try { process.kill(pid, 0); alive = true; } catch (e) { alive = (e as NodeJS.ErrnoException).code === 'EPERM'; }
    }
    if (alive) throw new Error(`这个输出目录已经有一个 build 在跑（pid ${pid}，见 ${file}）。日志停住不等于进程死了；确认它真的没了再删掉 build.pid 重来。`);
  }
  writeFileSync(file, String(process.pid));
  return () => {
    try { if (readFileSync(file, 'utf8').trim() === String(process.pid)) unlinkSync(file); } catch { /* 已经没了 */ }
  };
}

/** 一个目录的 usage.json 里记的累计花费（美元）；没有就是 0。 */
function usdOnDisk(dir: string): number {
  try { return Number(readJson<{ usd?: number }>(path.join(dir, 'usage.json'), {}).usd) || 0; } catch { return 0; }
}

/**
 * 照线上「重建图鉴」那条路跑：直接调 ensureCodex（autoOn），由它按批（40 章）先备小结
 *（带前面几批整理出的人物背景）再抽取，最后润色。新目录里没有旧图鉴 → strict，等价于 forceRebuild。
 * 三个适配器的参数照 ReaderScreen.tsx（小结 1600、抽取 16000、润色 2000；超时都是 chatComplete 默认的 60 秒）。
 * `--prewarm 1`：先一口气把章小结做完（不带人物背景，旧流程），只在要对比「有没有背景」时用。
 */
async function build(argv: string[]): Promise<void> {
  const file = arg(argv, 'book');
  const n = Number(arg(argv, 'chapters'));
  const outDir = arg(argv, 'out');
  const prewarm = arg(argv, 'prewarm', '0') === '1';
  const sumConcurrency = Number(arg(argv, 'sum-concurrency', '10'));
  mkdirSync(outDir, { recursive: true });
  const releaseLock = acquireBuildLock(outDir);
  try {
    await buildLocked(argv, file, n, outDir, prewarm, sumConcurrency);
  } finally {
    releaseLock();
  }
}

async function buildLocked(argv: string[], file: string, n: number, outDir: string, prewarm: boolean, sumConcurrency: number): Promise<void> {
  const { book, chapters, fs } = loadBook(file);
  const cutoff = Math.min(n, chapters.length) - 1;
  console.log(`书：${book.title}｜编码 ${book.encoding}｜索引 ${chapters.length} 章｜跑 0..${cutoff}（到「${chapters[cutoff].title}」）`);

  const config: AiConfig = { ...DEFAULT_AI_CONFIG, apiKey: loadKey(), enabled: true, consentAt: 1, autoSummarize: true };
  // 断了重跑时接着记账（usage-log.json / codex-calls.json 都是累加的）。
  const usageFile = path.join(outDir, 'usage-log.json');
  const callsFile = path.join(outDir, 'codex-calls.json');
  const prior = readJson<{ usage: Usage[]; errors: CallError[]; wallSeconds: number }>(usageFile, { usage: [], errors: [], wallSeconds: 0 });
  const usage: Usage[] = prior.usage;
  const errors: CallError[] = prior.errors;
  const calls: TracedCall[] = readJson<TracedCall[]>(callsFile, []);
  const repo = diskRepo(outDir);

  // 停线：每次请求前把账加一遍——这个目录 usage.json 里的累计（和内存里的取大的，防着别的进程也往里记过）
  // 加上 --budget-dirs 点名的别的目录（同一轮实验的几本书共用一条停线）。到了 --max-usd 就停，不再发请求。
  const maxUsd = Number(arg(argv, 'max-usd', '0.3'));
  const budgetDirs = arg(argv, 'budget-dirs', '').split(',').map((d) => d.trim()).filter((d) => d && path.resolve(d) !== path.resolve(outDir));
  const spent = () => Math.max(usage.reduce((s, u) => s + u.usd, 0), usdOnDisk(outDir)) + budgetDirs.reduce((s, d) => s + usdOnDisk(d), 0);
  const checkBudget = () => {
    const now = spent();
    if (now >= maxUsd) throw new Error(`花费到停线了（累计 $${now.toFixed(4)} ≥ --max-usd ${maxUsd}${budgetDirs.length ? `，含 ${budgetDirs.length} 个共用停线的目录` : ''}），停`);
  };
  const metered = (label: string) => {
    checkBudget();
    const local: Usage[] = [];
    const f = meteredFetch(local, { current: label });
    return { f, take: () => { usage.push(...local); return local[local.length - 1]; } };
  };
  // --skip-empty 1：某一章的小结连着 3 次「没有给出正文」（实测是服务商的内容审核把露骨章节挡了）时，
  // 不让整本停在这里：写一句占位小结接着跑，挡掉的章记进 skipped-summaries.json。线上没有这一层，会停在这一章。
  const skipEmpty = arg(argv, 'skip-empty', '0') === '1';
  const skippedFile = path.join(outDir, 'skipped-summaries.json');
  const skipped: { head: string; detail: string }[] = readJson(skippedFile, []);
  const summarizeChat = async (messages: ChatMessage[], sig?: AbortSignal) => {
    const m = metered('summarize');
    try {
      return (await withRetry(() => chatComplete({ config, messages, signal: sig, maxTokens: 1600, temperature: 0.3, fetchImpl: m.f }), (kind, ms) => errors.push({ label: 'summarize', kind, ms }))).content;
    } catch (e) {
      if (!skipEmpty || !(e instanceof AiError) || e.kind !== 'empty-response') throw e;
      skipped.push({ head: [...(messages[messages.length - 1]?.content ?? '')].slice(0, 60).join(''), detail: e.detail ?? '' });
      writeJson(skippedFile, skipped);
      return '- （这一章的小结没做出来：模型没有给出正文。）';
    } finally { m.take(); }
  };
  const traced = (kind: string, maxTokens: number, temperature: number) => async (messages: ChatMessage[], sig?: AbortSignal): Promise<ChatResult> => {
    const m = metered(kind);
    let taken = false;
    try {
      const r = await withRetry(() => chatComplete({ config, messages, signal: sig, maxTokens, temperature, responseFormat: 'json_object', fetchImpl: m.f }), (k, ms) => errors.push({ label: kind, kind: k, ms }));
      const u = m.take();
      taken = true;
      calls.push({ kind, messages, content: r.content, finishReason: r.finishReason, out: u?.out, ms: u?.ms });
      return r;
    } catch (e) {
      if (!skipEmpty || !(e instanceof AiError) || e.kind !== 'empty-response') throw e;
      // 抽取也会被挡（小结里带着露骨内容）：当成「截断」交回去，让生产代码把这一块对半拆开再试，
      // 拆到一章还不行的进 missedIdx。润色被挡就当这一批没润色。
      skipped.push({ head: `[${kind}] ${[...(messages[messages.length - 1]?.content ?? '')].slice(0, 60).join('')}`, detail: e.detail ?? '' });
      writeJson(skippedFile, skipped);
      return kind === 'extract' ? { content: '', finishReason: 'length' } : { content: '{}', finishReason: 'stop' };
    } finally { if (!taken) m.take(); }
  };

  const t0 = Date.now();
  const total =() => usage.reduce((s, u) => s + u.usd, 0);
  const save = () => {
    repo.flush();
    const wallSeconds = prior.wallSeconds + Math.round((Date.now() - t0) / 1000);
    writeJson(usageFile, { usage, errors, wallSeconds });
    writeJson(callsFile, calls);
    writeJson(path.join(outDir, 'usage.json'), {
      usd: total(),
      calls: usage.length,
      byLabel: Object.fromEntries(['summarize', 'extract', 'polish'].map((l) => {
        const us = usage.filter((u) => u.label === l);
        return [l, { calls: us.length, hit: us.reduce((s, u) => s + u.hit, 0), miss: us.reduce((s, u) => s + u.miss, 0), out: us.reduce((s, u) => s + u.out, 0),
          maxOut: Math.max(0, ...us.map((u) => u.out)), maxMs: Math.max(0, ...us.map((u) => u.ms)), usd: us.reduce((s, u) => s + u.usd, 0) }];
      })),
      errors: Object.fromEntries([...new Set(errors.map((e) => `${e.label}:${e.kind}`))].map((k) => [k, errors.filter((e) => `${e.label}:${e.kind}` === k).length])),
      models: [...new Set(usage.map((u) => u.model))],
      wallSeconds,
    });
  };

  try {
    if (prewarm) {
      let lastPrint = 0;
      await ensureSummaries(
        { chat: summarizeChat, fs, repo },
        { book, chapters, cutoff, model: config.model, upgradeStale: false, concurrency: sumConcurrency,
          onProgress: (d, t) => { if (Date.now() - lastPrint > 15000 || d === t) { lastPrint = Date.now(); console.log(`  章小结 ${d}/${t}`); } } },
      );
      save();
      console.log(`章小结预热完成，用时 ${Math.round((Date.now() - t0) / 1000)}s，累计 $${total().toFixed(4)}`);
    }

    let lastPrint = 0;
    const res = await ensureCodex(
      { chat: traced('extract', 16000, 0.2), polishChat: traced('polish', 2000, 0.3), summarizeChat, fs, repo },
      { book, chapters, cutoff, model: config.model, autoOn: true,
        onCheckpoint: (upto) => { save(); console.log(`  已存到第 ${upto} 章｜$${total().toFixed(4)}｜${Math.round((Date.now() - t0) / 1000)}s`); },
        onProgress: (d, t, phase, ch) => {
          if (phase === 'summarize' && Date.now() - lastPrint < 20000 && d !== t) return;
          if (phase !== 'summarize' && d !== t && d % 5 !== 0) return;
          lastPrint = Date.now();
          console.log(`  ${phase} ${d}/${t}${ch ? `（章 ${ch.done}/${ch.total}）` : ''}`);
        } },
    );
    writeJson(path.join(outDir, 'codex.json'), res.codex);
    writeJson(path.join(outDir, 'chapters.json'), chapters.slice(0, cutoff + 1).map((c) => ({ index: c.index, title: c.title })));
    console.log(`图鉴完成：人物 ${res.codex.characters.length}｜设定 ${res.codex.terms.length}｜关系 ${res.codex.relations.length}｜覆盖到 ${res.coveredUptoIdx}｜漏章 ${JSON.stringify(res.codex.missedIdx ?? [])}`);
  } finally {
    save();
    console.log(`累计 $${total().toFixed(4)}，${usage.length} 次调用，${Math.round((Date.now() - t0) / 1000)}s，失败重试 ${errors.length} 次`);
  }
}

function toc(argv: string[]): void {
  const { book, chapters, text } = loadBook(arg(argv, 'book'));
  console.log(`${book.title}｜${book.encoding}｜${text.length} 字｜${chapters.length} 章`);
  const every = Number(arg(argv, 'every', '25'));
  chapters.forEach((c, i) => { if (i < 5 || i % every === 0 || i === chapters.length - 1) console.log(`${i}\t${c.byteEnd - c.byteStart}B\t${c.title}`); });
}

/** 图鉴 → 人能读的文本：人物（按重要度）、设定、关系、界面分组、入戏笔记。全部走生产函数。 */
function inspect(argv: string[]): void {
  const outDir = arg(argv, 'out');
  const raw = JSON.parse(readFileSync(path.join(outDir, 'codex.json'), 'utf8')) as Codex;
  const cutoff = Number(arg(argv, 'cutoff', '999999'));
  const codex = codexForCutoff(raw, cutoff);
  const L: string[] = [];
  const ranked = rankCharacters(codex.characters, codex.relations);
  L.push(`# 人物 ${codex.characters.length}（按重要度）`);
  ranked.forEach((c, i) => {
    L.push(`\n## ${i + 1}. ${c.name}（首见 ≤${c.firstChapterIdx}）`);
    if (c.aliases.length) L.push(`别名：${c.aliases.map((a) => `${a.text}@${a.idx}`).join('、')}`);
    if (c.groups.length) L.push(`所属：${c.groups.map((g) => `${g.name}@${g.idx}`).join('、')}`);
    if (c.identity.length) L.push(`身份：${c.identity.map((a) => `${a.text}@${a.idx}`).join('；')}`);
    if (c.origin?.length) L.push(`身世：${c.origin.map((a) => `${a.text}@${a.idx}`).join('；')}`);
    if (c.bio?.length) L.push(`简介：${c.bio[0].text}`);
    if (c.events?.length) L.push(`经历(${c.events.length})：${c.events.map((a) => `${a.text}@${a.idx}`).join('；')}`);
  });
  L.push(`\n# 设定 ${codex.terms.length}`);
  for (const t of codex.terms) L.push(`- [${t.category}] ${t.name}（≤${t.firstChapterIdx}）：${t.gloss?.[0]?.text ?? t.def[0]?.text ?? ''}`);
  L.push(`\n# 关系 ${codex.relations.length}（原始；过滤掉了两头不在人物表里的 ${raw.relations.length - codex.relations.length} 条）`);
  for (const r of codex.relations) L.push(`- ${r.from} → ${r.to}：${r.kind} @${r.idx}`);
  const names = new Set(raw.characters.map((c) => c.name));
  const dangling = raw.relations.filter((r) => !names.has(r.from) || !names.has(r.to));
  if (dangling.length) { L.push(`\n# 悬空关系 ${dangling.length}`); for (const r of dangling) L.push(`- ${r.from} → ${r.to}：${r.kind} @${r.idx}`); }
  L.push('\n# 界面分组（buildGroupedRoster）');
  for (const s of buildGroupedRoster(codex.characters, codex.relations)) {
    L.push(`\n## ${s.group}（${s.nodes.length}）`);
    for (const nd of s.nodes) L.push(`${'  '.repeat(nd.depth)}- ${nd.name}${nd.chips.length ? '  [' + nd.chips.map((c) => `${c.otherName}:${c.kind}`).join(' ') + ']' : ''}`);
  }
  L.push('\n# 入戏笔记（codexNotes，前 12 人）');
  for (const c of ranked.slice(0, 12)) L.push(`\n## ${c.name}\n${codexNotes(codex, c.name) ?? '（无）'}`);
  const file = path.join(outDir, 'codex-readable.md');
  writeFileSync(file, L.join('\n'));
  console.log(`写了 ${file}（${L.length} 行）`);
}

/** 把前 N 章按生产的章节索引导成一个 UTF-8 文本（每章前一行 `@@@ <序号> <章名>`），对照原文核实时用来检索。 */
async function dump(argv: string[]): Promise<void> {
  const { chapters, fs } = loadBook(arg(argv, 'book'));
  const n = Math.min(Number(arg(argv, 'chapters')), chapters.length);
  const parts: string[] = [];
  for (let i = 0; i < n; i++) {
    const bytes = await fs.readRange('mem://book', chapters[i].byteStart, chapters[i].byteEnd);
    parts.push(`@@@ ${i} ${chapters[i].title}\n${Buffer.from(bytes).toString('utf8')}`);
  }
  const file = arg(argv, 'to');
  writeFileSync(file, parts.join('\n'));
  console.log(`写了 ${file}（${n} 章）`);
}

// ── 改法对比实验（不改 src）：用基线已有的章小结，只重跑「抽取 → 合并」 ─────────────────────
// A：只把抽取的输出上限从 1600 提到 8000（别的一字不动）。
// B：A + 在抽取提示词后面加「人物 / 别名 / 关系」的约束 + 抽取结果进合并前做一遍机械清洗。
//    提示词和清洗都在 chat 包装里做（改请求、改写模型返回的 JSON），ensureCodex / mergeCodex 仍是生产代码。

export const REL_KINDS = ['亲属', '夫妻', '恋人', '师徒', '主仆', '上下级', '同门', '同伴', '朋友', '盟友', '敌对', '竞争', '交易'];

const VARIANT_B_RULES =
  '\n\n补充要求（优先于上面的说明）：\n' +
  '1. characters 只收人：有名字的人，或没有名字、但在这批里反复出场、有固定叫法的要紧角色。组织、动物、器物、系统提示这类不是人的东西不进 characters；只露一面的路人不收。\n' +
  '2. 已知名册里有这个人，name 就照名册里的写法原样写，不要换成全名或别的称呼。\n' +
  '3. aliases 只收这个人专有的叫法：全名、小名、绰号、封号、化名。不收：辈分和亲属称呼（师兄、老师、哥哥、夫君、三叔）、职位（门主、长老）、代词和泛称（我、主角、少女、老者）、外貌描写（白发少女）、别人的名字。' +
  '两个人是不是同一个人拿不准时，当成两个人，不要互相写进 aliases。\n' +
  `4. relations 只记到这批结束时还成立的、持续的关系，不记一次性的举动（交谈、行礼、送东西、切磋一场）。kind 只能从这些词里选一个：${REL_KINDS.join('、')}。` +
  '每条再带一个 "note"（12 字以内，说清具体是什么，如「父子」「表面师徒，暗中利用」）。' +
  '方向：师徒是师→徒，亲属是长→幼，主仆是主→仆，上下级是上→下，其余随意。同一对人在这批里关系变了，只写最后的样子。' +
  '「敌对」只用在原文明写了一方要害另一方、或两方是敌对阵营的时候；比试、口角、一时误会不算。每批 relations 不超过 30 条。\n' +
  '5. 每个人的 events 不超过 6 条，只记要紧的。';

const GENERIC_ALIAS = /^(我|他|她|你|主角|叙述者|穿越者|少年|少女|男子|女子|青年|老者|老人|小孩|孩子|姑娘|公子|小姐|夫人|老爷|少爷|大人|前辈|道友|小友|兄弟|朋友|同伴|妻子|丈夫|夫君|娘子|父亲|母亲|爹|娘|爸爸|妈妈|儿子|女儿|哥哥|姐姐|弟弟|妹妹|兄长|大哥|二哥|三哥|大姐|小妹|叔父|叔叔|伯父|舅舅|师父|师傅|师尊|老师|徒弟|弟子|师兄|师弟|师姐|师妹|师叔|师伯|师侄|门主|帮主|掌门|长老|堂主|国王|王子|公主|队长|首领|老大|神|主人|仆人|女仆|管家|.)$/;

/** 名册文本 → 「名字或别名 → 名册里的条目名」。 */
function parseRoster(system: string): Map<string, string> {
  const owner = new Map<string, string>();
  for (const line of system.split('\n')) {
    const m = /^- (.+?)(?:（别名：(.+)）)?$/.exec(line);
    if (!m) continue;
    owner.set(m[1], m[1]);
    for (const a of (m[2] ?? '').split('、')) if (a && !owner.has(a)) owner.set(a, m[1]);
  }
  return owner;
}

/** 抽取结果进合并前的机械清洗：泛称别名、撞到别人名字的别名、不在词表里的关系、自己对自己的关系。 */
function cleanExtraction(content: string, system: string, stats: Record<string, number>): string {
  let o: { characters?: Record<string, unknown>[]; relations?: Record<string, unknown>[] };
  try { o = JSON.parse(content); } catch { return content; }
  const bump = (k: string) => { stats[k] = (stats[k] ?? 0) + 1; };
  const owner = parseRoster(system);
  const batchNames = new Set((o.characters ?? []).map((c) => String(c.name ?? '').trim()));
  for (const c of o.characters ?? []) {
    const name = String(c.name ?? '').trim();
    const self = owner.get(name) ?? name;
    const kept: string[] = [];
    for (const a of Array.isArray(c.aliases) ? (c.aliases as unknown[]) : []) {
      if (typeof a !== 'string') continue;
      const t = a.trim();
      if (!t || t === name) continue;
      if (GENERIC_ALIAS.test(t)) { bump('aliasGeneric'); continue; }
      const other = owner.get(t);
      if ((other && other !== self) || batchNames.has(t)) { bump('aliasClash'); continue; }
      kept.push(t);
    }
    c.aliases = kept;
  }
  const rels: Record<string, unknown>[] = [];
  for (const r of o.relations ?? []) {
    const kind = String(r.kind ?? '').trim();
    if (!REL_KINDS.includes(kind)) { bump('relBadKind'); continue; }
    if (String(r.from ?? '').trim() === String(r.to ?? '').trim()) { bump('relSelf'); continue; }
    const note = typeof r.note === 'string' && r.note.trim() && r.note.trim() !== kind ? `（${r.note.trim()}）` : '';
    rels.push({ from: r.from, to: r.to, kind: kind + note });
  }
  o.relations = rels;
  return JSON.stringify(o);
}

async function variant(argv: string[]): Promise<void> {
  const which = arg(argv, 'variant');
  const from = arg(argv, 'from');
  const outDir = arg(argv, 'out');
  const n = Number(arg(argv, 'chapters'));
  mkdirSync(outDir, { recursive: true });
  writeFileSync(path.join(outDir, 'summaries.json'), readFileSync(path.join(from, 'summaries.json')));
  const { book, chapters, fs } = loadBook(arg(argv, 'book'));
  const cutoff = Math.min(n, chapters.length) - 1;
  const config: AiConfig = { ...DEFAULT_AI_CONFIG, apiKey: loadKey(), enabled: true, consentAt: 1 };
  const usage: Usage[] = [];
  const fetchImpl = meteredFetch(usage, { current: 'codex' });
  const repo = diskRepo(outDir);
  const calls: { kind: string; messages: ChatMessage[]; content: string; finishReason: string | null }[] = [];
  const stats: Record<string, number> = {};
  const chat = async (messages: ChatMessage[], sig?: AbortSignal): Promise<ChatResult> => {
    const msgs = which === 'B'
      ? messages.map((m, i) => (i === 0 ? { ...m, content: m.content.replace(/\n\n(已知人物名册|暂无已知人物名册)/, `${VARIANT_B_RULES}\n\n$1`) } : m))
      : messages;
    if (which === 'B' && !msgs[0].content.includes('补充要求')) throw new Error('提示词没换上');
    const r = await withRetry(() => chatComplete({ config, messages: msgs, signal: sig, maxTokens: 8000, temperature: 0.2, responseFormat: 'json_object', fetchImpl, timeoutMs: 240_000 }));
    calls.push({ kind: 'extract', messages: msgs, content: r.content, finishReason: r.finishReason });
    return which === 'B' && r.finishReason !== 'length' ? { ...r, content: cleanExtraction(r.content, msgs[0].content, stats) } : r;
  };
  const noPolish = async (): Promise<ChatResult> => ({ content: '{}', finishReason: 'stop' });
  const t0 = Date.now();
  const res = await ensureCodex(
    { chat, polishChat: noPolish, summarizeChat: async () => { throw new Error('不该补小结'); }, fs, repo },
    { book, chapters, cutoff, model: config.model, autoOn: false, onProgress: (d, t, phase) => { if (phase === 'extract' && (d === t || d % 5 === 0)) console.log(`  ${phase} ${d}/${t}`); } },
  );
  writeJson(path.join(outDir, 'codex.json'), res.codex);
  writeJson(path.join(outDir, 'codex-calls.json'), calls);
  const usd = usage.reduce((s, u) => s + u.usd, 0);
  const truncated = calls.filter((c) => c.finishReason === 'length').length;
  const wall = Math.round((Date.now() - t0) / 1000);
  writeJson(path.join(outDir, 'usage.json'), { usd, calls: usage.length, out: usage.reduce((s, u) => s + u.out, 0), truncated, wallSeconds: wall, cleanStats: stats });
  console.log(`变体 ${which}：人物 ${res.codex.characters.length}｜设定 ${res.codex.terms.length}｜关系 ${res.codex.relations.length}｜调用 ${usage.length}（截断 ${truncated}）｜$${usd.toFixed(4)}｜${wall}s｜清洗 ${JSON.stringify(stats)}`);
}

// ── C：B + 合并规则原型 ────────────────────────────────────────────────────────
// 生产 mergeCodex 的认人规则是「名字或任何一个别名撞上就算同一个人，取人物表里第一个撞上的」。
// 原型在每块结果进 mergeCodex 之前先把它「对好号」：
//   1. 先按名字精确相等找人；2. 再看这个名字是不是恰好一个人的别名；3. 再看它的别名里有没有恰好一个人的名字；都没有就是新人。
//      不做「别名对别名」。
//   2. 别名只留安全的：不是泛称、不是别人的名字、不是别人已有的别名。
//   3. 关系两头按同样的规则对到人；同一对人、同一种关系只留最新一条。
// 对好号以后仍交给生产 mergeCodex 去合并（字段去重等不变）。编排（15 章一块、5 块一批、批内共用名册）照 ensureCodex。

function alignResult(codex: Codex, r: CodexBlockResult, stats: Record<string, number>): CodexBlockResult {
  const bump = (k: string) => { stats[k] = (stats[k] ?? 0) + 1; };
  const byName = new Map(codex.characters.map((c) => [c.name, c]));
  const aliasOwners = new Map<string, Set<string>>();
  for (const c of codex.characters) for (const a of c.aliases) {
    if (!aliasOwners.has(a.text)) aliasOwners.set(a.text, new Set());
    aliasOwners.get(a.text)!.add(c.name);
  }
  const soleOwner = (t: string): string | null => {
    const s = aliasOwners.get(t);
    return s && s.size === 1 ? [...s][0] : null;
  };
  const resolve = (name: string, aliases: string[]): string | null => {
    if (byName.has(name)) return name;
    const viaAlias = soleOwner(name);
    if (viaAlias) return viaAlias;
    const named = [...new Set(aliases.filter((a) => byName.has(a) && !GENERIC_ALIAS.test(a)))];
    return named.length === 1 ? named[0] : null;
  };
  const renamed = new Map<string, string>(); // 这一块里的写法 → 人物表里的名字
  const chars = (r.partial.characters ?? []).map((c) => {
    const rawAliases = c.aliases.map((a) => a.text);
    const target = resolve(c.name, rawAliases);
    const canonical = target ?? c.name;
    if (target && target !== c.name) { renamed.set(c.name, target); bump('renamed'); }
    const candidates = target && target !== c.name ? [...c.aliases, { text: c.name, idx: c.firstChapterIdx }] : c.aliases;
    const aliases = candidates.filter((a) => {
      if (a.text === canonical) return false;
      if (GENERIC_ALIAS.test(a.text)) { bump('aliasGeneric'); return false; }
      if (byName.has(a.text)) { bump('aliasIsOtherName'); return false; }
      const owners = aliasOwners.get(a.text);
      if (owners && !(owners.size === 1 && owners.has(canonical))) { bump('aliasTaken'); return false; }
      return true;
    });
    return { ...c, name: canonical, aliases };
  });
  // 同一块里两个人抢同一个别名：都不给。
  const seen = new Map<string, number>();
  for (const c of chars) for (const a of c.aliases) seen.set(a.text, (seen.get(a.text) ?? 0) + 1);
  const blockNames = new Set(chars.map((c) => c.name));
  for (const c of chars) c.aliases = c.aliases.filter((a) => { const ok = seen.get(a.text) === 1 && !blockNames.has(a.text); if (!ok) bump('aliasClashInBlock'); return ok; });
  const relations = (r.partial.relations ?? []).map((rel) => {
    const fix = (n: string) => renamed.get(n) ?? (byName.has(n) || blockNames.has(n) ? n : soleOwner(n) ?? n);
    return { ...rel, from: fix(rel.from), to: fix(rel.to) };
  }).filter((rel) => { if (rel.from === rel.to) { bump('relSelf'); return false; } return true; });
  return { maxIdx: r.maxIdx, partial: { ...r.partial, characters: chars, relations } };
}

/** 同一对人、同一种关系（括号前的词）只留最新一条；方向按最新那条。 */
function latestRelations(codex: Codex): Codex {
  const best = new Map<string, Codex['relations'][number]>();
  for (const r of codex.relations) {
    const key = `${[r.from, r.to].sort().join('|')}|${r.kind.split('（')[0]}`;
    const cur = best.get(key);
    if (!cur || r.idx >= cur.idx) best.set(key, r);
  }
  return { ...codex, relations: [...best.values()].sort((a, b) => a.idx - b.idx) };
}

async function variantC(argv: string[]): Promise<void> {
  const from = arg(argv, 'from');
  const outDir = arg(argv, 'out');
  const n = Number(arg(argv, 'chapters'));
  mkdirSync(outDir, { recursive: true });
  const summaries = (JSON.parse(readFileSync(path.join(from, 'summaries.json'), 'utf8')) as SummaryRecord[]).filter((s) => s.level === 0 && s.idx < n).sort((a, b) => a.idx - b.idx);
  const config: AiConfig = { ...DEFAULT_AI_CONFIG, apiKey: loadKey(), enabled: true, consentAt: 1 };
  const usage: Usage[] = [];
  const fetchImpl = meteredFetch(usage, { current: 'codex' });
  const calls: { kind: string; messages: ChatMessage[]; content: string; finishReason: string | null }[] = [];
  const stats: Record<string, number> = {};
  const chat = async (messages: ChatMessage[], sig?: AbortSignal): Promise<ChatResult> => {
    const msgs = messages.map((m, i) => (i === 0 ? { ...m, content: m.content.replace(/\n\n(已知人物名册|暂无已知人物名册)/, `${VARIANT_B_RULES}\n\n$1`) } : m));
    const r = await withRetry(() => chatComplete({ config, messages: msgs, signal: sig, maxTokens: 8000, temperature: 0.2, responseFormat: 'json_object', fetchImpl, timeoutMs: 240_000 }));
    calls.push({ kind: 'extract', messages: msgs, content: r.content, finishReason: r.finishReason });
    return r.finishReason !== 'length' ? { ...r, content: cleanExtraction(r.content, msgs[0].content, stats) } : r;
  };
  const t0 = Date.now();
  let codex: Codex = { characters: [], terms: [], relations: [] };
  const blocks: CodexBlock[] = [];
  for (let i = 0; i < summaries.length; i += 15) blocks.push({ items: summaries.slice(i, i + 15).map((s) => ({ idx: s.idx, summary: s.summary })) });
  for (let bi = 0; bi < blocks.length; bi += 5) {
    const roster = codex.characters.map((c) => ({ name: c.name, aliases: c.aliases.map((a) => a.text) }));
    const results = await extractCodex({ chat }, { blocks: blocks.slice(bi, bi + 5), roster });
    for (const r of [...results].sort((a, b) => a.maxIdx - b.maxIdx)) codex = mergeCodex(codex, [alignResult(codex, r, stats)]);
    console.log(`  extract ${Math.min(bi + 5, blocks.length)}/${blocks.length}`);
  }
  codex = latestRelations(codex);
  writeJson(path.join(outDir, 'codex.json'), codex);
  writeJson(path.join(outDir, 'codex-calls.json'), calls);
  const usd = usage.reduce((s, u) => s + u.usd, 0);
  const truncated = calls.filter((c) => c.finishReason === 'length').length;
  const wall = Math.round((Date.now() - t0) / 1000);
  writeJson(path.join(outDir, 'usage.json'), { usd, calls: usage.length, out: usage.reduce((s, u) => s + u.out, 0), truncated, wallSeconds: wall, cleanStats: stats });
  console.log(`变体 C：人物 ${codex.characters.length}｜设定 ${codex.terms.length}｜关系 ${codex.relations.length}｜调用 ${usage.length}（截断 ${truncated}）｜$${usd.toFixed(4)}｜${wall}s｜清洗 ${JSON.stringify(stats)}`);
}

// ── 录像重放：不调模型，用现行代码把录下的抽取回包重新合并一遍 ─────────────────────────────
// 读 --out 目录里的 summaries.json（章小结）和 codex-calls.json（每条 kind: extract 的 content 是模型原始输出），
// 按 --block 章一块（默认 15，录像是这个大小）、--batch 块一批（默认 5，一批共用名册）喂给现行的
// extractCodex → mergeCodex，再和同目录的 codex.json 比人物表。回包按「请求里的小结正文」对号，
// 对不上（块大小和录的时候不一样）就报错，不会去调模型。改合并规则前后各跑一遍，零花费。

async function replayMerge(argv: string[]): Promise<void> {
  const outDir = arg(argv, 'out');
  const blockSize = Number(arg(argv, 'block', '15'));
  const batchSize = Number(arg(argv, 'batch', '5'));
  const summaries = (JSON.parse(readFileSync(path.join(outDir, 'summaries.json'), 'utf8')) as SummaryRecord[])
    .filter((s) => s.level === 0).sort((a, b) => a.idx - b.idx);
  const recorded = (JSON.parse(readFileSync(path.join(outDir, 'codex-calls.json'), 'utf8')) as TracedCall[]).filter((c) => c.kind === 'extract');
  const byUser = new Map<string, TracedCall>();
  for (const c of recorded) byUser.set(c.messages[c.messages.length - 1].content, c); // 同一块重试过的，用最后一次
  let used = 0;
  const chat = async (messages: ChatMessage[]): Promise<ChatResult> => {
    const hit = byUser.get(messages[messages.length - 1].content);
    if (!hit) throw new Error(`录像里没有这一块的回包（--block ${blockSize} 和录的时候一样吗？）：${messages[messages.length - 1].content.slice(0, 40)}…`);
    used += 1;
    return { content: hit.content, finishReason: hit.finishReason };
  };

  let codex: Codex = { characters: [], terms: [], relations: [] };
  const blocks: CodexBlock[] = [];
  for (let i = 0; i < summaries.length; i += blockSize) blocks.push({ items: summaries.slice(i, i + blockSize).map((s) => ({ idx: s.idx, summary: s.summary })) });
  const missed: number[] = [];
  for (let bi = 0; bi < blocks.length; bi += batchSize) {
    const roster = codex.characters.map((c) => ({ name: c.name, aliases: c.aliases.map((a) => a.text) }));
    const results: CodexBlockResult[] = await extractCodex({ chat }, { blocks: blocks.slice(bi, bi + batchSize), roster });
    for (const r of results) missed.push(...(r.missedIdx ?? []));
    codex = mergeCodex(codex, results);
  }

  const base = JSON.parse(readFileSync(path.join(outDir, 'codex.json'), 'utf8')) as Codex;
  const L: string[] = [];
  L.push(`重放：${summaries.length} 章，${blocks.length} 块，用了 ${used}/${recorded.length} 条录像${missed.length ? `，没整理全的章 ${JSON.stringify(missed)}` : ''}`);
  L.push(`人物 ${base.characters.length} → ${codex.characters.length}｜设定 ${base.terms.length} → ${codex.terms.length}｜关系 ${base.relations.length} → ${codex.relations.length}（左：目录里的 codex.json；右：现行代码重放）`);
  const now = new Map(codex.characters.map((c) => [c.name, c]));
  const before = new Map(base.characters.map((c) => [c.name, c]));
  const texts = (c: Codex['characters'][number] | undefined) => (c ? c.aliases.map((a) => a.text) : []);
  const gone = base.characters.filter((c) => !now.has(c.name));
  L.push(`\n原来有、现在没有的人物 ${gone.length}：`);
  for (const c of gone) {
    const into = codex.characters.filter((x) => x.aliases.some((a) => a.text === c.name)).map((x) => x.name);
    L.push(`- ${c.name} → ${into.length ? `并进了「${into.join('」「')}」` : '不见了（没有成为谁的别名）'}`);
  }
  const fresh = codex.characters.filter((c) => !before.has(c.name));
  L.push(`\n原来没有、现在多出来的人物 ${fresh.length}：`);
  for (const c of fresh) L.push(`- ${c.name}${c.aliases.length ? `（别名：${texts(c).join('、')}）` : ''}`);
  const aliasDiff: string[] = [];
  for (const c of codex.characters) {
    const old = before.get(c.name);
    if (!old) continue;
    const a = new Set(texts(old));
    const b = new Set(texts(c));
    const plus = [...b].filter((t) => !a.has(t));
    const minus = [...a].filter((t) => !b.has(t));
    const ev = (c.events?.length ?? 0) - (old.events?.length ?? 0);
    if (plus.length || minus.length || ev) aliasDiff.push(`- ${c.name}：${plus.length ? `别名 +${plus.join('、')} ` : ''}${minus.length ? `别名 -${minus.join('、')} ` : ''}${ev ? `经历 ${ev > 0 ? '+' : ''}${ev}` : ''}`);
  }
  L.push(`\n两边都有、别名或经历条数变了的人物 ${aliasDiff.length}：`, ...aliasDiff);
  const show = arg(argv, 'show', '').split(',').map((s) => s.trim()).filter(Boolean);
  if (show.length) L.push('\n点名要看的：');
  for (const name of show) {
    const c = now.get(name);
    const owners = codex.characters.filter((x) => x.aliases.some((a) => a.text === name)).map((x) => x.name);
    if (!c) { L.push(`- ${name}：没有这一条${owners.length ? `；它是「${owners.join('」「')}」的别名` : ''}`); continue; }
    L.push(`- ${name}（首见 ≤${c.firstChapterIdx}）别名[${texts(c).join('、')}] 身份 ${c.identity.length} 经历 ${c.events?.length ?? 0}：${(c.events ?? []).map((e) => `${e.text}@${e.idx}`).join('；')}`);
  }
  console.log(L.join('\n'));
  const save = arg(argv, 'save', '');
  if (save) { writeJson(save, codex); console.log(`\n重放出的图鉴写到 ${save}`); }
}

// ── pilot：用现行 src 代码只重跑「抽取 → 合并」（复用基线目录的章小结，不做小结、不润色）──────────────
// 和 A/B/C 不同，这个变体不在脚本里改提示词：提示词、清洗、原句核对、名册都是 src/lib/ai 里现在的样子。
// 编排照 ensureCodex（--block 章一块、5 块一批、一批共用名册、整批做完一次合并），块大小可以改（线上是 8）。
// 调模型的参数照线上抽取（16000 token、温度 0.2、json_object、60 秒超时）。
// 多写两个文件：rejected.json（原句核对没过、没收的关系）、identity-cut.json（被去掉亲属说法的身份）。

async function variantPilot(argv: string[]): Promise<void> {
  const from = arg(argv, 'from');
  const outDir = arg(argv, 'out');
  const n = Number(arg(argv, 'chapters'));
  const blockSize = Number(arg(argv, 'block', '8'));
  const batchSize = Number(arg(argv, 'batch', '5'));
  // --direction on（默认，线上的样子）| off（不做代码判方向，对照用）| name（加可选的第 5 条：身份词出现在 to 的名字里）
  const dirMode = arg(argv, 'direction', 'on');
  if (!['on', 'off', 'name'].includes(dirMode)) throw new Error('--direction 只能是 on / off / name');
  const direction: DirectionOptions = dirMode === 'off' ? { off: true } : dirMode === 'name' ? { nameHint: true } : {};
  mkdirSync(outDir, { recursive: true });
  if (path.resolve(from) !== path.resolve(outDir)) writeFileSync(path.join(outDir, 'summaries.json'), readFileSync(path.join(from, 'summaries.json')));
  const summaries = (JSON.parse(readFileSync(path.join(from, 'summaries.json'), 'utf8')) as SummaryRecord[])
    .filter((s) => s.level === 0 && s.idx < n).sort((a, b) => a.idx - b.idx);
  const config: AiConfig = { ...DEFAULT_AI_CONFIG, apiKey: loadKey(), enabled: true, consentAt: 1 };
  const usage: Usage[] = [];
  const errors: CallError[] = [];
  const calls: TracedCall[] = [];
  // --replay 1：不调模型，拿 --out 目录里上次录下的回包（codex-calls.json）用现行代码重新清洗、核对、合并。
  // 回包按整份请求（提示词 + 名册 + 小结）对号，对不上就报错。改了核对规则之后重算用，零花费。
  const replay = arg(argv, 'replay', '0') === '1';
  const recorded = new Map<string, TracedCall>();
  let replayMissing = 0;
  if (replay) for (const c of readJson<TracedCall[]>(path.join(outDir, 'codex-calls.json'), [])) recorded.set(c.messages.map((m) => m.content).join('\u0000'), c);
  // --loose 1：整份请求对不上时，退一步只按小结正文（最后一条消息）对号。build 中途断过、续跑的录像用：
  // 续跑后每批的名册和从头跑不一样，回包还是当时那份，只是清洗时用的名册略有出入，重放出的图鉴和实跑不保证逐条一致。
  const loose = arg(argv, 'loose', '0') === '1';
  const byUser = new Map<string, TracedCall>();
  if (replay && loose) for (const c of recorded.values()) if (c.kind === 'extract') byUser.set(c.messages[c.messages.length - 1].content, c);
  const chat = async (messages: ChatMessage[], sig?: AbortSignal): Promise<ChatResult> => {
    if (replay) {
      const hit = recorded.get(messages.map((m) => m.content).join('\u0000')) ?? (loose ? byUser.get(messages[messages.length - 1].content) : undefined);
      // 带 --skip-empty 1 录的（build）：被服务商挡掉的请求没有录像，重放时同样当成「截断」让它对半拆。
      if (!hit && arg(argv, 'skip-empty', '0') === '1') { replayMissing++; return { content: '', finishReason: 'length' }; }
      if (!hit) throw new Error('录像里没有这一次请求（提示词、名册或块大小和录的时候不一样）');
      return { content: hit.content, finishReason: hit.finishReason };
    }
    const local: Usage[] = [];
    const f = meteredFetch(local, { current: 'extract' });
    try {
      const r = await withRetry(
        () => chatComplete({ config, messages, signal: sig, maxTokens: 16000, temperature: 0.2, responseFormat: 'json_object', fetchImpl: f }),
        (kind, ms) => errors.push({ label: 'extract', kind, ms }),
      );
      const u = local[local.length - 1];
      calls.push({ kind: 'extract', messages, content: r.content, finishReason: r.finishReason, out: u?.out, ms: u?.ms });
      return r;
    } finally { usage.push(...local); }
  };
  const t0 = Date.now();
  let codex: Codex = { characters: [], terms: [], relations: [] };
  const blocks: CodexBlock[] = [];
  for (let i = 0; i < summaries.length; i += blockSize) blocks.push({ items: summaries.slice(i, i + blockSize).map((s) => ({ idx: s.idx, summary: s.summary })) });
  const rejected: NonNullable<CodexBlockResult['rejected']> = [];
  const identityCut: (NonNullable<CodexBlockResult['identityCut']>[number] & { idx: number })[] = [];
  const missed: number[] = [];
  const directionFixed: DirectionFixed[] = [];
  for (let bi = 0; bi < blocks.length; bi += batchSize) {
    const results = await extractCodex({ chat }, { blocks: blocks.slice(bi, bi + batchSize), roster: rosterFrom(codex), direction });
    for (const r of results) {
      directionFixed.push(...(r.directionFixed ?? []));
      rejected.push(...(r.rejected ?? []));
      identityCut.push(...(r.identityCut ?? []).map((x) => ({ ...x, idx: r.maxIdx })));
      missed.push(...(r.missedIdx ?? []));
    }
    codex = mergeCodex(codex, results);
    const usdNow = usage.reduce((s, u) => s + u.usd, 0);
    console.log(`  extract ${Math.min(bi + batchSize, blocks.length)}/${blocks.length}｜$${usdNow.toFixed(4)}`);
    if (usdNow > Number(arg(argv, 'max-usd', '0.15'))) throw new Error(`花费超过上限（$${usdNow.toFixed(4)}），停`);
  }
  if (missed.length) codex = { ...codex, missedIdx: missed.sort((a, b) => a - b) };
  writeJson(path.join(outDir, 'codex.json'), codex);
  writeJson(path.join(outDir, 'rejected.json'), rejected);
  writeJson(path.join(outDir, 'identity-cut.json'), identityCut);
  writeJson(path.join(outDir, 'direction-fixed.json'), directionFixed);
  if (replay) {
    console.log(`pilot 重放（块 ${blockSize}，方向 ${dirMode}：对调 ${directionFixed.length} 条）：人物 ${codex.characters.length}｜设定 ${codex.terms.length}｜关系 ${codex.relations.length}｜没收的关系 ${rejected.length}｜身份删改 ${identityCut.length}｜漏章 ${JSON.stringify(missed)}${replayMissing ? `｜录像里没有的请求 ${replayMissing} 次（当成被挡）` : ''}`);
    return;
  }
  writeJson(path.join(outDir, 'codex-calls.json'), calls);
  const sum = (k: 'hit' | 'miss' | 'out' | 'usd') => usage.reduce((s, u) => s + u[k], 0);
  const wall = Math.round((Date.now() - t0) / 1000);
  writeJson(path.join(outDir, 'usage.json'), {
    usd: sum('usd'), calls: usage.length, hit: sum('hit'), miss: sum('miss'), out: sum('out'),
    maxOut: Math.max(0, ...usage.map((u) => u.out)), maxMs: Math.max(0, ...usage.map((u) => u.ms)),
    truncated: calls.filter((c) => c.finishReason === 'length').length, errors: errors.length,
    models: [...new Set(usage.map((u) => u.model))], blockSize, wallSeconds: wall,
  });
  console.log(`pilot（块 ${blockSize}）：人物 ${codex.characters.length}｜设定 ${codex.terms.length}｜关系 ${codex.relations.length}｜没收的关系 ${rejected.length}｜身份删改 ${identityCut.length}｜漏章 ${JSON.stringify(missed)}｜调用 ${usage.length}｜$${sum('usd').toFixed(4)}｜${wall}s`);
}

// ── bg-f3：离线打出章小结背景（线上 summaryBackground 已按 F3 算，2026-12-30 第二轮 B2）──────────────────
// 下面的 f3Background 是当初预览用的原型，留着对照：它和线上只差两处——平辈（兄弟 / 姐妹）不看方向写反、
// 不认否定字眼（「父子，实为叔侄」）；线上这两处都更保守（不写）。「没写的」那一行也靠它列。
// F3（docs/reports/2026-12-31-atlas-next-round-plan.md §2）：①身份取最新一条不带亲属字眼的；
// ②亲属词按「哪一层关系」（kinClass：亲子 / 祖孙 / 叔侄 / 平辈 / 堂表…）比，同一层的不同写法不算打架，
//   写最早那条；认不出是哪一层的说明不计票也不写；泛泛的「亲戚」只在没有别的说法时才写；
// ③夫妻、恋人同一对只写一行。「方向写反过」（flippedAt）照旧不写（平辈不看方向）。
// 同时打印线上现行 summaryBackground 的结果，方便对照。

const F3_KIN_IDENTITY_RE = /之[父母子女兄弟姐妹妻夫孙侄]|[父母]亲|[生养继义][父母子女]|儿子|女儿|[长次幼独]子|[长次幼独]女|兄长|哥哥|弟弟|姐姐|妹妹|妻子|丈夫|夫人|未婚[夫妻]|祖父|祖母|孙[子女]|叔父|伯父|侄[子女]|堂[兄弟姐妹]|表[兄弟姐妹]|之妻|遗孀|遗孤/u;

function f3Background(codex: Codex, beforeIdx: number): string {
  const visible = codexForCutoff(codex, beforeIdx - 1);
  const top = rankCharacters(visible.characters, visible.relations).slice(0, 12);
  const topNames = new Set(top.map((c) => c.name));
  const lines = top.map((c) => {
    const aliases = c.aliases.slice(0, 3).map((a) => a.text);
    const identity = [...c.identity].reverse().find((x) => !F3_KIN_IDENTITY_RE.test(x.text))?.text ?? '';
    return `- ${c.name}${aliases.length ? `（又叫：${aliases.join('、')}）` : ''}${identity ? `：${[...identity].slice(0, 28).join('')}` : ''}`;
  });
  const cand = visible.relations.filter((r) => ['亲属', '夫妻', '恋人'].includes(r.kind) && (topNames.has(r.from) || topNames.has(r.to)));
  const pairKey = (a: string, b: string) => [a, b].sort().join('\u0000');
  const DIRECTED = new Set(['亲子', '祖孙', '叔侄']);
  const pairs = new Map<string, { classes: Set<string>; froms: Set<string>; first?: Codex['relations'][number]; vague?: Codex['relations'][number] }>();
  for (const r of cand) {
    if (r.kind !== '亲属') continue;
    const key = pairKey(r.from, r.to);
    let p = pairs.get(key);
    if (!p) pairs.set(key, (p = { classes: new Set(), froms: new Set() }));
    const cls = kinClass(kinTerm(r.note));
    if (!cls) continue; // 认不出是哪一层：不计票、不写
    if (cls === '亲戚') { p.vague ??= r; continue; }
    p.classes.add(cls);
    p.first ??= r;
    if (DIRECTED.has(cls)) {
      p.froms.add(r.from);
      if (r.flippedAt !== undefined && r.flippedAt <= beforeIdx - 1) p.froms.add(r.to);
    }
  }
  const out: string[] = [];
  const skipped: string[] = [];
  for (const [key, p] of pairs) {
    const [a, b] = key.split('\u0000');
    if (p.classes.size > 1 || p.froms.size > 1) { skipped.push(`${a}—${b}（${[...p.classes].join(' / ')}${p.froms.size > 1 ? '，方向写反过' : ''}）`); continue; }
    const r = p.first ?? p.vague;
    if (r) out.push(`- ${r.from} → ${r.to}：亲属（${r.note ?? ''}）@${r.idx}`);
  }
  const seenPair = new Set<string>();
  for (const r of cand) {
    if (r.kind === '亲属') continue;
    const key = `${pairKey(r.from, r.to)} ${r.kind}`;
    if (seenPair.has(key)) continue;
    seenPair.add(key);
    out.push(`- ${r.from} 和 ${r.to}：${r.note ? `${r.kind}（${r.note}）` : r.kind}@${r.idx}`);
  }
  return `${lines.join('\n')}\n已知的亲属 / 伴侣关系：\n${out.slice(0, 16).join('\n')}${out.length > 16 ? `\n（另有 ${out.length - 16} 行超出 16 行上限没写）` : ''}\n没写的（说法打架）：${skipped.join('；') || '无'}`;
}

function bgF3(argv: string[]): void {
  const codex = JSON.parse(readFileSync(arg(argv, 'codex'), 'utf8')) as Codex;
  for (const at of arg(argv, 'at', '120,200,321').split(',').map(Number)) {
    console.log(`\n===== 第 ${at} 章用的背景｜原型（预览时的 F3 算法）=====\n${f3Background(codex, at)}`);
    console.log(`\n----- 第 ${at} 章｜线上 summaryBackground -----\n${summaryBackground(codex, at) ?? '（无）'}`);
  }
}

// ── dir-fix：把代码判方向直接用在一份现成的 codex.json 上（没有录像的图鉴，如 v3 基线）────────────────
// 每条上下级 / 主仆 / 师徒按现行 rankDirection 判一遍（名字写法取图鉴里的名字 + 别名），打印对调了哪些；
// 再过一遍 mergeCodex 的去重（两向都有的只留最早）。--save 存结果，--name-hint 1 打开可选的第 5 条。零花费。

function dirFix(argv: string[]): void {
  const codex = JSON.parse(readFileSync(arg(argv, 'codex'), 'utf8')) as Codex;
  const nameHint = arg(argv, 'name-hint', '0') === '1';
  const forms = new Map(codex.characters.map((c) => [c.name, nameForms(c.name, c.aliases.map((a) => a.text))]));
  const formsOf = (name: string) => forms.get(name) ?? nameForms(name, []);
  const fixed: DirectionFixed[] = [];
  const relations = codex.relations.map((r) => {
    if (!DIRECTED_KINDS.has(r.kind)) return r;
    const rule = rankDirection({ kind: r.kind, note: r.note, fromForms: formsOf(r.from), toForms: formsOf(r.to) }, { nameHint });
    if (!rule) return r;
    fixed.push({ from: r.to, to: r.from, kind: r.kind, ...(r.note ? { note: r.note } : {}), rule, idx: r.idx });
    return { ...r, from: r.to, to: r.from };
  });
  const out = mergeCodex({ ...codex, relations }, []);
  const directed = (c: Codex) => c.relations.filter((r) => DIRECTED_KINDS.has(r.kind)).length;
  console.log(`上下级 / 主仆 / 师徒 ${directed(codex)} 条 → 对调 ${fixed.length} 条，两向去重后剩 ${directed(out)} 条；别的关系 ${codex.relations.length - directed(codex)} → ${out.relations.length - directed(out)}`);
  for (const f of fixed) console.log(`- [${f.rule}] ${f.to} → ${f.from} 改成 ${f.from} → ${f.to}：${f.kind}（${f.note ?? ''}）@${f.idx}`);
  const save = arg(argv, 'save', '');
  if (save) { writeJson(save, { codex: out, fixed }); console.log(`写了 ${save}`); }
}

export async function main(argv: string[]): Promise<void> {
  const cmd = argv[0];
  if (cmd === 'dir-fix') return dirFix(argv);
  if (cmd === 'bg-f3') return bgF3(argv);
  if (cmd === 'replay-merge') return replayMerge(argv);
  if (cmd === 'variant' && arg(argv, 'variant') === 'pilot') return variantPilot(argv);
  if (cmd === 'variant' && arg(argv, 'variant') === 'C') return variantC(argv);
  if (cmd === 'variant') return variant(argv);
  if (cmd === 'dump') return dump(argv);
  if (cmd === 'build') return build(argv);
  if (cmd === 'toc') return toc(argv);
  if (cmd === 'inspect') return inspect(argv);
  console.log('用法：run.mjs build|toc|inspect …（见 run.mjs 顶部）');
}
