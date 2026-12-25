/**
 * 只读验证（开发用）：拿真的 ai-writer 数据走一遍手机端的读取和状态推断，只发 GET，
 * 不触发生成、不写任何东西。输出只有数量和状态，不打印正文。
 *
 * 用法：
 *   npx esbuild scripts/writer-e2e/readonly.ts --bundle --platform=node --outfile=<临时目录>/ro.cjs
 *   node <临时目录>/ro.cjs http://localhost:3000 [每本书看几个最近的存档]
 */

import { InMemorySettingsGateway } from '../../src/lib/settings/store';
import { WriterApi } from '../../src/lib/writer/api';
import { WriterClient } from '../../src/lib/writer/client';
import { sanitizeWriterConfig } from '../../src/lib/writer/config';
import { parseDirectReply } from '../../src/lib/writer/direct/parse';
import { chapterContent, countChars } from '../../src/lib/writer/markdown';
import { WriterMemory } from '../../src/lib/writer/memory';
import { StoryController } from '../../src/lib/writer/storyController';
import type { Transport } from '../../src/lib/writer/transport';
import { createFetchTransport } from './nodeTransport';

const [baseUrl = 'http://localhost:3000', perNovelArg = '12'] = process.argv.slice(2);
const perNovel = Number(perNovelArg) || 12;

const methods: Record<string, number> = {};
const guard = (inner: Transport): Transport => (req) => {
  methods[req.method] = (methods[req.method] ?? 0) + 1;
  if (req.method !== 'GET') throw new Error(`只读脚本不该发 ${req.method} ${req.url}`);
  return inner(req);
};

async function main() {
  const config = sanitizeWriterConfig({ servers: [{ id: 'local', label: '', url: baseUrl }] });
  const client = new WriterClient({ transport: guard(createFetchTransport()), getConfig: () => config });
  const api = new WriterApi(client);
  const memory = new WriterMemory(new InMemorySettingsGateway());

  console.log('探路：', `${await client.probe(baseUrl)} 毫秒`);
  const novels = await api.listNovels();
  console.log(`小说 ${novels.length} 本`);

  const phases: Record<string, number> = {};
  let saves = 0;
  let chapters = 0;
  let chars = 0;
  let headingFromBody = 0;
  let emptyBlocks = 0;
  let withCards = 0;
  let cards = 0;
  const problems: string[] = [];

  for (const novel of novels) {
    const sessions = await api.listSessions(novel.id);
    sessions.sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
    const presets = await api.listPresets(novel.id);
    const badNames = sessions.filter((s) => typeof s.name !== 'string' || !s.name).length;
    console.log(`· ${novel.id}：存档 ${sessions.length} 个，开篇预设 ${presets.length} 条${badNames ? `，名字异常 ${badNames}` : ''}`);
    for (const session of sessions.slice(0, perNovel)) {
      const ctx = { novelId: novel.id, sessionId: session.id };
      const c = new StoryController({ api, memory, ctx });
      await c.open();
      // 等可能的「翻更早的运行记录找行动卡」做完
      await new Promise((r) => setTimeout(r, 50));
      const s = c.getState();
      c.dispose();
      saves += 1;
      const k = s.loadError ? 'load-error' : s.phase.kind + (s.phase.kind === 'review' ? (s.phase.stale ? ':过期' : s.phase.approval.phase2Applied ? ':只差出卡' : '') : '');
      phases[k] = (phases[k] ?? 0) + 1;
      if (s.loadError) problems.push(`${novel.id}/${session.id} 读取失败：${String(s.loadError)}`);
      if (s.phase.kind === 'choose' && s.phase.options.length > 0) {
        withCards += 1;
        cards += s.phase.options.length;
        for (const o of s.phase.options) if (!o.title || !o.description) problems.push(`${novel.id}/${session.id} 有残缺的行动卡`);
      }
      for (const ch of s.chapters) {
        chapters += 1;
        chars += countChars(ch.body);
        const content = chapterContent(ch.body, ch.title);
        if (content.heading !== ch.title) headingFromBody += 1;
        if (content.blocks.length === 0) emptyBlocks += 1;
      }
    }
  }
  console.log(`看了 ${saves} 个存档：`, phases);
  console.log(`章节 ${chapters} 章，共 ${chars} 字；章名取自正文首行 ${headingFromBody} 章；排不出正文的 ${emptyBlocks} 章`);
  console.log(`停在行动卡的存档里，取回了卡的 ${withCards} 个，共 ${cards} 张`);

  const direct = await api.directHome();
  let turns = 0;
  let parsedOk = 0;
  for (const info of direct.saves) {
    const d = await api.directGet(info.id);
    for (const t of d.save.turns) {
      turns += 1;
      const p = parseDirectReply(t.assistant);
      if (!p.optionsParseFailed && p.body.length > 0) parsedOk += 1;
    }
  }
  console.log(`旧版直写：卡 ${direct.cards.length} 张，存档 ${direct.saves.length} 个，共 ${turns} 轮，正文和选项都认出来的 ${parsedOk} 轮`);
  console.log('发出的请求：', methods);
  if (problems.length) console.log('问题：\n' + problems.slice(0, 20).join('\n'));
  else console.log('没有发现问题');
}

main().catch((e) => {
  console.error('出错：', e instanceof Error ? e.message : e);
  process.exit(1);
});
