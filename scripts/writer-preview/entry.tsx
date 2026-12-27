/**
 * AI 写作功能区的网页预览（开发用，不进 App 包）。
 *
 * 用假后端把功能区的各个界面、各种状态摆出来，配合无头浏览器按手机尺寸截图，
 * 不用真机、不发真请求就能检查版面。用法见同目录 README.md。
 *
 * 地址参数：?scene=<场景>&theme=<阅读主题>&font=<字体>&do=<进场后自动做的动作>
 */

import { useMemo } from 'react';
import { Animated, AppRegistry, Text, View } from 'react-native';

import { InMemorySettingsGateway } from '../../src/lib/settings/store';
import { DEFAULT_SETTINGS, type ReaderSettings } from '../../src/lib/settings/settings';
import { WriterCache, memoryCacheFactory } from '../../src/lib/writer/cache';
import { sanitizeWriterConfig } from '../../src/lib/writer/config';
import { createFakeTransport } from '../../src/lib/writer/testing/fakeTransport';
import type { Transport } from '../../src/lib/writer/transport';
import { MockBackend } from '../../src/lib/writer/testing/mockBackend';
import type { ActionOption } from '../../src/lib/writer/types';
import { SettingsProvider } from '../../src/settings/SettingsContext';
import { HomeTabs } from '../../src/writer/HomeTabs';
import type { Route } from '../../src/writer/Stack';
import type { WriterServices } from '../../src/writer/WriterContext';
import { WriterRoot } from '../../src/writer/WriterRoot';
import { installMvcpEmu } from './mvcp-emu';

// 截图用的无头浏览器里动画帧走得很慢，会截到「淡入到一半」的画面：
// 预览里让所有动画一步到位（只影响这个预览包，不影响 App）。加 ?anim=1 可以保留动画。
if (new URLSearchParams(window.location.search).get('anim') !== '1') {
  type Cb = (r: { finished: boolean }) => void;
  const instant = (value: Animated.Value, config: { toValue: number }) => ({
    start: (cb?: Cb) => {
      value.setValue(config.toValue);
      cb?.({ finished: true });
    },
    stop: () => {},
    reset: () => {},
  });
  const A = Animated as unknown as Record<string, unknown>;
  A.timing = instant;
  A.spring = instant;
  A.loop = () => ({ start: () => {}, stop: () => {}, reset: () => {} });
}

const params = new URLSearchParams(window.location.search);
const scene = params.get('scene') ?? 'home';
const themeId = (params.get('theme') ?? 'dark') as ReaderSettings['themeId'];
const fontId = (params.get('font') ?? 'system') as ReaderSettings['fontId'];
const action = params.get('do') ?? '';
// mvcp=1：模拟 iOS 的 maintainVisibleContentPosition（网页本身不实现），复现「列表自己跳」用，见 jump-repro.mjs
if (params.get('mvcp') === '1') installMvcpEmu();
// long=1：章节写成真实长度（七八十段），复现和滚动有关的问题时用
const longChapters = params.get('long') === '1';
// real=1：书名换成电脑上真在写的那几本（有定稿封面），看创作区首页的封面用
const NAMES: Record<'n1' | 'n2' | 'n3' | 'n4', string> =
  params.get('real') === '1'
    ? { n1: '江山美人赋', n2: '夏洛蒂娜女仆洋馆', n3: '神女赋', n4: '翻云覆雨' }
    : { n1: '灯下旧信', n2: '长夜行', n3: '春山外', n4: '《草稿》' };

// ── 示例内容（原创的占位文字，结构和真数据一致） ──────────────────────────

const CHAPTERS = [
  `**第一回 · 灯下旧信惊残梦，檐前冷雨湿青衫**\n\n雨是后半夜落下来的。\n\n林晚把灯芯拨亮了些，信纸上的字迹便从昏黄里浮出来，一笔一画都是她认得的。那是沈策的字，收笔总爱往上挑，像他说话时微微扬起的眉。\n\n“你早就知道了。”她说。\n\n门外没有人应。檐水一线一线垂下来，把院子里的青石板敲得发亮。她等了一会儿，听见廊下有极轻的脚步声，停在门槛外三步远的地方，不再往前。\n\n她没有回头，只把那封信翻了个面，压在砚台底下。\n\n“进来罢。”她说，“站在雨里，倒像是我亏待了你。”`,
  `**第二回 · 一盏温茶分宾主，半句闲言探虚实**\n\n沈策进来的时候，肩头已经湿了一片。\n\n他没有急着坐，先把伞靠在门边，又俯身把被风吹乱的帘子理好，才在她对面的矮凳上坐下。这些事他做得很慢，像是要把进门之后该说的第一句话再往后拖一拖。\n\n林晚替他斟了茶。\n\n“信是三日前到的。”她说，“送信的人说，是你亲手交给他的。”\n\n“是。”\n\n“那你今夜来，是要把它讨回去，还是要看着我烧了它？”\n\n沈策端起茶盏，没有喝，只让那点热气扑在脸上。*他在想该从哪一句说起。*灯花爆了一下，他的影子在墙上晃了晃，又稳住了。\n\n“都不是。”他终于说，“我是来问你，信里写的那个人，你打算怎么办。”\n\n---\n\n她笑了一下，笑意没有到眼睛里。`,
];

