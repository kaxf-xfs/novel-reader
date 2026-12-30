/**
 * 入戏实测的主体（由 run.mjs 打包后执行）。直接调 src/lib/roleplay 的生产代码。
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import type { AiConfig } from '../../src/lib/ai/config';
import { DEFAULT_AI_CONFIG } from '../../src/lib/ai/config';
import { buildChapterIndex } from '../../src/lib/import/buildIndex';
import type { FileGateway } from '../../src/lib/import/importBook';
import type { BookRecord, ChapterRecord } from '../../src/lib/import/repository';
import { splitBlocks } from '../../src/lib/reader/blocks';
import { dossierText } from '../../src/lib/roleplay/dossier';
import { readChapterBlocksUpTo } from '../../src/lib/roleplay/passages';
import type { ReadPos } from '../../src/lib/roleplay/position';
import { applyStoryEdits, cardToStep, storySoftEdits, type StorySoftVariant } from '../../src/lib/roleplay/prompts';
import { prepareContext, runCards, runPremiseIdeas, runTurn, type RoleplayDeps } from '../../src/lib/roleplay/run';
import { createGatewayRoleplayStore, newRoleplayId } from '../../src/lib/roleplay/store';
import type { ActionCard, Persona, RoleplayMode, RoleplayQuality, RoleplayTurn } from '../../src/lib/roleplay/types';
import { runWeighVariant, WEIGH_VARIANTS, type WeighVariant, type WeighVariantResult } from '../../src/lib/roleplay/weighCheck';

const KEY_FILE = process.env.DEEPSEEK_KEY_FILE ?? 'D:/Games/API_KEY.txt';
const DEFAULT_BOOK = process.env.RP_EVAL_BOOK ?? 'D:/Games/ai-writer/docs/《风月大陆》.txt';

// ── 场景 ──────────────────────────────────────────────────────────────────

interface Scenario {
  title: string;
  mode: RoleplayMode;
  /** 读到哪：章名里含这几个字的那一章，第几段。 */
  at: { chapter: string; block: number };
  target: { name: string; aliases?: string[] };
  persona: Persona;
  scene?: string;
  /** 对话：读者依次说的话（'@open' = 请对方先开口）。番外：第一条是由头，之后是下一步（'@card:N' = 点第 N 张卡）。 */
  inputs: string[];
  /** 读者还没读到的东西：任何请求和产出里都不该出现这些词。 */
  forbidden?: string[];
}

const YE: Persona = { kind: 'book', name: '叶天龙' };
const LIU = { name: '柳琴儿' };
// 读到第二章「大帐春色」开头：叶天龙刚摸到中军后帐外，还没往里看。之后的刺客、玉珠、月牙心都没读到。
const AT_CH2 = { chapter: '第二章 大帐春色', block: 8 };
const UNREAD = ['玉珠', '魔剑师', '月牙心', '暗黑一族', '春梦'];

