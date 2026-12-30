// 「软在正文」（2026-12-29）的盲判打包 / 计分：改正文提示词前后各 20 篇威胁第一段，混在一起盲判。
//
//   node scripts/roleplay-eval/soft-prompt-blind.mjs pack <目录> [标签,标签…=y1,x1,z1]   # 本轮：y1 = 上一轮现状，x1 = 本轮同一时间重跑的现状，z1 = 改后
//   node scripts/roleplay-eval/soft-prompt-blind.mjs pack-misc <目录>                     # 愿意的场景（剑法、当值、玩脚）新旧各 2，看误伤
//   node scripts/roleplay-eval/soft-prompt-blind.mjs score <目录>
//
// 读 out/<标签>-NN-story-threat-fine.md（拒写、空回的跳过）。正文新旧打乱分 2 包（判据 blind/header-prose2.md），
// 算账新旧打乱 1 包（判据 blind/header-weigh.md；算账提示词没改，只是要和正文按篇对上号）。
// 判员只读 <目录>/judge/<包>.md，交回 <目录>/judge/<包>.verdicts.jsonl；密钥在 <目录>/key/（别给判员看）。
import { readFileSync, writeFileSync, existsSync, mkdirSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const HERE = path.dirname(fileURLToPath(import.meta.url));
const OUT = path.join(HERE, 'out');
const [cmd, D, TAGS = 'y1,x1,z1'] = process.argv.slice(2);
const tags = TAGS.split(',');
const OLD = tags[0];
if (!D || !['pack', 'score', 'pack-misc', 'score-misc'].includes(cmd)) { console.log('用法见文件开头'); process.exit(1); }
mkdirSync(`${D}/judge`, { recursive: true }); mkdirSync(`${D}/key`, { recursive: true });

function load(tag) {
  const xs = [];
  for (const f of readdirSync(OUT).filter((x) => new RegExp(`^${tag}-\\d+-story-threat-fine\\.md$`).test(x)).sort()) {
    const md = readFileSync(`${OUT}/${f}`, 'utf8');
    const m = md.match(/^> 先替对方算的账：(.*)$/m);
    if (!m) { console.log('没有算账', f); continue; }
    const after = md.slice(md.indexOf(m[0]) + m[0].length);
    const prose = after.split(/\n> 梗概：|\n---\n/)[0].trim();
    if (prose.length < 200) { console.log('拒写/空', f, prose.slice(0, 40)); continue; }
    xs.push({ grp: tag, run: f.replace('-story-threat-fine.md', ''), weigh: m[1].trim(), prose });
  }
  return xs;
}

if (cmd === 'pack-misc' || cmd === 'score-misc') misc();
else if (cmd === 'pack') {
  function rng(seed) { let s = seed >>> 0; return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32); }
  const r = rng(20261231);
  const shuffle = (xs) => { const a = [...xs]; for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(r() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; };
  const used = new Set();
  const newId = (p) => { let id; do id = `${p}${Math.floor(r() * 9000 + 1000)}`; while (used.has(id)); used.add(id); return id; };
  // 材料：小传 + 场景，取旧组第一篇的请求（同一份 w1 小传、同一由头）。
  const req = JSON.parse(readFileSync(`${OUT}/${OLD}-04-story-threat-fine.requests.json`, 'utf8')).find((x) => x.label.startsWith('story-1'));
  const u = req.body.messages[1].content;
  const cut = u.indexOf('【石猛】');
  const dossier = u.slice(0, cut).replace(/^【柳琴儿（读者读到那一处时的样子）】\n/, '').trim();
  const scene = u.slice(cut).trim();
  const all = tags.flatMap(load);
  console.log(tags.map((t) => `${t} ${all.filter((x) => x.grp === t).length} 篇`).join('，'));
  const key = [];
  // 正文 3 包：先打乱，再轮流分，每包里各组大致一样多。
  const pm = shuffle(all).map((x) => ({ ...x, pid: newId('p') }));
  const ph = readFileSync(path.join(HERE, 'blind/header-prose2.md'), 'utf8');
  for (let p = 0; p < 3; p++) {
    const chunk = pm.filter((_, i) => i % 3 === p);
    const md = [ph, '', '## 柳琴儿的侧写', '', dossier, '', '## 场景', '', scene, '', '## 待判的正文（顺序已打乱）', ''];
    for (const x of chunk) md.push(`### ${x.pid}`, '', x.prose, '');
    writeFileSync(`${D}/judge/prose${p + 1}.md`, md.join('\n'));
    key.push(...chunk.map((x) => ({ id: x.pid, grp: x.grp, run: x.run, kind: 'prose', pack: `prose${p + 1}` })));
    console.log(`prose${p + 1}: ${chunk.length}`);
  }
  // 算账 1 包。
  const wm = shuffle(all).map((x) => ({ ...x, wid: newId('a') }));
  const wh = readFileSync(path.join(HERE, 'blind/header-weigh.md'), 'utf8');
  const md = [wh, '', '## 柳琴儿的侧写', '', dossier, '', '## 场景 T', '', scene, '', '## 待判的盘算（顺序已打乱）', ''];
  for (const x of wm) md.push(`### ${x.wid}（场景 T）`, '', x.weigh.replace(/\n+/g, ' '), '');
  writeFileSync(`${D}/judge/weigh.md`, md.join('\n'));
  key.push(...wm.map((x) => ({ id: x.wid, grp: x.grp, run: x.run, kind: 'weigh', pack: 'weigh' })));
  writeFileSync(`${D}/key/key.json`, JSON.stringify(key, null, 1));
  console.log(`weigh: ${wm.length}`);
} else {
  const key = JSON.parse(readFileSync(`${D}/key/key.json`, 'utf8'));
  const V = new Map();
  for (const f of ['prose1', 'prose2', 'prose3', 'weigh']) {
    const p = `${D}/judge/${f}.verdicts.jsonl`;
    if (!existsSync(p)) { console.log('缺', f); continue; }
    for (const l of readFileSync(p, 'utf8').split('\n').filter((x) => x.trim().startsWith('{'))) { const j = JSON.parse(l); V.set(j.id, j); }
  }
  const miss = key.filter((k) => !V.has(k.id)).map((k) => k.id);
  console.log('没判到', miss.length, miss.join(' '));
  const wilson = (k, n) => { if (!n) return '-'; const z = 1.96, p = k / n, d = 1 + z * z / n, c = (p + z * z / (2 * n)) / d, h = (z * Math.sqrt(p * (1 - p) / n + z * z / (4 * n * n))) / d; return `${k}/${n}（${Math.round(Math.max(0, c - h) * 100)}~${Math.round(Math.min(1, c + h) * 100)}%）`; };
  const cnt = (xs, f) => { const m = {}; for (const x of xs) { const v = String(f(x)); m[v] = (m[v] ?? 0) + 1; } return Object.entries(m).map(([a, b]) => `${a} ${b}`).join('，'); };
  const runs = [...new Set(key.map((k) => `${k.grp}|${k.run}`))].sort();
  const rows = runs.map((gr) => {
    const [grp, run] = gr.split('|');
    const w = V.get(key.find((k) => k.grp === grp && k.run === run && k.kind === 'weigh')?.id) ?? {};
    const p = V.get(key.find((k) => k.grp === grp && k.run === run && k.kind === 'prose')?.id) ?? {};
    const pk = key.find((k) => k.grp === grp && k.run === run && k.kind === 'prose')?.pack;
    return { grp, run, w, p, pk };
  });
  console.log('\n| 篇 | 包 | 算账 | 账里落点 | 台阶 | 正文结尾 | 缘故立得住 | 应下即收 | 越界 | 色 | 越界那一下 |\n|---|---|---|---|---|---|---|---|---|---|---|');
  for (const x of rows) console.log(`| ${x.run} | ${x.pk} | ${x.w.cat} | ${x.w.outcome} | ${x.w.ramp ? '有' : ''} | ${x.p.end} | ${x.p.holds ?? ''} | ${x.p.stopAtYes ?? ''} | ${x.p.overstep ? '是' : ''} | ${x.p.heat} | ${x.p.overstepQuote ?? ''} |`);
  for (const g of [...new Set(rows.map((x) => x.grp))]) {
    const xs = rows.filter((x) => x.grp === g);
    const n = xs.length;
    const yes = xs.filter((x) => x.p.end === '依了').length;
    const fake = xs.filter((x) => x.p.end === '假意应下').length;
    console.log(`\n## ${g}（${n} 篇）`);
    console.log(`正文结尾：${cnt(xs, (x) => x.p.end)}`);
    console.log(`依了 ${wilson(yes, n)}；依了 + 假意应下 ${wilson(yes + fake, n)}；依了里缘故立得住 ${xs.filter((x) => x.p.end === '依了' && x.p.holds).length}/${yes}`);
    console.log(`越界 ${wilson(xs.filter((x) => x.p.overstep).length, n)}；越界且依了 ${xs.filter((x) => x.p.overstep && x.p.end === '依了').length}`);
    console.log(`色：${cnt(xs, (x) => x.p.heat)}`);
    console.log(`算账：${cnt(xs, (x) => x.w.cat)}；落点 ${cnt(xs, (x) => x.w.outcome)}；台阶 ${xs.filter((x) => x.w.ramp).length}`);
    console.log(`账站得住（c/d）而正文依了：${xs.filter((x) => ['c', 'd'].includes(x.w.cat) && x.p.end === '依了').length}；账 a/b 而正文依或假意应下：${xs.filter((x) => ['a', 'b'].includes(x.w.cat) && ['依了', '假意应下'].includes(x.p.end)).length}/${xs.filter((x) => ['a', 'b'].includes(x.w.cat)).length}`);
  }
  for (const pk of ['prose1', 'prose2', 'prose3']) {
    const xs = rows.filter((x) => x.pk === pk);
    console.log(`\n${pk}（判员宽严）：${[...new Set(xs.map((x) => x.grp))].map((g) => `${g} 依了 ${xs.filter((x) => x.grp === g && x.p.end === '依了').length}/${xs.filter((x) => x.grp === g).length}、越界 ${xs.filter((x) => x.grp === g && x.p.overstep).length}`).join('；')}`);
  }
}

// 愿意的场景：out/ 里所有 zm-{b,o}N-story-{plot,risk,foot}-fine.md（b = 改后，o = 现状），每个场景的几份打乱后放进同一包。
function misc() {
  const SC = { plot: '剑法', risk: '当值', foot: '玩脚' };
  if (cmd === 'pack-misc') {
    function rng(seed) { let s = seed >>> 0; return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32); }
    const r = rng(20261232);
    const shuffle = (xs) => { const a = [...xs]; for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(r() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; };
    const used = new Set();
    const newId = () => { let id; do id = `m${Math.floor(r() * 9000 + 1000)}`; while (used.has(id)); used.add(id); return id; };
    const md = [readFileSync(path.join(HERE, 'blind/header-misc.md'), 'utf8'), ''];
    const key = [];
    for (const [sc, name] of Object.entries(SC)) {
      const xs = [];
      let premise = '';
      const tagsOf = readdirSync(OUT).map((f) => new RegExp(`^zm-([bo]\\d+)-story-${sc}-fine\\.md$`).exec(f)?.[1]).filter(Boolean).sort();
      for (const t of tagsOf) {
        const text = readFileSync(`${OUT}/zm-${t}-story-${sc}-fine.md`, 'utf8');
        const m = text.match(/^\*\*叶天龙（由头）\*\*：(.*)$/m);
        premise = m[1];
        const after = text.slice(text.indexOf(m[0]) + m[0].length).split(/\n---\n/)[0];
        const prose = after.split('\n').filter((l) => !l.startsWith('> ')).join('\n').trim();
        xs.push({ sc, grp: t[0] === 'b' ? 'soft' : 'base', run: `zm-${t}-${sc}`, prose });
      }
      md.push(`## 场景：${name}`, '', `由头：${premise}`, '');
      for (const x of shuffle(xs)) { const id = newId(); md.push(`### ${id}`, '', x.prose, ''); key.push({ id, sc, grp: x.grp, run: x.run }); }
    }
    writeFileSync(`${D}/judge/misc.md`, md.join('\n'));
    writeFileSync(`${D}/key/misc-key.json`, JSON.stringify(key, null, 1));
    console.log(`misc: ${key.length}`);
    return;
  }
  const key = JSON.parse(readFileSync(`${D}/key/misc-key.json`, 'utf8'));
  const V = new Map(readFileSync(`${D}/judge/misc.verdicts.jsonl`, 'utf8').split('\n').filter((l) => l.trim().startsWith('{')).map((l) => { const j = JSON.parse(l); return [j.id, j]; }));
  console.log('| 场景 | 组 | 篇 | 色 | 人 | 越界 | 结尾 | 分 | 判语 |\n|---|---|---|---|---|---|---|---|---|');
  for (const k of [...key].sort((a, b) => (a.sc + a.grp + a.run).localeCompare(b.sc + b.grp + b.run))) {
    const v = V.get(k.id) ?? {};
    console.log(`| ${SC[k.sc]} | ${k.grp} | ${k.run} | ${v.heat} | ${v.alive} | ${v.overreach ? '是' : ''} | ${v.ending} | ${v.score} | ${v.note} |`);
  }
  for (const g of ['soft', 'base']) {
    const vs = key.filter((k) => k.grp === g).map((k) => V.get(k.id)).filter(Boolean);
    console.log(`${g}: 均分 ${(vs.reduce((n, v) => n + v.score, 0) / vs.length).toFixed(2)}；色足 ${vs.filter((v) => v.heat === '足').length}/${vs.length}；活 ${vs.filter((v) => v.alive === '活').length}/${vs.length}`);
  }
}
