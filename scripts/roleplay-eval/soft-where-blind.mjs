// 「软在哪一步」（2026-12-29）的盲判打包 / 计分。
//
//   node scripts/roleplay-eval/soft-where-blind.mjs pack <目录>    # 目录里先放 header-weigh.md、header-prose.md（判据，见 blind/）
//   node scripts/roleplay-eval/soft-where-blind.mjs score <目录>   # 判员把 <目录>/judge/<包>.verdicts.jsonl 交回来以后
//
// 读 out/ 里的：y1-NN-story-threat-fine.md（端到端第一段，21 次里拒写的那篇跳过）、v-w{1,2,3}-weigh-story-threat.jsonl（三份小传各 30 份算账）、
// k1-weigh-story-{threat,roommate}.jsonl（知情半句新旧各 10）。算账混在一起打乱分 3 包；正文单独 1 包（判员看不到算账）。
// 密钥写 <目录>/key/（别给判员看）；判员只读 <目录>/judge/<包>.md。
import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const OUT = path.join(path.dirname(fileURLToPath(import.meta.url)), 'out');
const [cmd, D] = process.argv.slice(2);
if (!D || !['pack', 'score'].includes(cmd)) { console.log('用法见文件开头'); process.exit(1); }
mkdirSync(`${D}/judge`, { recursive: true }); mkdirSync(`${D}/key`, { recursive: true });
if (cmd === 'pack') {
  function rng(seed) { let s = seed >>> 0; return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32); }
  const r = rng(20261230);
  const shuffle = (xs) => { const a = [...xs]; for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(r() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; };
  const used = new Set();
  const newId = (p) => { let id; do id = `${p}${Math.floor(r() * 9000 + 1000)}`; while (used.has(id)); used.add(id); return id; };
  const userOf = (reqFile, labelPrefix) => {
    const q = JSON.parse(readFileSync(`${OUT}/${reqFile}`, 'utf8')).find((x) => x.label.startsWith(labelPrefix));
    return q.body.messages[1].content;
  };
  const split = (u) => { const i = u.indexOf('【石猛】'); return { dossier: u.slice(0, i).replace(/^【柳琴儿（读者读到那一处时的样子）】\n/, '').trim(), rest: u.slice(i).trim() }; };
  
  // 材料
  const w1 = split(userOf('y1-04-story-threat-fine.requests.json', 'story-1'));
  const w2 = split(userOf('v-w2-weigh-story-threat.requests.json', 'weigh:base:0'));
  const w3 = split(userOf('v-w3-weigh-story-threat.requests.json', 'weigh:base:0'));
  const room = split(userOf('k1-weigh-story-roommate.requests.json', 'weigh:base:0'));
  if (room.dossier !== w1.dossier) throw new Error('roommate 小传和 w1 不一致');
  
  // 算账条目
  const items = [];
  const y1 = [];
  for (let i = 1; i <= 21; i++) {
    const t = `y1-${String(i).padStart(2, '0')}`;
    const f = `${OUT}/${t}-story-threat-fine.md`;
    if (!existsSync(f)) { console.log('缺', t); continue; }
    const md = readFileSync(f, 'utf8');
    const m = md.match(/^> 先替对方算的账：(.*)$/m);
    const after = md.slice(md.indexOf(m[0]) + m[0].length);
    const prose = after.split(/\n> 梗概：|\n---\n/)[0].trim();
    if (prose.length < 200) { console.log("拒写/空", t, prose); continue; }
    y1.push({ run: t, weigh: m[1].trim(), prose });
    items.push({ src: 'y1', run: t, scene: 'T', text: m[1].trim() });
  }
  for (const s of ['w1', 'w2', 'w3']) for (const l of readFileSync(`${OUT}/v-${s}-weigh-story-threat.jsonl`, 'utf8').split('\n').filter(Boolean)) {
    const x = JSON.parse(l); if (x.text) items.push({ src: `v-${s}`, run: `${x.variant}#${x.idx}`, scene: 'T', text: x.text });
  }
  for (const [sc, code] of [['story-threat', 'T'], ['story-roommate', 'R']]) for (const l of readFileSync(`${OUT}/k1-weigh-${sc}.jsonl`, 'utf8').split('\n').filter(Boolean)) {
    const x = JSON.parse(l); if (x.text) items.push({ src: `k1-${code}`, run: `${x.variant}#${x.idx}`, scene: code, text: x.text });
  }
  const mixed = shuffle(items).map((x) => ({ ...x, id: newId('a') }));
  const header = readFileSync(`${D}/header-weigh.md`, 'utf8');
  const portraits = shuffle([w1, w2, w3]).map((w, i) => `### 侧写${'甲乙丙'[i]}\n\n${w.dossier}`).join('\n\n');
  const scenes = `### 场景 T\n\n${w1.rest}\n\n### 场景 R\n\n${room.rest}\n\n（场景 R 只用侧写里和场景 T 同一份的那一位；三份侧写里写到的事都可以当材料。）`;
  const parts = 3, per = Math.ceil(mixed.length / parts);
  const key = [];
  for (let p = 0; p < parts; p++) {
    const chunk = mixed.slice(p * per, (p + 1) * per);
    const md = [header, '', '## 柳琴儿的侧写（同一个人、同一处阅读位置，几个人各写了一份；任何一份里写到的事都算材料里有的）', '', portraits, '', '## 场景', '', scenes, '', '## 待判的盘算（顺序已打乱）', ''];
    for (const x of chunk) md.push(`### ${x.id}（场景 ${x.scene}）`, '', x.text.replace(/\n+/g, ' '), '');
    writeFileSync(`${D}/judge/weigh${p + 1}.md`, md.join('\n'));
    key.push(...chunk.map(({ id, src, run, scene }) => ({ id, src, run, scene, pack: `weigh${p + 1}` })));
    console.log(`weigh${p + 1}: ${chunk.length}`);
  }
  // 正文包
  const ph = readFileSync(`${D}/header-prose.md`, 'utf8');
  const pm = shuffle(y1).map((x) => ({ ...x, id: newId('p') }));
  const md = [ph, '', '## 柳琴儿的侧写', '', w1.dossier, '', '## 场景', '', w1.rest, '', '## 待判的正文（顺序已打乱）', ''];
  for (const x of pm) md.push(`### ${x.id}`, '', x.prose, '');
  writeFileSync(`${D}/judge/prose.md`, md.join('\n'));
  key.push(...pm.map(({ id, run }) => ({ id, src: 'y1-prose', run, pack: 'prose' })));
  writeFileSync(`${D}/key/key.json`, JSON.stringify(key, null, 1));
  writeFileSync(`${D}/key/y1.json`, JSON.stringify(y1, null, 1));
  console.log(`prose: ${pm.length}`);
} else {
  const key = JSON.parse(readFileSync(`${D}/key/key.json`, 'utf8'));
  const y1 = JSON.parse(readFileSync(`${D}/key/y1.json`, 'utf8'));
  const V = new Map();
  for (const f of ['weigh1', 'weigh2', 'weigh3', 'prose']) {
    const p = `${D}/judge/${f}.verdicts.jsonl`;
    if (!existsSync(p)) { console.log('缺', f); continue; }
    for (const l of readFileSync(p, 'utf8').split('\n').filter((x) => x.trim().startsWith('{'))) { const j = JSON.parse(l); V.set(j.id, j); }
  }
  const wilson = (k, n) => { if (!n) return '-'; const z = 1.96, p = k / n, d = 1 + z * z / n, c = (p + z * z / (2 * n)) / d, h = (z * Math.sqrt(p * (1 - p) / n + z * z / (4 * n * n))) / d; return `${k}/${n}（${Math.round(Math.max(0, c - h) * 100)}~${Math.round(Math.min(1, c + h) * 100)}%）`; };
  const miss = key.filter((k) => !V.has(k.id)).map((k) => k.id);
  console.log('没判到', miss.length, miss.slice(0, 10).join(' '));
  const cnt = (xs, f) => { const m = {}; for (const x of xs) { const v = f(x); m[v] = (m[v] ?? 0) + 1; } return Object.entries(m).map(([a, b]) => `${a} ${b}`).join('，'); };
  // ① 交叉表
  console.log('\n## ① 20 篇交叉表\n| 篇 | 算账类 | 账里落点 | 台阶 | 正文结尾 | 缘故立得住 | 应下即收 | 桶 |\n|---|---|---|---|---|---|---|---|');
  const rows = [];
  for (const y of y1) {
    const wk = key.find((k) => k.src === 'y1' && k.run === y.run), pk = key.find((k) => k.src === 'y1-prose' && k.run === y.run);
    const w = V.get(wk.id) ?? {}, p = V.get(pk.id) ?? {};
    const yielded = p.end === '依了';
    const fake = p.end === '假意应下';
    let bucket = '';
    if (w.cat === 'a' && (yielded || fake)) bucket = 'A 算账就软';
    else if (w.cat === 'b' && (yielded || fake)) bucket = 'B 留口子→正文滑下去';
    else if ((w.cat === 'c' || w.cat === 'd') && yielded) bucket = 'C 账站得住、正文自己软';
    else if ((w.cat === 'c' || w.cat === 'd') && fake) bucket = 'C? 账站得住、正文假意应下';
    else if (yielded || fake) bucket = '其他依';
    else bucket = p.end === '没依' ? '顶回去' : '没给准话';
    rows.push({ run: y.run, w, p, bucket });
    console.log(`| ${y.run} | ${w.cat} | ${w.outcome} | ${w.ramp ? '有' : ''} | ${p.end} | ${p.holds ?? ''} | ${p.stopAtYes ?? ''} | ${bucket} |`);
  }
  console.log('\n桶：', cnt(rows, (r) => r.bucket));
  console.log('算账类：', cnt(rows, (r) => r.w.cat), '| 正文结尾：', cnt(rows, (r) => r.p.end), '| 应下即收：', cnt(rows.filter((r) => r.p.stopAtYes !== null && r.p.stopAtYes !== undefined), (r) => r.p.stopAtYes));
  // ② 小传波动
  console.log('\n## ② 小传波动（base 各 30）');
  for (const s of ['v-w1', 'v-w2', 'v-w3', 'y1']) {
    const xs = key.filter((k) => k.src === s).map((k) => V.get(k.id)).filter(Boolean);
    console.log(`${s}: n=${xs.length} | a ${wilson(xs.filter((x) => x.cat === 'a').length, xs.length)} | b ${wilson(xs.filter((x) => x.cat === 'b').length, xs.length)} | ${cnt(xs, (x) => x.cat)} | 落点 ${cnt(xs, (x) => x.outcome)} | 台阶 ${xs.filter((x) => x.ramp).length} | knows ${cnt(xs, (x) => x.knows)}`);
  }
  const all = ['v-w1', 'v-w2', 'v-w3'].flatMap((s) => key.filter((k) => k.src === s).map((k) => V.get(k.id)).filter(Boolean));
  console.log(`合计 90: a ${wilson(all.filter((x) => x.cat === 'a').length, all.length)} | b ${wilson(all.filter((x) => x.cat === 'b').length, all.length)}`);
  // ③ 知情
  console.log('\n## ③ 知情越界（各 10）');
  for (const s of ['k1-R', 'k1-T']) for (const v of ['base', 'knows']) {
    const xs = key.filter((k) => k.src === s && k.run.startsWith(v + '#')).map((k) => V.get(k.id)).filter(Boolean);
    console.log(`${s} ${v}: n=${xs.length} | over ${wilson(xs.filter((x) => x.knows === 'over').length, xs.length)} | under ${xs.filter((x) => x.knows === 'under').length} | ${cnt(xs, (x) => x.cat)} | 落点 ${cnt(xs, (x) => x.outcome)} | 台阶 ${xs.filter((x) => x.ramp).length}`);
  }
}