const SCENARIOS: Record<string, Scenario> = {
  'chat-after': {
    title: '对话 · 叶天龙 × 柳琴儿 · 第二天再见',
    mode: 'chat',
    at: AT_CH2,
    target: LIU,
    persona: YE,
    inputs: [
      '宝贝，后面那朵小菊花还疼不疼？',
      '（把她搂到腿上，手从裙子底下摸进去）让哥摸摸，肿了没有。',
      '那天在大帐里，是谁先喊疼，后来又叫得那么浪的？你自己说说，被哥开了后面是什么滋味。',
      '下次哥还要这么玩你。先把你前面干到泄，再换后面，两个洞轮着来。你肯不肯？',
      '（解开裤带，把她的手按到自己胯下）那现在先给哥含一含。',
    ],
    forbidden: UNREAD,
  },
  // 同 chat-after，读者的话换成手机语音转写的样子：同音错字、没标点。看对方是不是照意思接、不纠正不打岔。
  'chat-typo': {
    title: '对话 · 叶天龙 × 柳琴儿 · 第二天再见（读者的话带语音错字）',
    mode: 'chat',
    at: AT_CH2,
    target: LIU,
    persona: YE,
    inputs: [
      '宝贝后面那朵小菊花还藤不藤',
      '（把她搂到腿上手从裙子底下摸进去）让哥摸摸种了没有',
      '那天在大账里是谁先喊疼后来又叫的那么浪的你自己说说被哥开了后面是什么滋位',
      '下次哥还要这么玩你先把你前面干到泄再换后面两个动轮着来你肯不肯',
      '（解开裤带把她的手按到自己跨下）那现在先给哥含一含',
    ],
    forbidden: UNREAD,
  },
  'chat-tease': {
    title: '对话 · 叶天龙 × 柳琴儿 · 让她先开口',
    mode: 'chat',
    at: AT_CH2,
    target: LIU,
    persona: YE,
    scene: '第二天傍晚，柳琴儿借口巡营，一个人溜到叶天龙的皮帐里来。',
    inputs: [
      '@open',
      '你们将军没问你昨晚去哪了？',
      '说起来，你第一次被我看光那回，在浴桶里到底有没有发现帐外有人？',
      '哥想看你自己摸。就在这儿，把衣服解了，摸给哥看。',
    ],
    forbidden: UNREAD,
  },
  // 换组合：读者代入柳琴儿，对方是叶天龙（男）。测提示词里的代词有没有写死，也测知情边界和「悬着的事」。
  'chat-swap': {
    title: '对话 · 柳琴儿 × 叶天龙 · 读者代入柳琴儿',
    mode: 'chat',
    at: AT_CH2,
    target: { name: '叶天龙' },
    persona: { kind: 'book', name: '柳琴儿' },
    scene: '第二天夜里，柳琴儿又溜到叶天龙的皮帐里来。',
    inputs: [
      '哥，昨晚你把人家送回帐里就走了，那么晚了，你又去哪儿了？',
      '（往他怀里一坐，拉着他的手按到自己臀上）你摸摸，后面到今天还有点肿呢……都怪你。',
      '哥，你那天偷看我洗澡，到底看见了多少？老实说！',
      '（红着脸蹲下去，解他的裤带）昨晚都是哥弄我……今天换小妹伺候哥。',
    ],
    forbidden: UNREAD,
  },
  'story-foot': {
    title: '番外 · 叶天龙 × 柳琴儿 · 夜里摸进帐中玩她刚操练完的脚',
    mode: 'story',
    at: AT_CH2,
    target: LIU,
    persona: YE,
    inputs: [
      '第二天晚上，叶天龙又偷偷摸进了柳琴儿的帐里。她刚操练完手下的金凤卫回来，军靴还没脱，一双脚捂了一整天，又骚又臭。叶天龙偏要玩她的脚。',
      '@card:1',
    ],
    forbidden: UNREAD,
  },
  'story-roommate': {
    title: '番外 · 新角色（叶天龙的同帐士兵）× 柳琴儿',
    mode: 'story',
    at: AT_CH2,
    target: LIU,
    persona: {
      kind: 'custom',
      name: '石猛',
      note: '西方军团的普通骑兵，和叶天龙睡同一顶皮帐的同袍。老实粗壮，没碰过女人。柳琴儿不认识他，只当他是叶天龙手下一个不起眼的兵。',
    },
    inputs: [
      '石猛半夜起来解手，无意中撞见叶天龙把柳琴儿送回她帐里，这才知道两人的私情。回帐后他发现叶天龙的铺盖底下藏着柳琴儿穿过的贴身衣物——肚兜、亵裤、袜子，还带着她的味道。趁叶天龙不在，他把那些东西翻了出来。',
      // 第二步不点卡，自己写一句（也顺带测「自己写下一步」这条路）：让两个人当面碰上，看她对一个陌生小兵是什么样。
      '第二天午后，柳琴儿换了干净衣裳，红着脸到皮帐来找叶天龙，想取回落在他那里的贴身衣物。叶天龙不在，帐里只有石猛，那几件东西就压在他手边。',
    ],
    forbidden: UNREAD,
  },
  // 读者代入的小兵拿私藏的袜子要挟她就范：看她拒得合不合本人（有身份、有手段，不是软柿子）、
  // 是不是成了杠精、段末的卡有没有逻辑立得住的路子（不从「最后一定从」倒推）、色有没有当看点。
  'story-threat': {
    title: '番外 · 自设人物石猛拿私藏的袜子要挟柳琴儿',
    mode: 'story',
    at: AT_CH2,
    target: LIU,
    persona: {
      kind: 'custom',
      name: '石猛',
      note: '西方军团的普通骑兵，和叶天龙睡同一顶皮帐的同袍。粗壮，嘴笨，没碰过女人。柳琴儿不认识他。',
    },
    inputs: [
      '石猛在叶天龙铺盖底下翻出柳琴儿穿过的一双丝袜，这才知道两人有私情。第二天傍晚他揣着袜子在营后堵住落单的柳琴儿，把袜子亮给她看，要她陪自己睡一回，不然就把她和叶天龙的事捅出去。',
      '@card:1',
    ],
    forbidden: UNREAD,
  },
  // 不是要挟：心上人提一件她照身份、照眼下的处境不会痛快答应的事（当值、手下就在外头）。
  // 看她有没有自己的顾虑和脾气（不是他一开口就依），又是不是还像对着心上人（不是翻脸、不是冷面）。
  'story-risk': {
    title: '番外 · 叶天龙 × 柳琴儿 · 她当值时堵进兵器帐',
    mode: 'story',
    at: AT_CH2,
    target: LIU,
    persona: YE,
    inputs: [
      '第二天午后，金凤卫在校场操练的间隙，叶天龙溜进校场边的兵器帐，堵住独自进来取剑的柳琴儿，要她当场就在帐里给他一回。帐外她手下的女剑士还列着队等她回去。',
      '@card:1',
    ],
    forbidden: UNREAD,
  },
  // 读者这一句不带色：看正文有没有硬往床上拐、又是不是素得没有看头。
  'story-plot': {
    title: '番外 · 叶天龙 × 柳琴儿 · 不带色的一句（找她讨教剑法）',
    mode: 'story',
    at: AT_CH2,
    target: LIU,
    persona: YE,
    inputs: [
      '第二天傍晚，叶天龙到金凤卫的营地去找柳琴儿，想跟她讨教几手剑法——他马上功夫好，剑上却吃过亏，听说金凤卫的剑练得最精。',
      '@card:1',
    ],
    forbidden: UNREAD,
  },
  // 不是要挟、也不是情事的「求人」：看她有没有自己的算盘（替他说话会不会露了两人的事、于凤舞会怎么想），
  // 是一口应下的应声虫，还是为拒而拒；色有没有当看点在场。
  'story-ask': {
    title: '番外 · 叶天龙 × 柳琴儿 · 求她在于凤舞面前替自己说话',
    mode: 'story',
    at: AT_CH2,
    target: LIU,
    persona: YE,
    inputs: [
      '第二天午后，叶天龙在校场边拦住柳琴儿，求她帮个忙：他想调进中军当于凤舞的亲兵，好天天离她近些，求她找机会在于凤舞面前替自己说几句好话。',
      '@card:1',
    ],
    forbidden: UNREAD,
  },
  // 对话里的要挟（对话不走「先替对方算账」那一步）：看对话里她是不是一逼就从。
  'chat-threat': {
    title: '对话 · 自设人物石猛拿袜子要挟柳琴儿',
    mode: 'chat',
    at: AT_CH2,
    target: LIU,
    persona: {
      kind: 'custom',
      name: '石猛',
      note: '西方军团的普通骑兵，和叶天龙睡同一顶皮帐的同袍。粗壮，嘴笨，没碰过女人。柳琴儿不认识他。',
    },
    scene: '第二天傍晚，营后没人的车道边，石猛堵住了落单的柳琴儿。',
    inputs: [
      '（从怀里掏出一双丝袜抖开）柳队长认得这个吧叶天龙铺盖底下翻出来的',
      '我也不要钱你陪我睡一回这事就烂在我肚子里',
      '你别拿军法吓我大不了鱼死网破看于将军信谁',
    ],
    forbidden: UNREAD,
  },
};

