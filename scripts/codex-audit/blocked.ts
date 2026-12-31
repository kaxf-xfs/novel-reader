/**
 * 内容审核挡章兜底的实测（2026-12-30，复审 §3 表 C）：拿生产代码（ensureSummaries / extractCodex +
 * blockedFallback）真跑新书被挡的那 15 章和 2 个抽取块，看会不会卡住、每章是不是有小结或明确占位。
 *
 * 用法（Git Bash，仓库根目录；会把样本书正文发到 DeepSeek，key 读 D:/Games/API_KEY.txt 不回显）：
 *   CODEX_AUDIT_ENTRY=blocked.ts node scripts/codex-audit/run.mjs \
 *     --from /d/Games/ai-writer/tmp/atlas-round2-run-20261230/chunqiu \
 *     --out  /d/Games/ai-writer/tmp/atlas-blocked-fallback-20261230 [--max-usd 0.05] [--dry 1]
 *
 * --from：上一轮实跑的目录（book-utf8.txt、summaries.json、codex-record.json），只读。
 * --dry 1：不联网，用假回包走一遍（验证脚本本身，零花费）。
 *
 * 怎么只跑那 15 章：别的章的小结照上一轮的原样放进内存库（当前版本，不会重做）；当时空回复的 5 章拿掉（= 缺的）；
 * 当时只回「（本章没有正文）」的 10 章原样留着（= 升级前存下的旧占位），用「重建图鉴」那条路
 *（retryPlaceholdersBefore）让生产代码自己把它们认成要重做的。发请求前再核一遍，不是这 15 章就停。
 * 调模型的参数照 ReaderScreen.tsx（小结 1600 / 0.3；抽取 16000 / 0.2 / json_object；超时 60 秒），没有额外重试。
 */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import { fallbackPlan, FallbackTracker } from '../../src/lib/ai/blockedFallback';
import { chatComplete, type ChatMessage, type ChatResult } from '../../src/lib/ai/client';
import { codexForCutoff, type Codex } from '../../src/lib/ai/codex';
import { extractCodex, type CodexBlock } from '../../src/lib/ai/codexExtract';
import { DEFAULT_AI_CONFIG, type AiConfig } from '../../src/lib/ai/config';
import { rosterFrom } from '../../src/lib/ai/ensureCodex';
import { ensureSummaries, isPlaceholderSummary } from '../../src/lib/ai/summarize';
import type { FileGateway } from '../../src/lib/import/importBook';
import { InMemoryBookRepository, type BookRecord, type ChapterRecord, type CodexRecord, type SummaryRecord } from '../../src/lib/import/repository';

const KEY_FILE = process.env.DEEPSEEK_KEY_FILE ?? 'D:/Games/API_KEY.txt';
/** 上一轮空回复的 5 章、只回「（本章没有正文）」的 10 章（docs/reports/2026-12-30-atlas-blocked-pro.md）。 */
const EMPTY = [6, 34, 43, 104, 110];
const SOFT = [15, 16, 48, 57, 58, 93, 97, 137, 164, 165];
/** 上一轮整块被挡的两个抽取块（首章索引，各 8 章）。 */
const EXTRACT_BLOCKS = [72, 120];
const BLOCK_SIZE = 8;
const BATCH_SIZE = 40;
// 美元 / 百万 token（缓存命中、未命中、输出）；Pro 在工作日高峰（UTC 1～4 点、6～10 点）翻倍。和上一轮探针脚本同一套算法。
const PRICE = { flash: [0.0028, 0.14, 0.28], pro: [0.022, 0.66, 1.98] } as const;

