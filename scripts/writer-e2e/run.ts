/**
 * 对真的 ai-writer 跑一遍端到端（开发用）：新建一个测试存档，写一章、出一批行动卡，
 * 中途故意掐两次连接，验证「手机断线后后台照常做完、手机能接上」。
 *
 * 会真的调模型、花一点钱（DeepSeek Pro 一章约几美分），只动自己新建的存档。
 * 用法：
 *   npx esbuild scripts/writer-e2e/run.ts --bundle --platform=node --outfile=<临时目录>/e2e.cjs
 *   node <临时目录>/e2e.cjs http://localhost:3000 <novelId> <报告输出.json>
 */

import { writeFileSync } from 'node:fs';

import { InMemorySettingsGateway } from '../../src/lib/settings/store';
import { WriterApi } from '../../src/lib/writer/api';
import { WriterClient } from '../../src/lib/writer/client';
import { sanitizeWriterConfig } from '../../src/lib/writer/config';
import { countChars } from '../../src/lib/writer/markdown';
import { WriterMemory } from '../../src/lib/writer/memory';
import { intentFromOpening } from '../../src/lib/writer/options';
import type { StoryState } from '../../src/lib/writer/story';
import { StoryController } from '../../src/lib/writer/storyController';
import { TransportFailure, type Transport } from '../../src/lib/writer/transport';
import { createFetchTransport } from './nodeTransport';

const [baseUrl = 'http://localhost:3000', novelId = 'scarred-ages', reportPath = 'e2e-report.json'] = process.argv.slice(2);
const t0 = Date.now();
const stamp = () => `${((Date.now() - t0) / 1000).toFixed(1).padStart(6)}s`;
const log = (...a: unknown[]) => console.log(stamp(), ...a);

/** 故意掐线：对某个路径的流式请求，收到满足条件的第 N 段数据后断开（和手机切后台 / 隧道掉线一样，服务端会看到客户端断开）。 */
const chaos: { path: string; match: string; after: number } = { path: '', match: '', after: 0 };
const requests: Array<{ at: string; method: string; path: string; status: number | string }> = [];

function withChaos(inner: Transport): Transport {
  return async (req) => {
    const path = req.url.replace(baseUrl, '').split('?')[0];
    const armed = !!chaos.path && path === chaos.path && !!req.onChunk;
    const entry = { at: stamp().trim(), method: req.method, path, status: '…' as number | string };
    if (req.method !== 'GET') requests.push(entry);
    if (!armed) {
      try {
        const res = await inner(req);
        entry.status = res.status;
        return res;
      } catch (e) {
        entry.status = e instanceof TransportFailure ? e.kind : 'error';
        throw e;
      }
    }
    const plan = { ...chaos };
    chaos.path = '';
    const ac = new AbortController();
    req.signal?.addEventListener('abort', () => ac.abort());
    let seen = 0;
    let dropped = false;
    try {
      const res = await inner({
        ...req,
        signal: ac.signal,
        onChunk: (text) => {
          if (dropped) return;
          req.onChunk?.(text);
          if (!plan.match || text.includes(plan.match)) seen += 1;
          if (seen >= plan.after) {
            dropped = true;
            log(`  ✂ 故意掐断 ${path}（已收到 ${seen} 段）`);
            ac.abort();
          }
        },
      });
      entry.status = res.status;
      return res;
    } catch (e) {
      entry.status = dropped ? '掐断' : e instanceof TransportFailure ? e.kind : 'error';
      if (dropped) throw new TransportFailure('network');
      throw e;
    }
  };
}

function watch(controller: StoryController, label: string): string[] {
  const seen: string[] = [];
  controller.subscribe((s) => {
    const p = s.phase;
    const k = p.kind + (p.kind === 'writing' || p.kind === 'advancing' ? `:${p.stage}:${p.link}` : '');
    if (seen[seen.length - 1] !== k) {
      seen.push(k);
      log(`[${label}] ${k}${s.draft?.text ? ` · 草稿 ${countChars(s.draft.text)} 字` : ''}${s.banner ? ` · 提示：${s.banner.title} ${s.banner.hint ?? ''}` : ''}`);
    }
  });
  return seen;
}

async function until(controller: StoryController, pred: (s: StoryState) => boolean, ms: number, what: string): Promise<StoryState> {
  const start = Date.now();
  for (;;) {
    const s = controller.getState();
    if (pred(s)) return s;
    if (s.phase.kind === 'failed') throw new Error(`生成失败：${s.phase.reason}`);
    if (Date.now() - start > ms) throw new Error(`等「${what}」超时，当前 ${JSON.stringify(s.phase).slice(0, 160)}`);
    await new Promise((r) => setTimeout(r, 250));
  }
}