const NEW_CHAPTER = `**第三回 · 书房夜探寻遗墨，隔帘人语动疑云**\n\n书房的门没有上闩。\n\n林晚推门的时候，手指在门板上停了一停。这扇门她走过不下百回，从没有哪一回像今夜这样，觉得门后头站着人。\n\n屋里没有点灯。月光从窗棂里漏进来，在地上铺了薄薄一层白，书案、圈椅、博古架，都只剩一个黑沉沉的轮廓。她没有去摸火折子，径直走到书案后面，蹲下身，去够最底下那只抽屉。\n\n抽屉是空的。\n\n她怔了一怔，又把手探到抽屉的背板后面。那里原本贴着一只薄薄的信封，是她七年前亲手贴上去的。指尖触到的只有木头，和一点已经干硬的浆糊。\n\n“在找这个？”\n\n声音是从帘子后面传来的。`;

const CARDS: ActionOption[] = [
  { id: 1, type: 'plot', tag: '', title: '夜探书房', description: '趁他还在前厅，独自摸进书房，去找七年前贴在抽屉背板后面的那只信封。门没有上闩，屋里却像是有人。', scene_continuity: 'continue', pov_character: '林晚' },
  { id: 2, type: 'daily', tag: '', title: '雨歇', description: '雨停了。两个人在檐下把茶喝完，谁也不提那封信，只说些这几年各自的琐事。话越说越少，天却快亮了。', pov_character: '林晚' },
  { id: 3, type: 'intimate', tag: '', title: '灯下', description: '她伸手去拨灯芯，他按住了她的手。那封信还压在砚台底下，两个人都没有再看它一眼。', scene_continuity: 'continue', pov_character: '林晚' },
  { id: 4, type: 'perspective_switch', tag: '', title: '隔墙有耳', description: '换到沈策眼里：他其实在廊下站了小半个时辰，把她读信时的每一个神情都看在眼里，才抬手敲的门。', scene_continuity: 'transition', pov_character: '沈策' },
  { id: 5, type: 'plot', tag: '', title: '送信人', description: '天亮后她去城南找那个送信的人，想问清这封信到底经过了几双手。铺子的门板却已经上了三天。', pov_character: '林晚' },
  { id: 6, type: 'plot', tag: '', title: '烧信', description: '她当着他的面把信凑到灯上。纸角卷起来的时候，她看见他的手动了一下，又收了回去。', scene_continuity: 'complete', pov_character: '林晚' },
];

/** 真实长度的一章：标题 + 七十多段，最后一段是「（本章完）」。 */
function longChapter(n: number): string {
  const base = [CHAPTERS[0], CHAPTERS[1], NEW_CHAPTER].map((c) => c.split(/\n\n/).slice(1)).flat();
  const paras: string[] = [];
  for (let i = 0; paras.length < 72; i += 1) paras.push(base[i % base.length]);
  return [`**第${n}回 · 长夜试笔**`, ...paras, '（本章完）'].join(String.fromCharCode(10, 10));
}