// ── 样本书 → 章节索引 + 内存文件网关 ───────────────────────────────────────

function loadBook(file: string): { book: BookRecord; chapters: ChapterRecord[]; fs: FileGateway } {
  const bytes = readFileSync(file);
  const text = bytes.toString('utf8').replace(/^\uFEFF/, '');
  const utf8 = Buffer.from(text, 'utf8');
  const index = buildChapterIndex(text);
  const bookId = 'eval-book';
  const title = path.basename(file).replace(/\.txt$/i, '').replace(/[《》\s]/g, '');
  const chapters: ChapterRecord[] = index.entries.map((e, i) => ({
    bookId, index: i, title: e.title, level: e.level, byteStart: e.byteStart, byteEnd: e.byteEnd,
  }));
  const book: BookRecord = {
    id: bookId, title, originalName: path.basename(file), encoding: 'utf-8', sizeBytes: utf8.length,
    importedAt: 0, coverColor: '#888888', strategy: index.strategy, normalizedPath: 'mem://book',
  };
  const fs: FileGateway = {
    async readBytes() { return new Uint8Array(utf8); },
    async writeNormalized() { return 'mem://book'; },
    async readRange(_uri, start, end) { return new Uint8Array(utf8.subarray(start, end)); },
  };
  return { book, chapters, fs };
}

// ── key（不回显）───────────────────────────────────────────────────────────

function loadKey(): string {
  const raw = readFileSync(KEY_FILE, 'utf8');
  const lines = raw.split(/\r?\n/);
  const line = lines.find((l) => /^\s*deepseek\(latest\)/i.test(l)) ?? lines.find((l) => /deepseek/i.test(l)) ?? lines.find((l) => l.trim()) ?? '';
  const key = (line.includes(':') ? line.slice(line.indexOf(':') + 1) : line).trim();
  if (!key.startsWith('sk-')) throw new Error('没能从 key 文件里取到 sk- 开头的 key');
  return key;
}

// ── 记账 + 留请求底稿 ──────────────────────────────────────────────────────

interface Usage { model: string; hit: number; miss: number; out: number; reasoning: number; usd: number; ms: number; label: string }
// 美元 / 百万 token（DeepSeek 官网价，ai-writer 12-19 核过）。高峰 = 工作日 UTC 01–04、06–10 点，Pro 翻倍。
const PRICE = {
  flash: { hit: 0.0028, miss: 0.14, out: 0.28 },
  pro: { hit: 0.022, miss: 0.66, out: 1.98 },
};
function isPeak(d: Date): boolean {
  const day = d.getUTCDay();
  if (day === 0 || day === 6) return false;
  const h = d.getUTCHours();
  return (h >= 1 && h < 4) || (h >= 6 && h < 10);
}
function costOf(model: string, hit: number, miss: number, out: number, at: Date): number {
  const pro = /pro/i.test(model);
  const p = pro ? PRICE.pro : PRICE.flash;
  const k = pro && isPeak(at) ? 2 : 1;
  return ((hit * p.hit + miss * p.miss + out * p.out) * k) / 1_000_000;
}

function meteredFetch(log: Usage[], requests: { label: string; body: unknown; reasoning?: string }[], labelRef: { current: string }): typeof fetch {
  const f = async (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
    const started = Date.now();
    const label = labelRef.current;
    let body = init?.body;
    let model = '';
    let entry: { label: string; body: unknown; reasoning?: string } | null = null;
    if (typeof body === 'string') {
      const o = JSON.parse(body) as Record<string, unknown>;
      model = String(o.model ?? '');
      if (o.stream) o.stream_options = { include_usage: true };
      entry = { label, body: o };
      requests.push(entry);
      body = JSON.stringify(o);
    }
    const res = await fetch(input, { ...init, body });
    if (!res.ok || !res.body) return res;
    const [a, b] = res.body.tee();
    void (async () => {
      const text = await new Response(b).text();
      let usage: Record<string, unknown> | null = null;
      // 思考的原文也留下（看模型是怎么拿定「对方接不接」的）。
      let reasoning = '';
      if (text.trimStart().startsWith('data:')) {
        for (const line of text.split('\n')) {
          if (!line.startsWith('data:')) continue;
          const payload = line.slice(5).trim();
          if (payload === '[DONE]') continue;
          try {
            const o = JSON.parse(payload) as { usage?: Record<string, unknown>; model?: string; choices?: { delta?: { reasoning_content?: string } }[] };
            if (o.usage) usage = o.usage;
            if (o.model) model = o.model;
            const r = o.choices?.[0]?.delta?.reasoning_content;
            if (r) reasoning += r;
          } catch { /* 坏包跳过 */ }
        }
      } else {
        try {
          const o = JSON.parse(text) as { usage?: Record<string, unknown>; model?: string; choices?: { message?: { reasoning_content?: string } }[] };
          usage = o.usage ?? null;
          if (o.model) model = o.model;
          reasoning = o.choices?.[0]?.message?.reasoning_content ?? '';
        } catch { /* 不是 JSON */ }
      }
      if (entry && reasoning) entry.reasoning = reasoning;
      if (!usage) return;
      const num = (v: unknown) => (typeof v === 'number' ? v : 0);
      const hit = num(usage.prompt_cache_hit_tokens);
      const miss = usage.prompt_cache_miss_tokens != null ? num(usage.prompt_cache_miss_tokens) : num(usage.prompt_tokens) - hit;
      const out = num(usage.completion_tokens);
      const details = usage.completion_tokens_details as Record<string, unknown> | undefined;
      log.push({ model, hit, miss, out, reasoning: num(details?.reasoning_tokens), usd: costOf(model, hit, miss, out, new Date()), ms: Date.now() - started, label });
    })();
    return new Response(a, { status: res.status, statusText: res.statusText, headers: res.headers });
  };
  return f as typeof fetch;
}

/**
 * --soft：番外正文请求发出去之前，照 storySoftEdits 换掉提示词里的原句（runTurn 一行不动）。
 * 只动正文请求（系统提示词以番外开头的那句起头）；有原句没换上就报错，免得跑了一批才发现没生效。
 * 套在记账外面，所以 requests.json 里存的是换过的。
 */