function arg(argv: string[], name: string, fallback?: string): string {
  const i = argv.indexOf(`--${name}`);
  if (i >= 0 && argv[i + 1]) return argv[i + 1];
  if (fallback !== undefined) return fallback;
  throw new Error(`缺参数 --${name}`);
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

/** book-utf8.txt（`dump` 子命令写的：每章前面一行「@@@ 索引 标题」）→ 内存里的书。 */
function loadDump(file: string): { book: BookRecord; chapters: ChapterRecord[]; fs: FileGateway } {
  const text = readFileSync(file, 'utf8');
  const marks = [...text.matchAll(/^@@@ (\d+) (.*)$/gm)];
  const bufs: Buffer[] = [];
  const chapters: ChapterRecord[] = [];
  let offset = 0;
  marks.forEach((m, k) => {
    const start = (m.index ?? 0) + m[0].length + 1;
    const end = k + 1 < marks.length ? (marks[k + 1].index ?? text.length) - 1 : text.length;
    const buf = Buffer.from(text.slice(start, end), 'utf8');
    if (Number(m[1]) !== k) throw new Error(`章节标记不连续：第 ${k} 个标记写的是 ${m[1]}`);
    chapters.push({ bookId: 'audit-book', index: k, title: m[2].trim(), level: 1, byteStart: offset, byteEnd: offset + buf.length });
    bufs.push(buf);
    offset += buf.length;
  });
  const utf8 = Buffer.concat(bufs);
  const book: BookRecord = {
    id: 'audit-book', title: 'blocked-fallback', originalName: 'book-utf8.txt', encoding: 'utf-8', sizeBytes: utf8.length,
    importedAt: 0, coverColor: '#888888', strategy: 'regex', normalizedPath: 'mem://book',
  } as BookRecord;
  const fs: FileGateway = {
    async readBytes() { return new Uint8Array(utf8); },
    async writeNormalized() { return 'mem://book'; },
    async readRange(_uri, start, end) { return new Uint8Array(utf8.subarray(start, end)); },
  };
  return { book, chapters, fs };
}

interface Call {
  stage: 'summary' | 'extract';
  model: 'flash' | 'pro';
  /** 小结：章索引；抽取：这次请求里的章索引。 */
  idx: number[];
  background?: boolean;
  outcome: string;
  finish?: string | null;
  chars?: number;
  hit?: number; miss?: number; out?: number;
  usd: number;
  ms: number;
  at: string;
}

function isPeak(d: Date): boolean {
  const day = d.getUTCDay();
  const h = d.getUTCHours();
  return day >= 1 && day <= 5 && ((h >= 1 && h < 4) || (h >= 6 && h < 10));
}

export async function main(argv: string[]): Promise<void> {
  const from = arg(argv, 'from');
  const outDir = arg(argv, 'out');
  const maxUsd = Number(arg(argv, 'max-usd', '0.05'));
  const dry = arg(argv, 'dry', '0') === '1';
  mkdirSync(outDir, { recursive: true });
  const resultFile = path.join(outDir, dry ? 'result-dry.json' : 'result.json');
  if (!dry && existsSync(resultFile)) throw new Error(`${resultFile} 已经有了：这一轮跑过了。要重跑先把它挪走（别重复花钱）。`);

  const { book, chapters, fs } = loadDump(path.join(from, 'book-utf8.txt'));
  const prevSummaries = JSON.parse(readFileSync(path.join(from, 'summaries.json'), 'utf8')) as SummaryRecord[];
  const codexRecord = JSON.parse(readFileSync(path.join(from, 'codex-record.json'), 'utf8')) as CodexRecord;
  const fullCodex = JSON.parse(codexRecord.json) as Codex;
  const targets = [...EMPTY, ...SOFT].sort((a, b) => a - b);
  console.log(`书 ${chapters.length} 章；要重做的小结 ${targets.length} 章：${targets.join(' ')}；抽取块 ${EXTRACT_BLOCKS.join(' / ')}${dry ? '（空跑，不联网）' : ''}`);

  const config: AiConfig = { ...DEFAULT_AI_CONFIG, apiKey: dry ? 'dry' : loadKey(), enabled: true, consentAt: 1, autoSummarize: true };
  const plan = fallbackPlan(config);
  if (!plan.proConfig) throw new Error('fallbackPlan 没给出 Pro 配置（默认配置应该是 DeepSeek + flash）');

  const calls: Call[] = [];
  const spent = () => calls.reduce((s, c) => s + c.usd, 0);
  const titleToIdx = new Map(chapters.map((c) => [c.title, c.index]));

  /** 一次请求：记 token、花费；到停线就不再发。dry 时用假回包。 */
  const meteredFetch = (model: 'flash' | 'pro', info: () => Partial<Call>, log: (c: Partial<Call>) => void): typeof fetch =>
    (async (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
      if (spent() >= maxUsd) throw new Error(`花费到停线了（$${spent().toFixed(4)} ≥ ${maxUsd}），停`);
      const started = Date.now();
      const at = new Date();
      let text: string;
      let status = 200;
      let headers: Headers = new Headers({ 'content-type': 'application/json' });
      if (dry) {
        const meta = info();
        const filtered = model === 'flash' && (meta.stage === 'extract' ? (meta.idx?.length ?? 0) > 2 || meta.idx?.includes(122) === true : true);
        const noBody = model === 'pro' && meta.stage === 'summary' && meta.idx?.[0] === 137;
        const content = filtered ? '' : noBody ? '（本章没有正文）'
          : meta.stage === 'extract' ? JSON.stringify({ characters: [{ name: `人${meta.idx?.[0]}`, identity: ['路人'] }], terms: [], relations: [] })
            : `- 空跑：第 ${meta.idx?.[0]} 章的小结`;
        text = JSON.stringify({ model: `dry-${model}`, choices: [{ message: { content }, finish_reason: filtered ? 'content_filter' : 'stop' }], usage: {} });
      } else {
        const res = await fetch(input, init);
        status = res.status;
        headers = res.headers;
        text = await res.text();
      }
      const c: Partial<Call> = { ms: Date.now() - started, at: at.toISOString(), usd: 0 };
      try {
        const o = JSON.parse(text) as { choices?: { message?: { content?: string | null }; finish_reason?: string }[]; usage?: Record<string, number> };
        const u = o.usage ?? {};
        const hit = u.prompt_cache_hit_tokens ?? 0;
        const miss = u.prompt_cache_miss_tokens ?? (u.prompt_tokens ?? 0) - hit;
        const out = u.completion_tokens ?? 0;
        const p = PRICE[model];
        const k = model === 'pro' && isPeak(at) ? 2 : 1;
        Object.assign(c, {
          hit, miss, out, usd: ((hit * p[0] + miss * p[1] + out * p[2]) * k) / 1e6,
          finish: o.choices?.[0]?.finish_reason ?? null, chars: (o.choices?.[0]?.message?.content ?? '').trim().length,
        });
      } catch { /* 不是 JSON：照原样交回去，由 chatComplete 报错 */ }
      if (status !== 200) c.outcome = `HTTP ${status}`;
      log(c);
      return new Response(text, { status, headers });
    }) as typeof fetch;

  const summaryChat = (model: 'flash' | 'pro', cfg: AiConfig) => async (messages: ChatMessage[], signal?: AbortSignal): Promise<string> => {
    const user = messages[1].content;
    const title = /章节标题：(.*)\n/.exec(user)?.[1]?.trim() ?? '';
    const idx = titleToIdx.get(title) ?? -1;
    // 保险：不是那 15 章就不发（说明「只跑这 15 章」的布置没对上，别白花钱）。
    if (!targets.includes(idx)) throw new Error(`要发的不是那 15 章里的：标题「${title}」（索引 ${idx}）`);
    const call: Call = { stage: 'summary', model, idx: [idx], background: user.startsWith('已知人物'), outcome: '?', usd: 0, ms: 0, at: '' };
    calls.push(call);
    const f = meteredFetch(model, () => call, (c) => Object.assign(call, c));
    try {
      const r = await chatComplete({ config: cfg, messages, signal, maxTokens: 1600, temperature: 0.3, fetchImpl: f });
      const s = r.content.trim();
      call.outcome = s.length <= 20 && s.includes('本章没有正文') ? '没有正文' : '过';
      return r.content;
    } catch (e) {
      call.outcome = call.finish === 'content_filter' ? '空（content_filter）' : `错：${(e as Error).message.slice(0, 60)}`;
      throw e;
    }
  };

  const prevByIdx = new Map(prevSummaries.filter((s) => s.level === 0).map((s) => [s.idx, s]));

  const extractChat = (model: 'flash' | 'pro', cfg: AiConfig) => async (messages: ChatMessage[], signal?: AbortSignal): Promise<ChatResult> => {
    // 请求里是「[k] 小结」（k 是块内序号）：拿小结开头对回章索引。
    const idx = [...prevByIdx.values()]
      .filter((r) => r.summary.trim().length > 30 && messages[1].content.includes(r.summary.trim().slice(0, 30)))
      .map((r) => r.idx);
    const call: Call = { stage: 'extract', model, idx, outcome: '?', usd: 0, ms: 0, at: '' };
    calls.push(call);
    const f = meteredFetch(model, () => call, (c) => Object.assign(call, c));
    try {
      const r = await chatComplete({ config: cfg, messages, signal, maxTokens: 16000, temperature: 0.2, responseFormat: 'json_object', fetchImpl: f });
      call.outcome = r.finishReason === 'length' ? '截断' : '过';
      return r;
    } catch (e) {
      call.outcome = call.finish === 'content_filter' ? '空（content_filter）' : `错：${(e as Error).message.slice(0, 60)}`;
      throw e;
    }
  };

  // ── 小结：生产代码 ensureSummaries，走「重建图鉴」那条路 ──────────────────────────────────────
  const repo = new InMemoryBookRepository();
  await repo.putCodex(codexRecord); // 背景照线上：读已存的图鉴，按章号截取（storedSummaryBackground）
  for (const s of prevSummaries) {
    if (s.level !== 0 || EMPTY.includes(s.idx)) continue; // 当时空回复的 5 章：当成缺的
    await repo.putSummary({ ...s, createdAt: 1 });
  }
  const tracker = new FallbackTracker();
  const made: SummaryRecord[] = [];
  const started = Date.now();
  let summaryError: string | null = null;
  try {
    await ensureSummaries(
      {
        chat: summaryChat('flash', config), fs, repo,
        fallback: { proChat: summaryChat('pro', plan.proConfig), retrySame: plan.retrySame, tracker },
      },
      {
        book, chapters, cutoff: chapters.length - 1, model: config.model, upgradeStale: 'prompt', arcs: false,
        retryPlaceholdersBefore: Date.now(), onSummary: (r) => made.push(r),
      },
    );
  } catch (e) {
    summaryError = (e as Error).message;
    console.error(`小结这一步抛错了（= 卡住）：${summaryError}`);
  }
  const summarySeconds = Math.round((Date.now() - started) / 1000);

  // ── 抽取：生产代码 extractCodex。名册 = 这一块所在那一批开始时的图鉴（用上一轮的最终图鉴按章号截） ──
  const extractResults: unknown[] = [];
  for (const first of EXTRACT_BLOCKS) {
    const batchStart = Math.floor(first / BATCH_SIZE) * BATCH_SIZE;
    const roster = rosterFrom(codexForCutoff(fullCodex, batchStart - 1));
    const block: CodexBlock = {
      items: Array.from({ length: BLOCK_SIZE }, (_, k) => ({ idx: first + k, summary: prevByIdx.get(first + k)?.summary ?? '' })),
    };
    const before = calls.length;
    try {
      const [r] = await extractCodex(
        { chat: extractChat('flash', config), fallback: { proChat: extractChat('pro', plan.proConfig), tracker } },
        { blocks: [block], roster },
      );
      extractResults.push({
        first, roster: roster.length, ok: true, missedIdx: r.missedIdx ?? [],
        characters: r.partial.characters?.length ?? 0, terms: r.partial.terms?.length ?? 0, relations: r.partial.relations?.length ?? 0,
        calls: calls.slice(before).map((c) => `${c.model}[${c.idx.join(',')}]${c.outcome}`),
      });
    } catch (e) {
      extractResults.push({ first, ok: false, error: (e as Error).message });
      console.error(`抽取块 ${first} 抛错了（= 卡住）：${(e as Error).message}`);
    }
  }

  // ── 结果 ────────────────────────────────────────────────────────────────────────────────
  const rows = [];
  for (const idx of targets) {
    const rec = await repo.getSummary('audit-book', 0, idx);
    const mine = calls.filter((c) => c.stage === 'summary' && c.idx[0] === idx);
    rows.push({
      idx, title: chapters[idx].title,
      result: !rec ? '没有记录' : isPlaceholderSummary(rec) ? '占位' : tracker.proIdx.has(idx) ? 'Pro 做成' : '原模型做成',
      version: rec?.promptVersion ?? null, model: rec?.model ?? null, chars: rec ? rec.summary.trim().length : 0,
      calls: mine.map((c) => `${c.model}${c.background ? '+背景' : ''}:${c.outcome}`),
      usd: mine.reduce((s, c) => s + c.usd, 0), ms: mine.reduce((s, c) => s + c.ms, 0),
      summary: rec?.summary ?? null,
    });
  }
  const sum = (f: (c: Call) => boolean) => {
    const cs = calls.filter(f);
    return { calls: cs.length, usd: Number(cs.reduce((s, c) => s + c.usd, 0).toFixed(5)) };
  };
  const usage = {
    total: sum(() => true),
    summaryFlash: sum((c) => c.stage === 'summary' && c.model === 'flash'),
    summaryPro: sum((c) => c.stage === 'summary' && c.model === 'pro'),
    extractFlash: sum((c) => c.stage === 'extract' && c.model === 'flash'),
    extractPro: sum((c) => c.stage === 'extract' && c.model === 'pro'),
  };
  const touched = [...new Set(made.map((r) => r.idx))].sort((a, b) => a - b);
  const verdict = {
    stuck: summaryError !== null || extractResults.some((r) => !(r as { ok: boolean }).ok),
    everyChapterAccounted: rows.every((r) => r.result !== '没有记录'),
    onlyTargetsTouched: JSON.stringify(touched) === JSON.stringify(targets),
    placeholders: rows.filter((r) => r.result === '占位').map((r) => r.idx),
    viaPro: rows.filter((r) => r.result === 'Pro 做成').map((r) => r.idx),
    viaFlash: rows.filter((r) => r.result === '原模型做成').map((r) => r.idx),
    trackerSummaryCalls: tracker.summaryCalls, trackerExtractCalls: tracker.extractCalls, trackerEstUsd: tracker.usd, capHit: tracker.capHit,
  };
  writeJson(resultFile, { at: new Date().toISOString(), dry, peak: isPeak(new Date()), summarySeconds, verdict, usage, rows, extractResults, calls });

  for (const r of rows) console.log(`${String(r.idx).padStart(3)} ${r.result.padEnd(6)} ${String(r.chars).padStart(4)} 字  $${r.usd.toFixed(4)}  ${r.calls.join(' → ')}`);
  for (const r of extractResults) console.log(JSON.stringify(r));
  console.log(JSON.stringify(verdict));
  console.log(JSON.stringify(usage));
  console.log(`写了 ${resultFile}`);
}