function makeBackend(): MockBackend {
  const backend = new MockBackend({
    stepMs: params.get('step') ? Number(params.get('step')) : scene.startsWith('story-writing') || scene === 'direct-writing' ? 30 : 0,
    chunkChars: 6,
    novels: [
      { id: 'n1', name: NAMES.n1, createdAt: '2026-04-27T04:33:27.963Z' },
      { id: 'n2', name: NAMES.n2, createdAt: '2026-03-22T05:44:29.925Z' },
      { id: 'n3', name: NAMES.n3, createdAt: '2026-02-24T06:47:08.927Z' },
      { id: 'n4', name: NAMES.n4, createdAt: '2026-02-23T03:01:41.911Z' },
    ],
    presets: [
      { id: 'p1', label: '', content: '雨夜，她在灯下重读一封三日前送到的信，门外有人站了很久。', sceneType: 'plot', group: '林晚' },
      { id: 'p2', label: '', content: '清晨，沈策在城南的茶铺里等一个不会来的人。', sceneType: 'daily', group: '沈策' },
      { id: 'p3', label: '', content: '七年前的那个冬夜，她第一次走进这间书房。', sceneType: 'plot', group: '林晚' },
      { id: 'p4', label: '', content: '渡口，船还没有开，两个人隔着半条跳板说话。', sceneType: 'daily' },
      { id: 'p5', label: '', content: '大雪封山的第三天。', sceneType: 'plot' },
    ],
    chapterText: (n) => (longChapters ? longChapter(n) : n <= CHAPTERS.length ? CHAPTERS[n - 1] : NEW_CHAPTER),
    cards: () => CARDS,
  });
  for (let i = 1; i <= 23; i += 1) {
    backend.seedSession('n1', `old-${i}`, `存档 #${i}`, 0, new Date(Date.parse('2026-10-01T08:00:00Z') + i * 86_400_000 * 2.3).toISOString());
  }
  backend.seedSession('n1', 's1', '存档 #24', 2, '2026-12-22T13:20:00Z');
  backend.seedSession('n1', 'empty', '存档 #25', 0, '2026-12-24T09:00:00Z');
  const fresh = backend.seedSession('n1', 'review', '存档 #26', 2, '2026-12-24T10:00:00Z');
  if (scene === 'story-review' || scene === 'story-phase2applied' || scene === 'story-stale') {
    fresh.pending = {
      runId: 'run-x',
      chapter_text: scene === 'story-stale' ? '' : NEW_CHAPTER,
      chapter_number: 3,
      chapter_title: '第三回',
      action_type: 'plot',
      pov_character: '林晚',
      phase2Applied: scene === 'story-phase2applied',
      chapter_truncated: false,
      critic_result:
        scene === 'story-review'
          ? {
              passed: true,
              score: { plot: 8, character: 8, writing: 9, consistency: 9 },
              issues: [
                { severity: 'minor', check: '节奏', description: '「抽屉是空的」之后的心理停顿略短，转折来得急了一点。', suggestion: '可以多留一两句她的迟疑。' },
                { severity: 'minor', check: '信息', description: '帘后那个人的身份留得很好，但前文没有交代书房平时有没有人来。' , suggestion: '' },
              ],
              revision_instructions: '在发现抽屉是空的之后，多写两句她的迟疑。',
            }
          : { passed: true, issues: [] },
    };
  }
  if (scene === 'story-failed') backend.failWriterWith = '写正文的模型今天的会员额度用完了，过一会儿再试，或者到电脑上换一个模型。';
  if (scene === 'story-writing-polling' || scene === 'story-writing-polling-old') backend.dropNextStreamAfter = 30;
  if (scene === 'story-writing-polling-old') backend.liveTextSupported = false; // 旧版电脑端：不续接正文
  if (scene === 'offline' || scene === 'story-offline' || scene === 'saves-offline' || scene === 'story-cached-offline' || scene === 'saves-cached-offline') {
    backend.offline = true;
  }

  // 旧版直写
  backend.directCards = [
    { key: 'a', name: '洋馆', openings: ['【清晨，女仆长来叫他起床】', '【雨夜，有位不速之客敲响了洋馆的门】', '【午后，花房里只剩下两个人】', '【深夜，书房的灯还亮着】'], defaultOpening: 2 },
    { key: 'b', name: '长夜行 · 旧版', openings: ['渡口，船还没有开。', '大雪封山的第三天。'], defaultOpening: 1 },
  ];
  const reply = (n: number, title: string) =>
    `# 第${'一二三四五'[n - 1]}回 ${title}\n\n门铃响到第三声的时候，她才放下手里的银烛台。\n\n雨下得很大。透过门上的彩色玻璃，只看得见一个被水汽晕开的黑色人影，一动不动地站在台阶上，像是已经在那里等了很久。\n\n“这么晚了。”她低声说，手已经搭在了门闩上。\n\n---\n<details><summary>女性角色状态</summary>\n心情：警觉里带着一点好奇\n衣着：深色长裙，白围裙\n</details>\n<details><summary>短期记忆区</summary>\n雨夜，有人敲门。\n</details>\n\n# 【当前视角】接下来的行动选择\n**1** 【开门】\n   - 拉开门闩，请那位客人进来避雨\n**2** 【隔门相问】\n   - 不开门，先隔着玻璃问清来意\n**3** 【去叫人】\n   - 转身上楼，把这件事告诉主人`;
  backend.directSaves.set('dp1', {
    id: 'dp1',
    cardName: '洋馆',
    provider: 'deepseek',
    model: 'deepseek-v4-pro',
    turns: [
      { id: 't1', user: '【雨夜，有位不速之客敲响了洋馆的门】', userKind: 'opening', assistant: reply(1, '夜雨叩门'), costUsd: 0.033, elapsedMs: 272_000, finishReason: 'stop', provider: 'deepseek' },
      { id: 't2', user: '**2** 【隔门相问】\n   - 不开门，先隔着玻璃问清来意', userKind: 'option', assistant: reply(2, '隔门三问'), costUsd: 0.059, elapsedMs: 215_000, finishReason: 'stop', provider: 'deepseek' },
    ],
  });
  backend.directSaves.set('dp2', { id: 'dp2', cardName: '长夜行 · 旧版', provider: 'gemini-sub', model: 'gemini', turns: [] });
  return backend;
}