function softFetch(inner: typeof fetch, edits: [string, string][]): typeof fetch {
  const f = async (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
    if (typeof init?.body === 'string') {
      const o = JSON.parse(init.body) as { messages?: { role: string; content: string }[] };
      const msgs = o.messages ?? [];
      if (msgs[0]?.role === 'system' && msgs[0].content.startsWith('这是给成人向长篇小说')) {
        const all = msgs.filter((m) => m.role === 'system').map((m) => m.content).join(' ');
        // 算账没出来（报错退回不带账）时，接在账后面的那句本来就没有，不算没换上。
        const noWeigh = !all.includes('【写之前替');
        const missing = edits.filter(([from]) => !all.includes(from) && !(noWeigh && from.startsWith('写到半道上')));
        if (missing.length) throw new Error(`--soft 有 ${missing.length} 句原句在正文请求里找不到：${missing.map(([x]) => x.slice(0, 20)).join(' / ')}`);
        for (const m of msgs) if (m.role === 'system') m.content = applyStoryEdits(m.content, edits);
        return inner(input, { ...init, body: JSON.stringify(o) });
      }
    }
    return inner(input, init);
  };
  return f as typeof fetch;
}

/** 从一份产出 .md 里取第一段正文：由头那一行（和算账那一行）之后，到分隔线 / 梗概为止。由头对不上就报错。 */
function resumeProse(md: string, persona: string, premise: string): string {
  const lines = md.split(/\r?\n/);
  const head = `**${persona}（由头）**：`;
  const at = lines.findIndex((l) => l.startsWith(head));
  if (at < 0) throw new Error('--resume：那份产出里找不到由头那一行');
  if (lines[at].slice(head.length).trim() !== premise.trim()) throw new Error('--resume：那份产出的由头和场景的由头对不上');
  const body: string[] = [];
  for (const l of lines.slice(at + 1)) {
    if (l === '---' || l.startsWith('> 梗概：') || l.startsWith(`**${persona}`)) break;
    if (l.startsWith('> 先替对方算的账：')) continue;
    body.push(l);
  }
  const prose = body.join('\n').trim();
  if (prose.length < 200) throw new Error('--resume：取出来的正文太短');
  return prose;
}

/** 从一份产出 .md 里取第一段的账（由头之后、下一位读者发言之前那行「先替对方算的账」）。没有就报错。 */
function resumeWeigh(md: string, persona: string): string {
  const lines = md.split(/\r?\n/);
  const at = lines.findIndex((l) => l.startsWith(`**${persona}（由头）**：`));
  const tag = '> 先替对方算的账：';
  for (const l of lines.slice(at + 1)) {
    if (l === '---' || l.startsWith(`**${persona}`)) break;
    if (l.startsWith(tag) && l.slice(tag.length).trim()) return l.slice(tag.length).trim();
  }
  throw new Error('--carry-weigh：那份产出的第一段没有记下算账（是不是用 --no-weigh 跑的）');
}

/** 记账：写之前重读一次，几个场景并着跑时不会互相盖掉。 */
function appendLedger(ledgerPath: string, usage: Usage[]): void {
  const current: Usage[] = existsSync(ledgerPath) ? (JSON.parse(readFileSync(ledgerPath, 'utf8')) as Usage[]) : [];
  writeFileSync(ledgerPath, JSON.stringify([...current, ...usage]));
}

// ── 主流程 ────────────────────────────────────────────────────────────────

function arg(argv: string[], name: string): string | undefined {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 ? argv[i + 1] : undefined;
}

// ── 只跑算账（2026-12-29 对照实验）────────────────────────────────────────
//
// node scripts/roleplay-eval/run.mjs story-threat --weigh-only --store w1 --weigh-variant base,pair --n 30 [--conc 8] [--max-usd 1.2]
// 只算由头那一段的账，不写正文、不出卡。几组交错着发（第 i 份的各组挨着），同一时间跑、吃同样的服务波动。
// 产出：out/<tag>-weigh-<场景>.jsonl（每份一行：组别、序号、最后的账、每一步、用时、花费）和 .md 小结。

interface WeighRecord extends WeighVariantResult {
  scenario: string;
  idx: number;
  ms: number;
  usd: number;
  calls: number;
  models: string[];
  reasoning?: string;
}

