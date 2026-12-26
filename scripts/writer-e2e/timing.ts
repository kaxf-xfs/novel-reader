/**
 * 量时序（开发用，只读）：手机端「进一本书」「进一个存档」各发了哪些请求、串行还是并行、
 * 各自多久多大。只发 GET；输出只有路径、耗时、字节数，不打印内容。
 *
 * 用法：
 *   npx esbuild scripts/writer-e2e/timing.ts --bundle --platform=node --outfile=<临时目录>/timing.cjs
 *   node <临时目录>/timing.cjs http://localhost:3000 [novelId] [存档个数]
 */

import { InMemorySettingsGateway } from '../../src/lib/settings/store';
import { WriterApi } from '../../src/lib/writer/api';
import { WriterClient } from '../../src/lib/writer/client';
import { sanitizeWriterConfig } from '../../src/lib/writer/config';
import { WriterMemory } from '../../src/lib/writer/memory';
import { StoryController } from '../../src/lib/writer/storyController';
import type { Transport } from '../../src/lib/writer/transport';
import { createFetchTransport } from './nodeTransport';

const [baseUrl = 'http://localhost:3000', novelArg = '', countArg = '3'] = process.argv.slice(2);

let t0 = Date.now();
const log: string[] = [];
const timed = (inner: Transport): Transport => async (req) => {
  if (req.method !== 'GET') throw new Error(`只读脚本不该发 ${req.method}`);
  const path = req.url.replace(baseUrl, '').replace(/sessionId=[^&]+/, 'sessionId=…').replace(/novelId=[^&]+/, 'novelId=…');
  const start = Date.now() - t0;
  try {
    const res = await inner(req);
    log.push(`  ${String(start).padStart(6)}ms → ${String(Date.now() - t0).padStart(6)}ms  ${res.status}  ${(res.text.length / 1024).toFixed(1).padStart(7)} KB  ${path}`);
    return res;
  } catch (e) {
    log.push(`  ${String(start).padStart(6)}ms → ${String(Date.now() - t0).padStart(6)}ms  失败(${(e as Error).message})  ${path}`);
    throw e;
  }
};

function flush(title: string) {
  console.log(`${title}（共 ${Date.now() - t0} 毫秒）`);
  for (const l of log) console.log(l);
  log.length = 0;
}

async function main() {
  const config = sanitizeWriterConfig({ servers: [{ id: 'local', label: '', url: baseUrl }] });
  const client = new WriterClient({ transport: timed(createFetchTransport()), getConfig: () => config });
  const api = new WriterApi(client);
  const memory = new WriterMemory(new InMemorySettingsGateway());

  t0 = Date.now();
  const novels = await api.listNovels();
  flush('首页：探路 + 小说列表');
  const novel = novels.find((n) => n.id === novelArg) ?? novels[0];

  t0 = Date.now();
  const sessions = await api.listSessions(novel.id);
  flush(`进一本书（${sessions.length} 个存档）`);
  sessions.sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));

  for (const s of sessions.slice(0, Number(countArg) || 3)) {
    t0 = Date.now();
    const c = new StoryController({ api, memory, ctx: { novelId: novel.id, sessionId: s.id } });
    await c.open();
    await new Promise((r) => setTimeout(r, 30));
    // 等「翻运行记录找卡」做完
    for (let i = 0; i < 200 && log.length > 0 && /workflow-logs$|workflow-logs\?novelId=…&sessionId=…$/.test(log[log.length - 1]); i++) {
      await new Promise((r) => setTimeout(r, 50));
    }
    const st = c.getState();
    c.dispose();
    flush(`进一个存档 → ${st.loadError ? "出错 " + (st.loadError as { kind?: string }).kind : st.phase.kind}，${st.chapters.length} 章`);
  }
}

main().catch((e) => {
  console.error('出错：', e instanceof Error ? e.message : e);
  process.exit(1);
});