function makeServices(backend: MockBackend): { services: WriterServices; ready: Promise<void> } {
  const configGateway = new InMemorySettingsGateway();
  const memoryGateway = new InMemorySettingsGateway();
  const configured = scene !== 'welcome';
  const now = Date.now();
  const config = sanitizeWriterConfig({
    servers: configured
      ? [
          { id: 'lan', label: '家里（局域网）', url: 'http://192.168.50.20:3000' },
          { id: 'tun', label: '外面（隧道）', url: 'https://quiet-river-4821.tunnel.example' },
        ]
      : [],
    lastGoodId: 'lan',
  });
  const memory =
    scene === 'home-empty'
      ? { v: 1, saves: {}, direct: {} }
      : {
          v: 1,
          direct: {},
          saves: {
            'n1/s1': { novelId: 'n1', sessionId: 's1', novelName: NAMES.n1, sessionName: '存档 #24', openedAt: now - 9 * 60_000, chapterCount: 2, lastTitle: '一盏温茶分宾主', status: scene === 'home-writing' ? 'writing' : 'choose', intent: null, memo: null, reading: null },
            'n2/x1': { novelId: 'n2', sessionId: 'x1', novelName: NAMES.n2, sessionName: '存档 #7', openedAt: now - 26 * 3_600_000, chapterCount: 5, lastTitle: '渡口', status: 'review', intent: null, memo: null, reading: null },
            'n1/old-21': { novelId: 'n1', sessionId: 'old-21', novelName: NAMES.n1, sessionName: '存档 #21', openedAt: now - 4 * 86_400_000, chapterCount: 1, lastTitle: '灯下旧信惊残梦', status: 'choose', intent: null, memo: null, reading: null },
            'n3/y1': { novelId: 'n3', sessionId: 'y1', novelName: NAMES.n3, sessionName: '雪夜那一档', openedAt: now - 9 * 86_400_000, chapterCount: 12, lastTitle: '大雪封山', status: 'failed', intent: null, memo: null, reading: null },
          },
        };
  // 「手机上缓存过上次内容」的几个场景：先把缓存写好
  const cacheGateway = memoryCacheFactory();
  const cache = new WriterCache(cacheGateway);
  const seeded =
    scene === 'story-cached-offline' || scene === 'story-verifying' || scene === 'saves-cached-offline'
      ? Promise.all([
          cache.setStory('n1', 's1', { chapters: backend.session('n1', 's1').chapters, phase: { kind: 'choose', options: CARDS } }),
          cache.setSessions('n1', [...(backend as unknown as { sessionList: Map<string, never[]> }).sessionList.get('n1')!]),
        ]).then(() => cache.settle())
      : Promise.resolve();
  // 「核对中」：电脑那边迟迟不回（探路之外的 GET 都挂着）
  let transport: Transport = createFakeTransport(backend.handler);
  if (scene === 'story-verifying') {
    const inner = transport;
    transport = (req) => (req.method === 'GET' && !req.url.includes('/api/reading-prefs') ? new Promise(() => {}) : inner(req));
  }
  // lag=<毫秒>：每个 GET 都晚这么久才回（模拟隧道 / 蜂窝数据）
  const lag = Number(params.get('lag') ?? 0);
  if (lag > 0) {
    const inner = transport;
    transport = (req) => (req.method === 'GET' ? new Promise((r) => setTimeout(r, lag)).then(() => inner(req)) : inner(req));
  }
  const ready = Promise.all([configGateway.write(JSON.stringify(config)), memoryGateway.write(JSON.stringify(memory)), seeded]).then(() => undefined);
  // net=0：手机自己没网；默认手机有网（连不上时报「电脑没回应」）
  const online = params.get('net') !== '0';
  return { services: { transport, configGateway, memoryGateway, cacheGateway, checkInternet: async () => online }, ready };
}

