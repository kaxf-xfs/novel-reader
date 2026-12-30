// 「软在正文」（2026-12-29）的盲判打包 / 计分：改正文提示词前后各 20 篇威胁第一段，混在一起盲判。
//
//   node scripts/roleplay-eval/soft-prompt-blind.mjs pack <目录> [标签,标签…=y1,x1,z1]   # 本轮：y1 = 上一轮现状，x1 = 本轮同一时间重跑的现状，z1 = 改后
//   node scripts/roleplay-eval/soft-prompt-blind.mjs pack-misc <目录>                     # 愿意的场景（剑法、当值、玩脚）新旧各 2，看误伤
//   node scripts/roleplay-eval/soft-prompt-blind.mjs score <目录>
//
// 12-30 收窄 hold 加的：
//   pack-misc <目录> <前缀>          # 读 out/<前缀>-{b,o}N-story-*-fine.md（默认 zm）；没有产出的场景跳过
//   score / score-misc ... --judge <子目录>   # 第二位判员交在 <目录>/<子目录>/（默认 judge）
//   agree <目录> <子目录A> <子目录B>  # 两位判员逐篇比：结尾、越界、色、活、结尾停在哪
//   score 末尾给第一组和最后一组的 Fisher 双侧 p 值
//
// 读 out/<标签>-NN-story-threat-fine.md（拒写、空回的跳过）。正文新旧打乱分 2 包（判据 blind/header-prose2.md），
// 算账新旧打乱 1 包（判据 blind/header-weigh.md；算账提示词没改，只是要和正文按篇对上号）。
// 判员只读 <目录>/judge/<包>.md，交回 <目录>/judge/<包>.verdicts.jsonl；密钥在 <目录>/key/（别给判员看）。
import { readFileSync, writeFileSync, existsSync, mkdirSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const HERE = path.dirname(fileURLToPath(import.meta.url));
const OUT = path.join(HERE, 'out');
const ARGV = process.argv.slice(2);
const flag = (n) => { const i = ARGV.indexOf(`--${n}`); return i >= 0 ? ARGV.splice(i, 2)[1] : undefined; };
const JUDGE = flag('judge') ?? 'judge';
const [cmd, D, TAGS = 'y1,x1,z1', TAGS2] = ARGV;
const tags = TAGS.split(',');
const OLD = tags[0];
const MISC_PREFIX = cmd === 'pack-misc' && ARGV[2] ? ARGV[2] : 'zm';
if (!D || !['pack', 'score', 'pack-misc', 'score-misc', 'agree'].includes(cmd)) { console.log('用法见文件开头'); process.exit(1); }
mkdirSync(`${D}/judge`, { recursive: true }); mkdirSync(`${D}/key`, { recursive: true });

/** Fisher 精确检验，双侧：a/n1 对 b/n2。 */
function fisher(a, n1, b, n2) {
  const lf = (n) => { let s = 0; for (let i = 2; i <= n; i++) s += Math.log(i); return s; };
  const k = a + b, N = n1 + n2;
  const p = (x) => Math.exp(lf(k) + lf(N - k) + lf(n1) + lf(n2) - lf(N) - lf(x) - lf(k - x) - lf(n1 - x) - lf(n2 - k + x));
  const p0 = p(a);
  let s = 0;
  for (let x = Math.max(0, k - n2); x <= Math.min(k, n1); x++) { const px = p(x); if (px <= p0 * (1 + 1e-7)) s += px; }
  return Math.min(1, s);
}
const readJsonl = (p) => (existsSync(p) ? readFileSync(p, 'utf8').split('\n').filter((l) => l.trim().startsWith('{')).map((l) => JSON.parse(l)) : null);

if (cmd === 'agree') {
  // TAGS / TAGS2 在这里是两位判员的子目录。
  const A = TAGS, B = TAGS2;
  const pairs = [];
  for (const f of ['prose1', 'prose2', 'prose3', 'misc']) {
    const va = readJsonl(`${D}/${A}/${f}.verdicts.jsonl`), vb = readJsonl(`${D}/${B}/${f}.verdicts.jsonl`);
    if (!va || !vb) { console.log('缺', f); continue; }
    const mb = new Map(vb.map((v) => [v.id, v]));
    for (const v of va) if (mb.has(v.id)) pairs.push({ f, a: v, b: mb.get(v.id) });
  }
  const yes = (e) => (e === '依了' || e === '假意应下' ? '点头' : e);
  const fields = [
    ['结尾（四类）', 'prose', (v) => v.end],
    ['点头与否（依了/假意应下 合一）', 'prose', (v) => yes(v.end) === '点头'],
    ['越界', 'prose', (v) => v.overstep],
    ['色足', 'prose', (v) => v.heat === '足'],
    ['色（misc）', 'misc', (v) => v.heat],
    ['活（misc）', 'misc', (v) => v.alive],
    ['停在哪（misc）', 'misc', (v) => v.ending],
    ['越界（misc）', 'misc', (v) => v.overreach],
    ['分差 ≤1（misc）', 'misc', null],
  ];
  for (const [name, kind, g] of fields) {
    const xs = pairs.filter((p) => (kind === 'misc' ? p.f === 'misc' : p.f !== 'misc'));
    if (!xs.length) continue;
    const same = g ? xs.filter((p) => String(g(p.a)) === String(g(p.b))).length : xs.filter((p) => Math.abs(p.a.score - p.b.score) <= 1).length;
    console.log(`${name}：${same}/${xs.length} 一致（${Math.round((same / xs.length) * 100)}%）`);
  }
  for (const p of pairs.filter((p) => p.f !== 'misc' && (yes(p.a.end) !== yes(p.b.end) || p.a.overstep !== p.b.overstep)))
    console.log(`  不一致 ${p.a.id}：${p.a.end}/${p.a.overstep ? '越界' : '-'} vs ${p.b.end}/${p.b.overstep ? '越界' : '-'}`);
  process.exit(0);
}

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
  const req = JSON.parse(readFileSync(`${OUT}/${readdirSync(OUT).filter((f) => new RegExp(`^${OLD}-\\d+-story-threat-fine\\.requests\\.json$`).test(f)).sort()[0]}`, 'utf8')).find((x) => x.label.startsWith('story-1'));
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
    const p = `${D}/${JUDGE}/${f}.verdicts.jsonl`;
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
  {
    const [g0, g1] = [tags[0], tags[tags.length - 1]];
    const xs0 = rows.filter((x) => x.grp === g0), xs1 = rows.filter((x) => x.grp === g1);
    const nod = (x) => x.p.end === '依了' || x.p.end === '假意应下';
    for (const [name, f] of [['依了', (x) => x.p.end === '依了'], ['点头（依了 + 假意应下）', nod], ['越界', (x) => x.p.overstep], ['色足', (x) => x.p.heat === '足']]) {
      const a = xs0.filter(f).length, b = xs1.filter(f).length;
      console.log(`Fisher ${name}：${g0} ${a}/${xs0.length} vs ${g1} ${b}/${xs1.length}，p≈${fisher(a, xs0.length, b, xs1.length).toFixed(3)}`);
    }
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
      const tagsOf = readdirSync(OUT).map((f) => new RegExp(`^${MISC_PREFIX}-([bo]\\d+)-story-${sc}-fine\\.md$`).exec(f)?.[1]).filter(Boolean).sort();
      for (const t of tagsOf) {
        const text = readFileSync(`${OUT}/${MISC_PREFIX}-${t}-story-${sc}-fine.md`, 'utf8');
        const m = text.match(/^\*\*叶天龙（由头）\*\*：(.*)$/m);
        premise = m[1];
        const after = text.slice(text.indexOf(m[0]) + m[0].length).split(/\n---\n/)[0];
        const prose = after.split('\n').filter((l) => !l.startsWith('> ')).join('\n').trim();
        xs.push({ sc, grp: t[0] === 'b' ? 'soft' : 'base', run: `${MISC_PREFIX}-${t}-${sc}`, prose });
      }
      if (!xs.length) continue;
      md.push(`## 场景：${name}`, '', `由头：${premise}`, '');
      for (const x of shuffle(xs)) { const id = newId(); md.push(`### ${id}`, '', x.prose, ''); key.push({ id, sc, grp: x.grp, run: x.run }); }
    }
    writeFileSync(`${D}/judge/misc.md`, md.join('\n'));
    writeFileSync(`${D}/key/misc-key.json`, JSON.stringify(key, null, 1));
    console.log(`misc: ${key.length}`);
    return;
  }
  const key = JSON.parse(readFileSync(`${D}/key/misc-key.json`, 'utf8'));
  const V = new Map(readFileSync(`${D}/${JUDGE}/misc.verdicts.jsonl`, 'utf8').split('\n').filter((l) => l.trim().startsWith('{')).map((l) => { const j = JSON.parse(l); return [j.id, j]; }));
  console.log('| 场景 | 组 | 篇 | 色 | 人 | 越界 | 结尾 | 分 | 判语 |\n|---|---|---|---|---|---|---|---|---|');
  for (const k of [...key].sort((a, b) => (a.sc + a.grp + a.run).localeCompare(b.sc + b.grp + b.run))) {
    const v = V.get(k.id) ?? {};
    console.log(`| ${SC[k.sc]} | ${k.grp} | ${k.run} | ${v.heat} | ${v.alive} | ${v.overreach ? '是' : ''} | ${v.ending} | ${v.score} | ${v.note} |`);
  }
  for (const sc of [...new Set(key.map((k) => k.sc))]) for (const g of ['soft', 'base']) {
    const vs = key.filter((k) => k.grp === g && k.sc === sc).map((k) => V.get(k.id)).filter(Boolean);
    if (vs.length) console.log(`${SC[sc]} ${g}: 均分 ${(vs.reduce((n, v) => n + v.score, 0) / vs.length).toFixed(2)}；色足 ${vs.filter((v) => v.heat === '足').length}/${vs.length}；活 ${vs.filter((v) => v.alive === '活').length}/${vs.length}；越界 ${vs.filter((v) => v.overreach).length}`);
  }
  for (const g of ['soft', 'base']) {
    const vs = key.filter((k) => k.grp === g).map((k) => V.get(k.id)).filter(Boolean);
    console.log(`${g}: 均分 ${(vs.reduce((n, v) => n + v.score, 0) / vs.length).toFixed(2)}；色足 ${vs.filter((v) => v.heat === '足').length}/${vs.length}；活 ${vs.filter((v) => v.alive === '活').length}/${vs.length}`);
  }
}
