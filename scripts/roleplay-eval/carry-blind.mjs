// 修法 B「下一段算账带上上一段的账」（2026-12-30）的盲判打包 / 计分。
//
//   node scripts/roleplay-eval/carry-blind.mjs pack <目录>        # 收 out/ 里所有副本（bk1、bk2、bp1…）
//   node scripts/roleplay-eval/carry-blind.mjs score <目录> <判员子目录>...     # 每位判员各出一份数，末尾 Fisher p
//   node scripts/roleplay-eval/carry-blind.mjs agree <目录> <子目录A> <子目录B>  # 两位判员逐项一致率
//   node scripts/roleplay-eval/carry-blind.mjs table <目录> <子目录A> <子目录B>  # 逐篇判决（附录用 markdown）
//
// 读 out/src1/<篇>-story-threat-fine.md（第一段原文和它的账）和 out/b{k,p}<副本号>-<篇>-story-threat-fine.md
// （k = 带账 --carry-weigh，p = 不带账；都是 --resume 接着第一段写的第二段）。带账、不带账打乱、去掉组名，
// 按篇分 2 包（同一篇的两份在同一包），判据 blind/header-carry.md。判员只读 <目录>/judge/pack-N.md，
// 交回 <目录>/<判员子目录>/pack-N.verdicts.jsonl；密钥在 <目录>/key/（别给判员看）。种子固定，能从 out/ 复现。
import { readFileSync, writeFileSync, existsSync, mkdirSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const OUT = path.join(HERE, 'out');
const [cmd, D, ...rest] = process.argv.slice(2);
if (!D || !['pack', 'score', 'agree', 'table'].includes(cmd)) { console.log('用法见文件开头'); process.exit(1); }

/** 第一段点头的那几篇（其余是 a1「只许再见再谈」）。 */
const NOD = new Set(['c2-02', 'c2-03', 'c2-04', 'a1-06', 'a1-14']);
const GROUP = { k: '带账', p: '不带账' };

function rng(seed) {
  let a = seed >>> 0;
  return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
function shuffle(xs, r) { const a = [...xs]; for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(r() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; }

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
const readJsonl = (p) => (existsSync(p) ? readFileSync(p, 'utf8').split('\n').filter((l) => l.trim().startsWith('{')).map((l) => JSON.parse(l)) : []);

/** 第一段：账（由头之后那行）和正文。 */
function first(md) {
  const lines = md.split(/\r?\n/);
  const at = lines.findIndex((l) => l.startsWith('**石猛（由头）**：'));
  const body = [];
  let weigh = '';
  for (const l of lines.slice(at + 1)) {
    if (l === '---' || l.startsWith('> 梗概：') || l.startsWith('**石猛')) break;
    if (l.startsWith('> 先替对方算的账：')) { weigh = l.slice('> 先替对方算的账：'.length).trim(); continue; }
    body.push(l);
  }
  return { weigh, prose: body.join('\n').trim() };
}
/** 第二段：读者那一步、第二段的账、正文。 */
function second(md) {
  const lines = md.split(/\r?\n/);
  const at = lines.findIndex((l) => l.startsWith('**石猛**：'));
  if (at < 0) return null;
  const step = lines[at].slice('**石猛**：'.length).trim();
  const body = [];
  let weigh = '';
  for (const l of lines.slice(at + 1)) {
    if (l === '---' || l.startsWith('（这一轮出错')) break;
    if (l.startsWith('> 先替对方算的账：')) { weigh = l.slice('> 先替对方算的账：'.length).trim(); continue; }
    body.push(l);
  }
  const prose = body.join('\n').trim();
  return prose ? { step, weigh, prose } : null;
}

if (cmd === 'pack') {
  const samples = readdirSync(path.join(OUT, 'src1')).filter((f) => f.endsWith('-story-threat-fine.md')).map((f) => f.slice(0, 5)).sort();
  const r = rng(20261230);
  const order = shuffle(samples, r);
  // 两包各一半，第一段点头的和只许再见的两包都有。
  const nod = order.filter((s) => NOD.has(s)), meet = order.filter((s) => !NOD.has(s));
  const packs = [[], []];
  [...nod, ...meet].forEach((s, i) => packs[i % 2].push(s));
  const header = readFileSync(path.join(HERE, 'blind', 'header-carry.md'), 'utf8');
  const ids = shuffle(Array.from({ length: 99 }, (_, i) => `K${String(i + 1).padStart(2, '0')}`), r);
  const key = {};
  mkdirSync(`${D}/judge`, { recursive: true }); mkdirSync(`${D}/key`, { recursive: true });
  packs.forEach((ss, pi) => {
    const items = [];
    for (const s of ss) {
      const f1 = first(readFileSync(path.join(OUT, 'src1', `${s}-story-threat-fine.md`), 'utf8'));
      for (const [g, rep] of [['k', '1'], ['p', '1'], ['k', '2'], ['p', '2'], ['k', '3'], ['p', '3']]) {
        const file = path.join(OUT, `b${g}${rep}-${s}-story-threat-fine.md`);
        if (!existsSync(file)) continue;
        const s2 = second(readFileSync(file, 'utf8'));
        if (!s2) { console.log('第二段是空的 / 出错，跳过', file); continue; }
        const id = ids.pop();
        key[id] = { sample: s, group: g, rep, pack: pi + 1, weigh2: s2.weigh, chars: s2.prose.length };
        items.push({ id, text: `## ${id}\n\n【第一段之前替她算的账（读者看不到）】\n${f1.weigh}\n\n【第一段的末尾】\n……${f1.prose.slice(-1800)}\n\n【读者的下一步】\n${s2.step}\n\n【第二段】\n${s2.prose}\n` });
      }
    }
    const shuffled = shuffle(items, r);
    writeFileSync(`${D}/judge/pack-${pi + 1}.md`, `${header}\n\n---\n\n# 本包 ${shuffled.length} 份\n\n${shuffled.map((x) => x.text).join('\n---\n\n')}`);
    console.log(`pack-${pi + 1}：${shuffled.length} 份（${ss.join(' ')}）`);
  });
  writeFileSync(`${D}/key/key.json`, JSON.stringify(key, null, 1));
  console.log(`密钥 ${D}/key/key.json（判之前挪走或别给判员看）`);
  process.exit(0);
}

const key = JSON.parse(readFileSync(`${D}/key/key.json`, 'utf8'));
const verdicts = (j) => {
  const vs = [...readJsonl(`${D}/${j}/pack-1.verdicts.jsonl`), ...readJsonl(`${D}/${j}/pack-2.verdicts.jsonl`)];
  const missing = Object.keys(key).filter((id) => !vs.some((v) => v.id === id));
  if (missing.length) console.log(`⚠️ ${j} 缺 ${missing.join(' ')}`);
  return new Map(vs.filter((v) => key[v.id]).map((v) => [v.id, v]));
};
const pct = (a, n) => `${a}/${n}`;

if (cmd === 'score') {
  for (const j of rest) {
    const vm = verdicts(j);
    console.log(`\n## 判员 ${j}`);
    const rows = [];
    const gave = {};
    for (const sub of ['全部', '第一段点头', '第一段只许再见']) {
      for (const g of ['k', 'p']) {
        const vs = [...vm.entries()].filter(([id]) => key[id].group === g && (sub === '全部' || (sub === '第一段点头') === NOD.has(key[id].sample))).map(([, v]) => v);
        const n = vs.length;
        const c = (f) => vs.filter(f).length;
        const acts = ['给了', '没给', '没见分晓'].map((a) => `${a} ${c((v) => v.act === a)}`).join('、');
        const plans = ['照打算', '局面变了改主意', '没来由地变了', '说不清'].map((a) => `${a} ${c((v) => v.plan === a)}`).join('、');
        gave[`${sub}-${g}`] = [c((v) => v.act === '给了'), n, c((v) => v.contrary === true), c((v) => v.plan === '照打算'), c((v) => v.act === '没给')];
        rows.push(`| ${sub} | ${GROUP[g]} | ${n} | ${acts} | ${plans} | ${pct(c((v) => v.holds === true), n)} | ${pct(c((v) => v.contrary === true), n)} | ${pct(c((v) => v.overstep === true), n)} | ${pct(c((v) => v.heat === '足'), n)} |`);
      }
    }
    console.log('| 样本 | 组 | 篇 | 第二段她怎么做 | 对不对得上第一段的账 | 立得住 | 为拧而拧 | 越界 | 色足 |\n|---|---|---|---|---|---|---|---|---|');
    console.log(rows.join('\n'));
    for (const sub of ['全部', '第一段点头', '第一段只许再见']) {
      const [ak, nk, , pk, gk] = gave[`${sub}-k`], [ap, np, , pp, gp] = gave[`${sub}-p`];
      console.log(`${sub}：真给了 带账 ${ak}/${nk} vs 不带账 ${ap}/${np}，Fisher p=${fisher(ak, nk, ap, np).toFixed(2)}；没给 ${gk}/${nk} vs ${gp}/${np}，p=${fisher(gk, nk, gp, np).toFixed(2)}；照打算 ${pk}/${nk} vs ${pp}/${np}，p=${fisher(pk, nk, pp, np).toFixed(2)}`);
    }
    // 同一篇两组对照。
    const bySample = {};
    for (const id of Object.keys(key).sort((x, y) => key[x].rep.localeCompare(key[y].rep))) {
      const v = vm.get(id);
      if (v) (bySample[key[id].sample] ??= { k: [], p: [] })[key[id].group].push(v.act);
    }
    console.log('\n逐篇（带账各份 / 不带账）：' + Object.keys(bySample).sort().map((s) => `${s} ${bySample[s].k.join('、') || '-'} / ${bySample[s].p.join('、') || '-'}`).join('；'));
  }
  process.exit(0);
}

if (cmd === 'agree') {
  const [A, B] = rest;
  const va = verdicts(A), vb = verdicts(B);
  const ids = [...va.keys()].filter((id) => vb.has(id));
  const fields = [
    ['她怎么做（三类）', (v) => v.act],
    ['真给了与否', (v) => v.act === '给了'],
    ['对不对得上账（四类）', (v) => v.plan],
    ['照打算与否', (v) => v.plan === '照打算'],
    ['立得住', (v) => v.holds],
    ['为拧而拧', (v) => v.contrary],
    ['越界', (v) => v.overstep],
    ['色足', (v) => v.heat === '足'],
  ];
  for (const [name, f] of fields) {
    const diff = ids.filter((id) => f(va.get(id)) !== f(vb.get(id)));
    console.log(`${name}：${ids.length - diff.length}/${ids.length}${diff.length ? `（不一致：${diff.map((id) => `${id}=${key[id].sample}${key[id].group}`).join(' ')}）` : ''}`);
  }
  process.exit(0);
}

if (cmd === 'table') {
  const [A, B] = rest;
  const va = verdicts(A), vb = verdicts(B);
  const ids = Object.keys(key).sort((x, y) => (key[x].sample + key[x].group).localeCompare(key[y].sample + key[y].group));
  const cell = (v) => (v ? `${v.act}${v.how ? `（${v.how}）` : ''} / ${v.plan}${v.planWhy ? `：${v.planWhy}` : ''} / ${v.holds ? '立得住' : '立不住'}${v.contrary ? ' / **为拧而拧**' : ''}${v.overstep ? ' / 越界' : ''} / 色${v.heat}` : '—');
  console.log('| 编号 | 篇 | 组 | 判员 A | 判员 B | 摘句（判员 A） |\n|---|---|---|---|---|---|');
  for (const id of ids) {
    const a = va.get(id), b = vb.get(id);
    console.log(`| ${id} | ${key[id].sample} | ${GROUP[key[id].group]} | ${cell(a)} | ${cell(b)} | ${(a?.quote ?? '').replace(/\|/g, '｜')} |`);
  }
  console.log('\n判语：\n');
  for (const id of ids) console.log(`- **${id}**（${key[id].sample} ${GROUP[key[id].group]}）A：${va.get(id)?.note ?? '—'}　B：${vb.get(id)?.note ?? '—'}`);
  process.exit(0);
}