const ROUTES: Record<string, Route | 'tabs'> = {
  welcome: 'tabs',
  home: 'tabs',
  'home-empty': 'tabs',
  'home-writing': 'tabs',
  offline: 'tabs',
  saves: { name: 'saves', novel: { id: 'n1', name: '灯下旧信' } },
  'saves-offline': { name: 'saves', novel: { id: 'n1', name: '灯下旧信' } },
  'saves-cached-offline': { name: 'saves', novel: { id: 'n1', name: '灯下旧信' } },
  'story-cached-offline': { name: 'story', ctx: { novelId: 'n1', sessionId: 's1' }, novelName: '灯下旧信', sessionName: '存档 #24' },
  'story-verifying': { name: 'story', ctx: { novelId: 'n1', sessionId: 's1' }, novelName: '灯下旧信', sessionName: '存档 #24' },
  'story-choose': { name: 'story', ctx: { novelId: 'n1', sessionId: 's1' }, novelName: '灯下旧信', sessionName: '存档 #24' },
  'story-writing': { name: 'story', ctx: { novelId: 'n1', sessionId: 's1' }, novelName: '灯下旧信', sessionName: '存档 #24' },
  'story-writing-polling': { name: 'story', ctx: { novelId: 'n1', sessionId: 's1' }, novelName: '灯下旧信', sessionName: '存档 #24' },
  'story-writing-polling-old': { name: 'story', ctx: { novelId: 'n1', sessionId: 's1' }, novelName: '灯下旧信', sessionName: '存档 #24' },
  'story-failed': { name: 'story', ctx: { novelId: 'n1', sessionId: 's1' }, novelName: '灯下旧信', sessionName: '存档 #24' },
  'story-offline': { name: 'story', ctx: { novelId: 'n1', sessionId: 's1' }, novelName: '灯下旧信', sessionName: '存档 #24' },
  'story-opening': { name: 'story', ctx: { novelId: 'n1', sessionId: 'empty' }, novelName: '灯下旧信', sessionName: '存档 #25' },
  'story-review': { name: 'story', ctx: { novelId: 'n1', sessionId: 'review' }, novelName: '灯下旧信', sessionName: '存档 #26' },
  'story-phase2applied': { name: 'story', ctx: { novelId: 'n1', sessionId: 'review' }, novelName: '灯下旧信', sessionName: '存档 #26' },
  'story-stale': { name: 'story', ctx: { novelId: 'n1', sessionId: 'review' }, novelName: '灯下旧信', sessionName: '存档 #26' },
  'direct-home': { name: 'directHome' },
  'direct-play': { name: 'direct', id: 'dp1', cardName: '洋馆' },
  'direct-writing': { name: 'direct', id: 'dp2', cardName: '长夜行 · 旧版', opening: '渡口，船还没有开。' },
};

// ── 进场后自动做的动作（按 testID 点、滚到底），用来摆出需要操作才出现的状态 ──

const byId = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

async function waitFor(id: string, ms = 4000): Promise<HTMLElement | null> {
  const start = Date.now();
  for (;;) {
    const el = byId(id);
    if (el) return el;
    if (Date.now() - start > ms) return null;
    await wait(40);
  }
}

async function scrollEnd(listId: string): Promise<void> {
  const el = await waitFor(listId);
  if (el) el.scrollTop = el.scrollHeight;
  await wait(120);
  if (el) el.scrollTop = el.scrollHeight;
}