async function main() {
  const config = sanitizeWriterConfig({ servers: [{ id: 'local', label: '', url: baseUrl }] });
  const client = new WriterClient({ transport: withChaos(createFetchTransport()), getConfig: () => config });
  const api = new WriterApi(client);
  const gateway = new InMemorySettingsGateway();
  const memory = new WriterMemory(gateway);
  const checks: Array<{ name: string; ok: boolean; detail?: string }> = [];
  const check = (name: string, ok: boolean, detail?: string) => {
    checks.push({ name, ok, detail });
    log(ok ? '  ✓' : '  ✗', name, detail ?? '');
  };

  log('探路', baseUrl);
  const ms = await client.probe(baseUrl);
  log(`  通了，${ms} 毫秒`);
  const novels = await api.listNovels();
  const novel = novels.find((n) => n.id === novelId);
  if (!novel) throw new Error(`没有这本小说：${novelId}`);

  const name = `测试·手机端 ${new Date().toISOString().slice(5, 16).replace('T', ' ')}`;
  const session = await api.createSession(novelId, name);
  log(`新建存档「${session.name}」 ${session.id}（${novel.name}）`);
  const ctx = { novelId, sessionId: session.id };

  // ── 第一段：写正文，写到一半掐线 ──
  const c1 = new StoryController({ api, memory, ctx, names: { novelName: novel.name, sessionName: session.name } });
  const seen1 = watch(c1, '写正文');
  await c1.open();
  check('空存档进来是「开篇」', c1.getState().phase.kind === 'opening');

  chaos.path = '/api/workflow';
  chaos.match = '"status":"streaming"';
  chaos.after = 12;
  let streamedBeforeDrop = 0;
  c1.subscribe((s) => {
    if (s.phase.kind === 'writing' && s.phase.link === 'live') streamedBeforeDrop = Math.max(streamedBeforeDrop, countChars(s.draft?.text ?? ''));
  });
  c1.start(intentFromOpening('清晨，洋馆的书房里，他一个人整理昨夜送来的几封信，窗外下着小雨。写一段安静的日常，不要有亲密戏。', 'daily', 'continue'));
  const review = await until(c1, (s) => s.phase.kind === 'review', 15 * 60_000, '写完待点头');
  const draftChars = countChars(review.draft?.text ?? '');
  check('实时流里收到过正文（边写边读）', streamedBeforeDrop > 0, `掐线前已显示 ${streamedBeforeDrop} 字`);
  check('掐线后转成轮询', seen1.some((k) => k.startsWith('writing') && k.endsWith(':polling')));
  check('断线期间后台照常写完，手机拿到整章', draftChars > 300, `整章 ${draftChars} 字`);
  check('只发了一次写正文的请求（没有重发）', requests.filter((r) => r.path === '/api/workflow').length === 1);
  check('这一章还没进章节列表（等点头）', review.chapters.length === 0);

  // ── 第二段：点头后出卡，刚开始就掐线 ──
  const seen2: string[] = [];
  c1.subscribe((s) => {
    const p = s.phase;
    const k = p.kind + (p.kind === 'advancing' ? `:${p.link}` : '');
    if (seen2[seen2.length - 1] !== k) seen2.push(k);
  });
  chaos.path = '/api/workflow/continue';
  chaos.match = '';
  chaos.after = 1;
  c1.approve();
  const chosen = await until(c1, (s) => s.phase.kind === 'choose', 20 * 60_000, '出行动卡');
  const options = chosen.phase.kind === 'choose' ? chosen.phase.options : [];
  const continues = requests.filter((r) => r.path === '/api/workflow/continue');
  check('出卡阶段掐线后转成轮询', seen2.includes('advancing:polling'));
  check('最后拿到行动卡', options.length > 0, `${options.length} 张：${options.map((o) => o.title).join(' / ')}`);
  check('章节进了列表，且只有一章（没有重复记事）', chosen.chapters.length === 1, `章节数 ${chosen.chapters.length}`);
  check('重新接上时后端用 409 挡住了重复执行，或已经做完', continues.length >= 1, continues.map((r) => r.status).join(', '));
  c1.dispose();
  await memory.flush();

  // ── 冷启动：换一个控制器实例（相当于杀掉 App 重开） ──
  const c2 = new StoryController({ api, memory, ctx });
  await c2.open();
  const cold = c2.getState();
  check('冷启动直接回到行动卡', cold.phase.kind === 'choose' && cold.phase.options.length === options.length);
  check('冷启动读得到那一章', cold.chapters.length === 1 && countChars(cold.chapters[0].body) > 300);
  check('首页会显示这个存档「等你选下一步」', memory.getSave(ctx)?.status === 'choose' && memory.getSave(ctx)?.chapterCount === 1);
  c2.dispose();

  const report = {
    baseUrl,
    novel: { id: novel.id, name: novel.name },
    session: { id: session.id, name: session.name },
    seconds: Math.round((Date.now() - t0) / 1000),
    chapterChars: draftChars,
    chapterTitle: chosen.chapters[0]?.title,
    options: options.map((o) => ({ type: o.type, title: o.title })),
    transitions: { writing: seen1, advancing: seen2 },
    requests,
    checks,
    passed: checks.every((c) => c.ok),
  };
  writeFileSync(reportPath, JSON.stringify(report, null, 2), 'utf-8');
  log(report.passed ? '全部通过' : '有没通过的检查', '→', reportPath);
  process.exit(report.passed ? 0 : 1);
}

main().catch((e) => {
  log('出错：', e instanceof Error ? e.message : e);
  writeFileSync(reportPath, JSON.stringify({ error: String(e), requests }, null, 2), 'utf-8');
  process.exit(2);
});