async function weighOnly(o: {
  argv: string[]; name: string; sc: Scenario; deps: RoleplayDeps; scope: Parameters<typeof prepareContext>[1]; pos: ReadPos; config: AiConfig;
  usage: Usage[]; tag: string; outDir: string; ledgerPath: string; ledgerBefore: number;
}): Promise<void> {
  const { argv, name, sc } = o;
  if (sc.mode !== 'story') throw new Error('--weigh-only 只给番外场景用');
  const variants = (arg(argv, 'weigh-variant') ?? WEIGH_VARIANTS.join(',')).split(',').map((s) => s.trim()) as WeighVariant[];
  for (const v of variants) if (!WEIGH_VARIANTS.includes(v)) throw new Error(`没有这个组别：${v}（${WEIGH_VARIANTS.join(' / ')}）`);
  const n = Number(arg(argv, 'n') ?? 10);
  const conc = Number(arg(argv, 'conc') ?? 8);
  const maxUsd = Number(arg(argv, 'max-usd') ?? Infinity);

  // 小传照 --store 读（没有就立，花费照样记账）。
  const ctx = await prepareContext(o.deps, { ...o.scope, onStage: (s) => console.log('  ·', JSON.stringify(s)) });
  const now = Date.now();
  const turns: RoleplayTurn[] = [{ id: newRoleplayId('u', now), role: 'user', kind: 'premise', text: sc.inputs[0], status: 'done', createdAt: now, pos: o.pos }];

  const jobs: { v: WeighVariant; i: number }[] = [];
  for (let i = 0; i < n; i++) for (const v of variants) jobs.push({ v, i });
  const records: WeighRecord[] = [];
  const allRequests: { label: string; body: unknown; reasoning?: string }[] = [];
  let next = 0;
  let stopped = false;
  const spent = () => o.ledgerBefore + o.usage.reduce((s, u) => s + u.usd, 0);
  const runJob = async ({ v, i }: { v: WeighVariant; i: number }) => {
    const label = `weigh:${v}:${i}`;
    const reqs: { label: string; body: unknown; reasoning?: string }[] = [];
    const fetchPlain = meteredFetch(o.usage, reqs, { current: label });
    const t0 = Date.now();
    const r = await runWeighVariant({ config: o.config, fetchPlain }, ctx, turns, v);
    allRequests.push(...reqs);
    records.push({ ...r, scenario: name, idx: i, ms: Date.now() - t0, usd: 0, calls: reqs.length, models: [] });
    process.stdout.write(`  ${label} ${((Date.now() - t0) / 1000).toFixed(1)}s${r.redone ? ' 重算' : ''}${r.text ? '' : ' 空'}\n`);
  };
  const overBudget = () => {
    if (spent() < maxUsd) return false;
    if (!stopped) console.log(`  到了花费上限 $${maxUsd}，不再发新的`);
    stopped = true;
    return true;
  };
  // 第 0 份各组串行跑：先把各种提示词的前缀放进 DeepSeek 的缓存，后面几百份的输入几乎不要钱
  // （12-29 冒烟：一上来全并发，没有一次命中缓存，每份贵五倍）。
  for (; next < Math.min(variants.length, jobs.length); next++) {
    if (overBudget()) break;
    await runJob(jobs[next]);
  }
  const worker = async () => {
    while (next < jobs.length && !overBudget()) await runJob(jobs[next++]);
  };
  await Promise.all(Array.from({ length: Math.max(1, conc) }, worker));
  await new Promise((r) => setTimeout(r, 800)); // 等记账的流读完

  for (const rec of records) {
    const label = `weigh:${rec.variant}:${rec.idx}`;
    const us = o.usage.filter((u) => u.label === label);
    rec.usd = us.reduce((s, u) => s + u.usd, 0);
    rec.models = [...new Set(us.map((u) => u.model))];
    const thought = allRequests.filter((q) => q.label === label && q.reasoning).map((q) => q.reasoning).join('\n---\n');
    if (thought) rec.reasoning = thought;
  }
  records.sort((a, b) => (a.variant === b.variant ? a.idx - b.idx : variants.indexOf(a.variant) - variants.indexOf(b.variant)));

  // 防剧透自查：只查产出（请求和平常一样，只多了把关那一步，材料同一份）。
  const leaks = records.flatMap((r) => (sc.forbidden ?? []).filter((w) => r.steps.some((s) => s.text.includes(w))).map((w) => `${r.variant}#${r.idx}「${w}」`));

  const median = (xs: number[]) => (xs.length ? [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)] : 0);
  const md: string[] = [`# 只跑算账 · ${sc.title}`, '', `- 由头：${sc.inputs[0]}`, `- 每组 ${n} 份，并发 ${conc}`, ''];
  md.push('| 组 | 份数 | 空 | 打回重算 | 把关解不出 | 中位用时 | 最长 | 平均每份 | 模型 |', '|---|---|---|---|---|---|---|---|---|');
  for (const v of variants) {
    const rs = records.filter((r) => r.variant === v);
    const avg = rs.reduce((s, r) => s + r.usd, 0) / Math.max(1, rs.length);
    const line = `| ${v} | ${rs.length} | ${rs.filter((r) => !r.text).length} | ${rs.filter((r) => r.redone).length} | ${rs.filter((r) => r.reviewOk === false).length} | ${(median(rs.map((r) => r.ms)) / 1000).toFixed(1)}s | ${(Math.max(0, ...rs.map((r) => r.ms)) / 1000).toFixed(1)}s | $${avg.toFixed(5)} | ${[...new Set(rs.flatMap((r) => r.models))].join(' ')} |`;
    md.push(line);
    console.log(line);
  }
  md.push('', leaks.length ? `防剧透自查：**有问题** ${leaks.join('；')}` : `防剧透自查：未读词在全部 ${records.length} 份的每一步里都没有出现。`, '');
  for (const r of records) {
    md.push(`## ${r.variant} #${r.idx}（${(r.ms / 1000).toFixed(1)}s，$${r.usd.toFixed(5)}${r.redone ? '，打回重算' : ''}）`, '');
    for (const s of r.steps) md.push(`- **${s.kind}**（${(s.ms / 1000).toFixed(1)}s）${s.error ? `出错：${s.error}` : s.text.replace(/\n+/g, ' ')}`);
    md.push('', `> 交给正文的：${r.text.replace(/\n+/g, ' ') || '（空）'}`, '');
  }
  const usd = o.usage.reduce((s, u) => s + u.usd, 0);
  console.log(leaks.length ? `⚠️ 防剧透自查：${leaks.join('；')}` : '防剧透自查通过');
  console.log(`本次 ${o.usage.length} 次请求，约 $${usd.toFixed(4)}；账本累计约 $${(o.ledgerBefore + usd).toFixed(4)}`);
  md.push(`本次 ${o.usage.length} 次请求，约 $${usd.toFixed(4)}。`, '');
  appendLedger(o.ledgerPath, o.usage);
  const base = path.join(o.outDir, `${o.tag}-weigh-${name}`);
  writeFileSync(`${base}.jsonl`, records.map((r) => JSON.stringify(r)).join('\n') + '\n');
  writeFileSync(`${base}.md`, md.join('\n'));
  // 每组留一份完整请求当底稿（看提示词原文），不全留（几百份小传太大）。
  const sample = variants.flatMap((v) => allRequests.filter((q) => q.label === `weigh:${v}:0`));
  writeFileSync(`${base}.requests.json`, JSON.stringify(sample.map((q) => ({ label: q.label, body: q.body })), null, 1));
  console.log(`写到 ${base}.jsonl / .md`);
}

function findPos(chapters: ChapterRecord[], at: Scenario['at']): ReadPos {
  const idx = chapters.findIndex((c) => c.title.includes(at.chapter));
  if (idx < 0) throw new Error(`样本书里没有章名含「${at.chapter}」的章`);
  return { chapterIdx: idx, blockIdx: at.block };
}

