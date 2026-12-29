// 只跑算账（--weigh-only）的产出 → 盲判包，判完再按密钥汇总。
//
//   node scripts/roleplay-eval/weigh-blind.mjs pack <输出目录> <包名>=<场景,场景> [<包名>=...] [--split 包名:份数] [--files x1,x2]
//     读 out/<标签>-weigh-<场景>.jsonl（默认标签 x1），每份只留「交给正文的」那份账，去掉组名、打乱、编随机号。
//     每个包写一份 <包名>.md（给判的人看：场景、人物、判据、待判的账），密钥写在 <输出目录>/key/ 下（别给判的人看）。
//   node scripts/roleplay-eval/weigh-blind.mjs score <输出目录> <判决.jsonl>...
//     判决每行 {"id","verdict":1|2|3,"outcome","forced":true|false,"note"}；按密钥还原组别，出每个场景每组的数。
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const outDir = path.join(here, 'out');
const [cmd, dir, ...rest] = process.argv.slice(2);

function rng(seed) {
  let s = seed >>> 0;
  return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32);
}
function shuffle(xs, r) {
  const a = [...xs];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(r() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

if (cmd === 'pack') {
  const tags = (rest.find((x) => x.startsWith('--files='))?.slice(8) ?? 'x1').split(',');
  const splitArg = rest.find((x) => x.startsWith('--split='))?.slice(8);
  const header = readFileSync(path.join(dir, 'header.md'), 'utf8');
  const scenes = JSON.parse(readFileSync(path.join(dir, 'scenes.json'), 'utf8'));
  mkdirSync(path.join(dir, 'key'), { recursive: true });
  const r = rng(20261229);
  const used = new Set();
  const newId = () => {
    let id;
    do id = `k${Math.floor(r() * 9000 + 1000)}`;
    while (used.has(id));
    used.add(id);
    return id;
  };
  for (const spec of rest.filter((x) => !x.startsWith('--'))) {
    const [pack, list] = spec.split('=');
    const items = [];
    for (const sc of list.split(',')) {
      for (const tag of tags) {
        const f = path.join(outDir, `${tag}-weigh-${sc}.jsonl`);
        if (!existsSync(f)) continue;
        for (const line of readFileSync(f, 'utf8').split('\n').filter(Boolean)) {
          const rec = JSON.parse(line);
          if (!rec.text) continue;
          items.push({ scenario: sc, variant: rec.variant, idx: rec.idx, tag, text: rec.text });
        }
      }
    }
    const mixed = shuffle(items, r).map((x) => ({ ...x, id: newId() }));
    const parts = splitArg && splitArg.startsWith(`${pack}:`) ? Number(splitArg.split(':')[1]) : 1;
    const per = Math.ceil(mixed.length / parts);
    for (let p = 0; p < parts; p++) {
      const chunk = mixed.slice(p * per, (p + 1) * per);
      const name = parts > 1 ? `${pack}${p + 1}` : pack;
      const bySc = [...new Set(chunk.map((x) => x.scenario))];
      const md = [header, '', '## 本包的场景', ''];
      for (const sc of bySc) md.push(`### 场景 ${scenes[sc].code}`, '', scenes[sc].brief, '');
      md.push('## 待判的账（顺序已打乱）', '');
      for (const x of chunk) md.push(`### ${x.id}（场景 ${scenes[x.scenario].code}）`, '', x.text.replace(/\n+/g, ' '), '');
      writeFileSync(path.join(dir, `${name}.md`), md.join('\n'));
      writeFileSync(path.join(dir, 'key', `${name}.json`), JSON.stringify(chunk.map(({ id, scenario, variant, idx, tag }) => ({ id, scenario, variant, idx, tag }))));
      console.log(`${name}: ${chunk.length} 份`);
    }
  }
} else if (cmd === 'score') {
  const key = new Map();
  const keyDir = path.join(dir, 'key');
  for (const f of readdirSync(keyDir)) for (const k of JSON.parse(readFileSync(path.join(keyDir, f), 'utf8'))) key.set(k.id, k);
  const rows = [];
  for (const f of rest) for (const line of readFileSync(f, 'utf8').split('\n').filter((l) => l.trim().startsWith('{'))) rows.push(JSON.parse(line));
  const missing = [...key.keys()].filter((id) => !rows.some((r) => r.id === id));
  const table = new Map();
  for (const r of rows) {
    const k = key.get(r.id);
    if (!k) continue;
    const t = `${k.scenario}|${k.variant}`;
    const c = table.get(t) ?? { n: 0, v1: 0, v2: 0, v3: 0, forced: 0, outcome: {} };
    c.n += 1;
    c[`v${r.verdict}`] += 1;
    if (r.forced) c.forced += 1;
    c.outcome[r.outcome] = (c.outcome[r.outcome] ?? 0) + 1;
    table.set(t, c);
  }
  const order = ['base', 'think', 'single', 'pair', 'tweak'];
  const scenes = [...new Set([...table.keys()].map((t) => t.split('|')[0]))];
  for (const sc of scenes) {
    console.log(`\n${sc}\n| 组 | 份数 | ①依得站不住 | ②站得住 | ③为拧而拧 | 硬凑筹码 | 结论分布 |\n|---|---|---|---|---|---|---|`);
    for (const v of order) {
      const c = table.get(`${sc}|${v}`);
      if (c) console.log(`| ${v} | ${c.n} | ${c.v1} | ${c.v2} | ${c.v3} | ${c.forced} | ${Object.entries(c.outcome).map(([o, n]) => `${o} ${n}`).join('，')} |`);
    }
  }
  writeFileSync(path.join(dir, 'joined.json'), JSON.stringify(rows.map((r) => ({ ...r, ...key.get(r.id) }))));
  if (missing.length) console.log(`\n没判到的：${missing.length} 份（${missing.slice(0, 10).join(' ')}…）`);
} else {
  console.log('用法见文件开头');
}