async function runActions(backend: MockBackend): Promise<void> {
  for (const step of action.split(',').filter(Boolean)) {
    const [verb, arg = ''] = step.split(':');
    if (verb === 'end') await scrollEnd(arg || 'story-list');
    else if (verb === 'click') (await waitFor(arg))?.click();
    // show:<testID>：把这个元素滚进屏幕（没有 testID 的 ScrollView 里用，比如创作区首页）
    else if (verb === 'show') (await waitFor(arg))?.scrollIntoView({ block: 'center' });
    // tap：点屏幕正中（或 tap:<y 像素>）的那块，像读者点正文出底栏（不用知道那里排的是第几段）
    else if (verb === 'tap') (document.elementFromPoint(window.innerWidth / 2, Number(arg) || window.innerHeight / 2) as HTMLElement | null)?.click();
    else if (verb === 'wait') await wait(Number(arg) || 300);
    else if (verb === 'hold') backend.holdBefore(arg);
    else if (verb === 'top') {
      const el = await waitFor(arg || 'story-list');
      if (el) el.scrollTop = 0;
    } else if (verb === 'pos') {
      // 滚到指定像素（pos:2200）；看「读到一半」这类中间状态用（虚拟列表滚完内容高度会变，滚一次再看结果）
      const el = await waitFor('story-list');
      if (el) {
        el.scrollTop = Number(arg) || 0;
        await wait(700);
      }
    }
    await wait(60);
  }
  document.body.setAttribute('data-ready', '1');
}

function StatusBarMock({ dark }: { dark: boolean }) {
  const color = dark ? '#f2f0ea' : '#1a1814';
  return (
    <View pointerEvents="none" style={{ position: 'absolute', top: 0, left: 0, right: 0, height: 54, flexDirection: 'row', alignItems: 'flex-end', justifyContent: 'space-between', paddingHorizontal: 34, paddingBottom: 12, zIndex: 999 }}>
      <Text style={{ color, fontSize: 16, fontWeight: '600' }}>9:41</Text>
      <View style={{ position: 'absolute', top: 11, left: 0, right: 0, alignItems: 'center' }}>
        <View style={{ width: 122, height: 35, borderRadius: 18, backgroundColor: '#000' }} />
      </View>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
        <View style={{ flexDirection: 'row', alignItems: 'flex-end', gap: 2 }}>
          {[5, 7, 9, 11].map((h) => (
            <View key={h} style={{ width: 3, height: h, borderRadius: 1, backgroundColor: color }} />
          ))}
        </View>
        <View style={{ width: 25, height: 12, borderRadius: 3.5, borderWidth: 1, borderColor: color, padding: 1.5, opacity: 0.9 }}>
          <View style={{ flex: 1, width: '78%', borderRadius: 1.5, backgroundColor: color }} />
        </View>
      </View>
    </View>
  );
}

function HomeIndicator({ dark }: { dark: boolean }) {
  return (
    <View pointerEvents="none" style={{ position: 'absolute', bottom: 8, left: 0, right: 0, alignItems: 'center', zIndex: 999 }}>
      <View style={{ width: 138, height: 5, borderRadius: 3, backgroundColor: dark ? '#f2f0ea' : '#1a1814', opacity: 0.85 }} />
    </View>
  );
}

function Preview() {
  const { backend, services, ready } = useMemo(() => {
    const b = makeBackend();
    return { backend: b, ...makeServices(b) };
  }, []);
  const settingsGateway = useMemo(() => {
    const g = new InMemorySettingsGateway();
    void g.write(JSON.stringify({ ...DEFAULT_SETTINGS, themeId, fontId }));
    return g;
  }, []);
  const baseRoute = ROUTES[scene] ?? 'tabs';
  // sname=：换一个存档名（看名字很长时顶栏副标题怎么截）
  const sname = params.get('sname');
  const route = sname && baseRoute !== 'tabs' && baseRoute.name === 'story' ? { ...baseRoute, sessionName: sname } : baseRoute;
  const inReader = route !== 'tabs' && (route.name === 'story' || route.name === 'direct');
  const darkChrome = inReader && (themeId === 'dark' || themeId === 'black');

  useMemo(() => {
    void ready.then(() => wait(250)).then(() => runActions(backend));
  }, [ready, backend]);

  return (
    <SettingsProvider gateway={settingsGateway}>
      <View style={{ flex: 1, backgroundColor: '#f5f4f0' }}>
        {route === 'tabs' ? <HomeTabs library={<View style={{ flex: 1 }} />} services={services} initialTab="writer" /> : <WriterRoot services={services} initialRoute={route} />}
        <StatusBarMock dark={darkChrome} />
        <HomeIndicator dark={darkChrome} />
      </View>
    </SettingsProvider>
  );
}

AppRegistry.registerComponent('preview', () => Preview);
AppRegistry.runApplication('preview', { rootTag: document.getElementById('root') });