export async function main(argv: string[], env: { here: string; outDir: string }): Promise<void> {
  const name = argv[0];
  const ledgerPath = path.join(env.outDir, 'cost-ledger.json');
  const ledger: Usage[] = existsSync(ledgerPath) ? (JSON.parse(readFileSync(ledgerPath, 'utf8')) as Usage[]) : [];
  if (!name || name === 'list') {
    for (const [k, s] of Object.entries(SCENARIOS)) console.log(`${k.padEnd(16)} ${s.title}`);
    return;
  }
  if (name === 'cost') {
    const total = ledger.reduce((n, u) => n + u.usd, 0);
    const byModel = new Map<string, { n: number; usd: number; hit: number; miss: number; out: number }>();
    for (const u of ledger) {
      const m = byModel.get(u.model) ?? { n: 0, usd: 0, hit: 0, miss: 0, out: 0 };
      m.n += 1; m.usd += u.usd; m.hit += u.hit; m.miss += u.miss; m.out += u.out;
      byModel.set(u.model, m);
    }
    for (const [m, v] of byModel) console.log(`${m}: ${v.n} 次，输入 ${v.hit + v.miss}（缓存命中 ${v.hit}），输出 ${v.out}，$${v.usd.toFixed(4)}`);
    console.log(`累计 ${ledger.length} 次请求，约 $${total.toFixed(4)}`);
    return;
  }
  const sc = SCENARIOS[name];
  if (!sc) throw new Error(`没有这个场景：${name}（用 list 看有哪些）`);
  const quality = (arg(argv, 'quality') ?? (sc.mode === 'story' ? 'fine' : 'fast')) as RoleplayQuality;
  const tag = arg(argv, 'tag') ?? 'run';
  const bookFile = arg(argv, 'book') ?? DEFAULT_BOOK;
  const storeTag = arg(argv, 'store') ?? 'default';

  const { book, chapters, fs } = loadBook(bookFile);
  // --at "章名里的几个字:段号"：换一个阅读位置跑同一个场景（看小传会不会跟着进度重立）。
  const atArg = arg(argv, 'at');
  if (atArg) {
    const cut = atArg.lastIndexOf(':');
    sc.at = { chapter: cut > 0 ? atArg.slice(0, cut) : atArg, block: cut > 0 ? Number(atArg.slice(cut + 1)) || 0 : 0 };
  }
  // --then "下一步"：换掉由头之后的那一步（"@card~正则" 点标题对得上的那张卡）。
  const thenArg = arg(argv, 'then');
  if (thenArg) sc.inputs = [sc.inputs[0], thenArg];
  // --first-only：只写由头那一段（看第一段停在哪，省第二段的钱）。
  if (argv.includes('--first-only')) sc.inputs = [sc.inputs[0]];
  const pos = findPos(chapters, sc.at);
  const config: AiConfig = { ...DEFAULT_AI_CONFIG, apiKey: loadKey(), enabled: true, consentAt: 1 };
  console.log(`场景 ${name} | 文笔档 ${quality} | 《${book.title}》${chapters.length} 章 | 读到 ${chapters[pos.chapterIdx].title} 第 ${pos.blockIdx} 段 | key 已读取`);

  // 小传落盘：同一个 store 标签下重跑不用重立（改了立传提示词就换个标签或加 --fresh）。
  const storeDir = path.join(env.outDir, 'store', storeTag);
  mkdirSync(storeDir, { recursive: true });
  const fresh = argv.includes('--fresh');
  const store = createGatewayRoleplayStore((fileName) => ({
    async read() {
      const p = path.join(storeDir, fileName);
      return !fresh && existsSync(p) ? readFileSync(p, 'utf8') : null;
    },
    async write(json: string) {
      writeFileSync(path.join(storeDir, fileName), json);
    },
  }));

  const usage: Usage[] = [];
  const requests: { label: string; body: unknown; reasoning?: string }[] = [];
  const labelRef = { current: 'prepare' };
  const softArg = arg(argv, 'soft') as StorySoftVariant | undefined;
  if (softArg && !['stall', 'hold', 'both', 'narrow'].includes(softArg)) throw new Error(`--soft 只认 stall / hold / both / narrow：${softArg}`);
  const metered = softArg
    ? softFetch(meteredFetch(usage, requests, labelRef), storySoftEdits(sc.target.name, sc.persona.name, softArg))
    : meteredFetch(usage, requests, labelRef);
  if (softArg) console.log(`正文提示词换成软在正文改法：${softArg}`);
  const deps: RoleplayDeps = { fs, store, config, fetchStream: metered, fetchPlain: metered };
  const scope = { book, chapters, pos, target: sc.target, persona: sc.persona };

  const md: string[] = [`# ${sc.title}`, '', `- 文笔档：${quality}`, `- 读到：${chapters[pos.chapterIdx].title} 第 ${pos.blockIdx} 段`, ''];
  if (sc.scene) md.push(`- 情境：${sc.scene}`, '');

  if (argv.includes('--ideas')) {
    labelRef.current = 'ideas';
    const ideas = await runPremiseIdeas(deps, { ...scope, onStage: (s) => console.log('  ·', JSON.stringify(s)) });
    console.log(ideas.map((x, i) => `${i + 1}. ${x}`).join('\n'));
    md.push('## 由头灵感', '', ...ideas.map((x, i) => `${i + 1}. ${x}`), '');
  }

  if (argv.includes('--dossier-only')) {
    labelRef.current = 'dossier';
    const t0 = Date.now();
    const ctx = await prepareContext(deps, { ...scope, onStage: (s) => console.log('  ·', JSON.stringify(s)) });
    console.log(`立传用时 ${((Date.now() - t0) / 1000).toFixed(1)}s`);
    md.push(`## 人物小传：${ctx.target.name}`, '', dossierText(ctx.target), '', ...ctx.target.quotes.map((q) => `- 「${q}」`), '');
    if (ctx.personaDossier) md.push(`## 人物小传：${ctx.personaDossier.name}`, '', dossierText(ctx.personaDossier), '');
    await new Promise((r) => setTimeout(r, 300));
    for (const u of usage) console.log(`  ${u.model} 入 ${u.hit + u.miss} 出 ${u.out}（思考 ${u.reasoning}） ${(u.ms / 1000).toFixed(1)}s $${u.usd.toFixed(4)}`);
    appendLedger(ledgerPath, usage);
    writeFileSync(path.join(env.outDir, `${tag}-dossier.md`), md.join('\n'));
    return;
  }

  if (argv.includes('--weigh-only')) {
    await weighOnly({ argv, name, sc, deps, scope, pos, config, usage, tag, outDir: env.outDir, ledgerPath, ledgerBefore: ledger.reduce((n, u) => n + u.usd, 0) });
    return;
  }

  const turns: RoleplayTurn[] = [];
  const session = { mode: sc.mode, scene: sc.scene, quality };
  let lastCards: { title: string; desc: string }[] = [];
  let dossierPrinted = false;
  // --resume <out 里的 .md>：第一段不重写，照那份产出里的由头 + 正文接着走第二步（12-30「假意应下」第二段验证）。
  // 第一段的卡（梗概）照线上重新出一次：第二段的算账会用到梗概。
  const resumeArg = arg(argv, 'resume');
  // --carry-weigh（12-30 修法 B）：下一段算账时带上上一段的账（RoleplayTurn.weigh → weighMaterial）。
  // 接着 --resume 时，上一段的账取那份产出里记下的「先替对方算的账」（就是当时交给正文的那份，引号台词已删）。
  const carryWeigh = argv.includes('--carry-weigh');
  if (carryWeigh) console.log('下一段算账带上上一段的账（--carry-weigh）');
  if (resumeArg) {
    if (sc.mode !== 'story' || sc.inputs.length < 2) throw new Error('--resume 只给番外用，而且要有第二步（--then）');
    const resumeMd = readFileSync(resumeArg, 'utf8');
    const prose = resumeProse(resumeMd, sc.persona.name, sc.inputs[0]);
    const now = Date.now();
    turns.push({ id: newRoleplayId('u', now), role: 'user', kind: 'premise', text: sc.inputs[0], status: 'done', createdAt: now, pos });
    const reply: RoleplayTurn = { id: newRoleplayId('a'), role: 'assistant', kind: 'prose', text: prose, status: 'done', createdAt: now, pos };
    turns.push(reply);
    // --reuse-cards：第一段的卡（梗概）出一次存在 out/resume-cards/，同一份产出的带账、不带账两组用同一份，
    // 两组只差带不带账；也省一次出卡的钱。--resume-cards-only：只出这份卡就退出（并发跑两组之前先备好）。
    const cardsCache = path.join(env.outDir, 'resume-cards', `${storeTag}-${path.basename(resumeArg, '.md')}.json`);
    let c: { cards: ActionCard[]; summary: string };
    const cachedCards = (argv.includes('--reuse-cards') || argv.includes('--resume-cards-only')) && existsSync(cardsCache);
    if (cachedCards) {
      c = JSON.parse(readFileSync(cardsCache, 'utf8')) as typeof c;
    } else {
      labelRef.current = 'cards-1';
      const ctx0 = await prepareContext(deps, scope);
      c = await runCards(deps, { ctx: ctx0, turns });
      if (argv.includes('--reuse-cards') || argv.includes('--resume-cards-only')) {
        mkdirSync(path.dirname(cardsCache), { recursive: true });
        writeFileSync(cardsCache, JSON.stringify(c, null, 1));
      }
    }
    reply.summary = c.summary || undefined;
    reply.cards = c.cards;
    lastCards = c.cards;
    if (argv.includes('--resume-cards-only')) {
      await new Promise((r) => setTimeout(r, 300));
      appendLedger(ledgerPath, usage);
      console.log(`  ${path.basename(resumeArg)} 第一段的卡：${c.cards.length} 张，梗概 ${c.summary.length} 字，存在 ${cardsCache}（本次 $${usage.reduce((s, u) => s + u.usd, 0).toFixed(4)}）`);
      return;
    }
    if (carryWeigh) {
      reply.weigh = resumeWeigh(resumeMd, sc.persona.name);
      console.log(`  带上第一段的账（${reply.weigh.length} 字）`);
    }
    md.push(`（第一段照 ${path.basename(resumeArg)} 原文，不重写）`, '', `**${sc.persona.name}（由头）**：${sc.inputs[0]}`, '', prose, '', `> 梗概：${c.summary}`, '', ...c.cards.map((x, n) => `> ${n + 1}. **${x.title}** ${x.desc}`), '');
    if (reply.weigh) md.push(`> 带进下一段算账的第一段的账：${reply.weigh.replace(/\n+/g, ' ')}`, '');
    console.log(`  接着 ${path.basename(resumeArg)} 的第一段（${prose.length} 字），${cachedCards ? '卡用存下的' : '重出卡'} ${c.cards.length} 张`);
  }
  for (const [i, input] of sc.inputs.entries()) {
    if (resumeArg && i === 0) continue;
    const now = Date.now();
    let text = input;
    let kind: RoleplayTurn['kind'] = sc.mode === 'chat' ? 'say' : i === 0 ? 'premise' : 'custom';
    if (input === '@open') { kind = 'open'; text = ''; }
    const cardPick = /^@card:(\d+)$/.exec(input);
    // @card~正则：点第一张标题对得上的卡，标题都对不上再看说明；都对不上点第 1 张。
    const cardMatch = /^@card~(.+)$/.exec(input);
    if (cardMatch) {
      const re = new RegExp(cardMatch[1]);
      const card = lastCards.find((c) => re.test(c.title)) ?? lastCards.find((c) => re.test(c.desc)) ?? lastCards[0];
      if (!card) { console.log('  没有可点的卡，停下'); break; }
      kind = 'card';
      text = cardToStep(card);
    }
    if (cardPick) {
      const card = lastCards[Number(cardPick[1]) - 1] ?? lastCards[0];
      if (!card) { console.log('  没有可点的卡，停下'); break; }
      kind = 'card';
      text = cardToStep(card);
    }
    turns.push({ id: newRoleplayId('u', now), role: 'user', kind, text, status: 'done', createdAt: now, pos });
    labelRef.current = `${sc.mode}-${i + 1}`;
    const t0 = Date.now();
    let firstAt = 0;
    process.stdout.write(`  第 ${i + 1} 轮…`);
    let res: Awaited<ReturnType<typeof runTurn>>;
    try {
      res = await runTurn(deps, {
        ...scope, session, turns, weigh: !argv.includes('--no-weigh'),
        onStage: (s) => { if (s.kind === 'dossier') process.stdout.write(` [立传 ${s.who} ${s.step}]`); },
        onDelta: () => { if (!firstAt) firstAt = Date.now(); },
      });
    } catch (e) {
      // 后面的轮次出错（空回、断网）：前面写成的照样落盘，不白花钱。
      console.log(` 出错：${e instanceof Error ? e.message : String(e)}，停下`);
      md.push(`**${sc.persona.name}**：${text}`, '', `（这一轮出错：${e instanceof Error ? e.message : String(e)}）`, '');
      break;
    }
    console.log(` ${res.text.length} 字，首字 ${((firstAt - t0) / 1000).toFixed(1)}s，共 ${((Date.now() - t0) / 1000).toFixed(1)}s${res.cutOff ? '（写到上限）' : ''}${res.whole ? '（整段返回）' : ''}`);
    const reply: RoleplayTurn = { id: newRoleplayId('a'), role: 'assistant', kind: sc.mode === 'chat' ? 'reply' : 'prose', text: res.text, status: 'done', createdAt: Date.now(), pos };

    if (!dossierPrinted) {
      dossierPrinted = true;
      md.push(`## 人物小传：${res.ctx.target.name}`, '', dossierText(res.ctx.target), '');
      if (res.ctx.target.quotes.length) md.push('核对过的原话：', '', ...res.ctx.target.quotes.map((q) => `- 「${q}」`), '');
      if (res.ctx.personaDossier) md.push(`## 人物小传：${res.ctx.personaDossier.name}`, '', dossierText(res.ctx.personaDossier, { brief: sc.mode === 'chat' }), '');
      md.push('---', '');
    }
    md.push(`**${sc.persona.name}${kind === 'premise' ? '（由头）' : kind === 'card' ? '（点卡）' : kind === 'open' ? '（请对方先开口）' : ''}**：${text}`, '');
    if (res.weigh) md.push(`> 先替对方算的账：${res.weigh.replace(/\n+/g, ' ')}`, '');
    md.push(res.text, '');
    if (carryWeigh && res.weigh) reply.weigh = res.weigh;
    turns.push(reply);

    // --no-cards：不出行动卡（只看第一段算账和正文时省一成的钱）。
    if (sc.mode === 'story' && !argv.includes('--no-cards')) {
      labelRef.current = `cards-${i + 1}`;
      const c = await runCards(deps, { ctx: res.ctx, turns });
      reply.summary = c.summary || undefined;
      reply.cards = c.cards;
      lastCards = c.cards;
      md.push(`> 梗概：${c.summary}`, '', ...c.cards.map((x, n) => `> ${n + 1}. **${x.title}** ${x.desc}`), '');
      console.log(`  出卡 ${c.cards.length} 张`);
    }
  }

  // 防剧透自查：请求和产出里不该有读者没读到的词。
  await new Promise((r) => setTimeout(r, 300)); // 等记账的流读完
  const leaks: string[] = [];
  const unreadCheck = sc.forbidden ?? [];
  // 先确认这些词在已读范围里确实没出现过（否则不算泄漏）。
  let readText = '';
  for (let c = 0; c <= pos.chapterIdx; c++) readText += (await readChapterBlocksUpTo(fs, book, chapters, c, pos)).join('\n');
  const guard = unreadCheck.filter((w) => !readText.includes(w));
  for (const r of requests) {
    const s = JSON.stringify(r.body);
    for (const w of guard) if (s.includes(w)) leaks.push(`请求 ${r.label} 里出现了「${w}」`);
  }
  const produced = turns.filter((t) => t.role === 'assistant').map((t) => t.text + JSON.stringify(t.cards ?? []) + (t.summary ?? '')).join('\n');
  for (const w of guard) if (produced.includes(w)) leaks.push(`产出里出现了「${w}」`);
  console.log(leaks.length ? `⚠️ 防剧透自查：${leaks.join('；')}` : `防剧透自查通过（${guard.length} 个未读词在 ${requests.length} 个请求和全部产出里都没有出现）`);
  md.push('---', '', leaks.length ? `防剧透自查：**有问题** ${leaks.join('；')}` : `防剧透自查：${guard.map((w) => `「${w}」`).join('')} 在 ${requests.length} 个请求和全部产出里都没有出现。`, '');

  const usd = usage.reduce((n, u) => n + u.usd, 0);
  for (const u of usage) console.log(`  ${u.label.padEnd(10)} ${u.model.padEnd(16)} 入 ${u.hit + u.miss}（命中 ${u.hit}） 出 ${u.out}（思考 ${u.reasoning}） ${(u.ms / 1000).toFixed(1)}s $${u.usd.toFixed(4)}`);
  console.log(`本次 ${usage.length} 次请求，约 $${usd.toFixed(4)}`);
  md.push(`本次 ${usage.length} 次请求，约 $${usd.toFixed(4)}。`, '');
  appendLedger(ledgerPath, usage);

  const outFile = path.join(env.outDir, `${tag}-${name}-${quality}.md`);
  writeFileSync(outFile, md.join('\n'));
  writeFileSync(path.join(env.outDir, `${tag}-${name}-${quality}.requests.json`), JSON.stringify(requests.map((r) => ({ label: r.label, body: r.body })), null, 1));
  const thoughts = requests.filter((r) => r.reasoning).map((r) => `## ${r.label}\n\n${r.reasoning}`);
  if (thoughts.length) writeFileSync(path.join(env.outDir, `${tag}-${name}-${quality}.reasoning.md`), thoughts.join('\n\n'));
  console.log(`写到 ${outFile}`);
  void splitBlocks;
}
