// 只改了出卡提示词时，不用把整篇番外重写一遍：把 out/ 里存下来的出卡请求（*.requests.json 里 cards-* 那几条）
// 原样重发，只把 system 换成现在 prompts.ts 里的出卡提示词。正文、小传、前文都和当时一样，比的就是提示词。
// 一次出卡约 $0.005（DeepSeek Pro，不思考）。花费记进同一本账（out/cost-ledger.json）。
//
// 用法（Git Bash，仓库根目录）：
//   node scripts/roleplay-eval/cards-retest.mjs <标签> <out 里的 requests.json 文件名>...
// 产出：out/cards-retest-<标签>.md
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const outDir = path.join(here, 'out');
const esbuildPath = path.join(here, '..', 'ui-preview', 'node_modules', 'esbuild', 'lib', 'main.js');
if (!existsSync(esbuildPath)) {
  console.error('找不到 esbuild：先到 scripts/ui-preview 里跑一次 npm install。');
  process.exit(1);
}
const [tag, ...files] = process.argv.slice(2);
if (!tag || files.length === 0) {
  console.error('用法：node scripts/roleplay-eval/cards-retest.mjs <标签> <requests.json>...');
  process.exit(1);
}
const { build } = await import(pathToFileURL(esbuildPath).href);
const bundle = path.join(outDir, `cards-retest.bundle.${process.pid}.mjs`);
await build({ entryPoints: [path.join(here, 'cards-entry.ts')], bundle: true, platform: 'node', format: 'esm', outfile: bundle, logLevel: 'warning' });
let cardsMessages;
try {
  ({ cardsMessages } = await import(pathToFileURL(bundle).href));
} finally {
  rmSync(bundle, { force: true });
}

// key：和 entry.ts 同一个来源，不打印。
const keyFile = process.env.DEEPSEEK_KEY_FILE ?? 'D:/Games/API_KEY.txt';
const keyLines = readFileSync(keyFile, 'utf8').split(/\r?\n/);
const keyLine = keyLines.find((l) => /^\s*deepseek\(latest\)/i.test(l)) ?? keyLines.find((l) => /deepseek/i.test(l)) ?? '';
const key = keyLine.slice(keyLine.indexOf(':') + 1).trim();
if (!key.startsWith('sk-')) throw new Error('没能从 key 文件里取到 sk- 开头的 key');

const jobs = [];
for (const f of files) {
  const reqs = JSON.parse(readFileSync(path.join(outDir, path.basename(f)), 'utf8'));
  for (const r of reqs) if (r.label.startsWith('cards')) jobs.push({ f: path.basename(f), r });
}

// 出卡的 system 只用到书名和两个人的名字：从当时的 system 里取出来，用现在的提示词重拼。
const usage = [];
const results = await Promise.all(
  jobs.map(async ({ f, r }) => {
    const old = r.body.messages[0].content;
    const names = /番外写的是(.+?)和(.+?)，读者代入的是/.exec(old);
    const book = /《(.+?)》/.exec(old);
    if (!names || !book) return [`### ${f} ${r.label}`, '（认不出当时的出卡请求，跳过）', ''];
    const ctx = {
      bookTitle: book[1], chapters: [], recent: '', personaDossier: null,
      target: { name: names[2], sections: {}, runs: [], quotes: [] },
      persona: { kind: 'custom', name: names[1], note: '' },
    };
    const system = cardsMessages(ctx, [{ role: 'assistant', kind: 'prose', text: 'x', status: 'done' }])[0].content;
    const body = { ...r.body, stream: false, messages: [{ role: 'system', content: system }, ...r.body.messages.slice(1)] };
    delete body.stream_options;
    const t0 = Date.now();
    const res = await fetch('https://api.deepseek.com/chat/completions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
      body: JSON.stringify(body),
    });
    if (!res.ok) return [`### ${f} ${r.label}`, `（请求失败：HTTP ${res.status}）`, ''];
    const j = await res.json();
    const u = j.usage ?? {};
    const hit = u.prompt_cache_hit_tokens ?? 0;
    const miss = u.prompt_cache_miss_tokens ?? 0;
    const out = u.completion_tokens ?? 0;
    // Pro 标价（美元 / 百万 token），不算高峰翻倍——高峰时段实际花费会是这里的两倍。
    usage.push({ model: j.model ?? body.model, hit, miss, out, reasoning: 0, usd: (hit * 0.022 + miss * 0.66 + out * 1.98) / 1e6, ms: Date.now() - t0, label: 'cards-retest' });
    const text = j.choices?.[0]?.message?.content ?? '';
    let cards = [];
    let read = '';
    try {
      const o = JSON.parse(text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1));
      cards = o.cards ?? [];
      read = typeof o.read === 'string' ? o.read : '';
    } catch {
      return [`### ${f} ${r.label}`, '（坏 JSON）', ''];
    }
    return [`### ${f} ${r.label}`, ...(read ? [`> 局面：${read}`] : []), ...cards.map((c, i) => `${i + 1}. **${c.title}** ${c.desc}`), ''];
  }),
);

const ledgerPath = path.join(outDir, 'cost-ledger.json');
const ledger = existsSync(ledgerPath) ? JSON.parse(readFileSync(ledgerPath, 'utf8')) : [];
writeFileSync(ledgerPath, JSON.stringify([...ledger, ...usage]));
const md = results.flat().join('\n');
writeFileSync(path.join(outDir, `cards-retest-${tag}.md`), md);
console.log(md);
console.log(`${usage.length} 次出卡，约 $${usage.reduce((n, x) => n + x.usd, 0).toFixed(4)}`);
