// 「入戏」的预览场景：用摆好的状态直接渲染各页，不发任何请求。
// 示例文字都是为截图现写的（一本不存在的书《长夜听剑录》），不是任何一本真实小说的内容。
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { Animated, View } from 'react-native';

import type { Character, Codex } from '../../src/lib/ai/codex';
import { DEFAULT_AI_CONFIG, sanitizeAiConfig, saveAiConfig } from '../../src/lib/ai/config';
import { INTERRUPTED_TEXT } from '../../src/lib/roleplay/controller';
import { InMemoryBookRepository } from '../../src/lib/import/repository';
import type { ControllerState } from '../../src/lib/roleplay/controller';
import type { Dossier } from '../../src/lib/roleplay/dossier';
import { DOSSIER_PROMPT_VERSION } from '../../src/lib/roleplay/dossier';
import { createMemoryRoleplayStore } from '../../src/lib/roleplay/store';
import { seedBook } from '../../src/lib/roleplay/testing/fixtures';
import type { RoleplaySession, RoleplayStage, RoleplayTurn, SessionMeta } from '../../src/lib/roleplay/types';
import { InMemorySettingsGateway } from '../../src/lib/settings/store';
import { resolveTheme } from '../../src/lib/settings/styles';
import { CodexCharacterCard } from '../../src/reader/CodexCharacterCard';
import { OverlayHost } from '../../src/reader/roleplay/layers';
import { NewSessionScreen, type NewSessionPreset } from '../../src/reader/roleplay/NewSessionScreen';
import { useLook } from '../../src/reader/roleplay/parts';
import { RoleplayHome } from '../../src/reader/roleplay/RoleplayHome';
import { RoleplayModal } from '../../src/reader/roleplay/RoleplayModal';
import { NOOP_ACTIONS } from '../../src/reader/roleplay/sessionActions';
import { SessionView } from '../../src/reader/roleplay/SessionScreen';
import { ReaderScreen } from '../../src/screens/ReaderScreen';
import { AiConfigProvider } from '../../src/settings/AiConfigContext';
import { useSettings } from '../../src/settings/SettingsContext';
import { FakeFileGateway, seedReader } from '../../src/test-utils/fakes';
import { PaletteProvider } from '../../src/writer/ui';

// 截图用的是无头浏览器的「虚拟时间」，弹簧动画在里面走不动（底部浮层会停在屏幕外）。
// 淡入这类短过渡也常常停在半路（页面上没有别的东西在动时）。预览里让弹簧和 300ms 以内的过渡
// 一步到位，浮层和面板才截得到；长的循环动画（呼吸的圆点、骨架）照旧。只影响这个预览包。
const instant = (value: Animated.Value, toValue: number) => ({
  start(done?: (r: { finished: boolean }) => void) {
    value.setValue(toValue);
    done?.({ finished: true });
  },
  stop() {},
});
const realTiming = Animated.timing;
const patched = Animated as unknown as { spring: unknown; timing: unknown };
patched.spring = (value: Animated.Value, config: { toValue: number }) => instant(value, config.toValue);
patched.timing = (value: Animated.Value, config: Animated.TimingAnimationConfig) =>
  (config.duration ?? 500) <= 300 && typeof config.toValue === 'number' ? instant(value, config.toValue) : realTiming(value, config);

const NOW = new Date(2026, 11, 26, 22, 30, 0).getTime();
const POS = { chapterIdx: 1, blockIdx: 3 };
const CHAPTER = '第十二章 夜雨听剑';

const SEEDED = seedBook(
  [
    { title: '第十一章 借伞', blocks: ['山雨来得急。', '柳照影把伞递给他，自己退回檐下。'] },
    { title: CHAPTER, blocks: ['雨是后半夜落下来的。', '沈砚把灯芯拨亮了些。', '听雨楼的琴声隔着半座山传过来。', '他听了一会儿，拿起了那柄伞。'] },
    { title: '第十三章 北来之客', blocks: ['前殿里只点了两盏灯。'] },
  ],
  'demo',
  '长夜听剑录',
);

// ── 图鉴里的人 ─────────────────────────────────────────────────────────────

function person(name: string, identity: string, events: string[] = [], aliases: string[] = []): Character {
  return {
    name,
    aliases: aliases.map((text) => ({ text, idx: 0 })),
    identity: [{ text: identity, idx: 0 }],
    groups: [],
    firstChapterIdx: 0,
    events: events.map((text, i) => ({ text, idx: i })),
  };
}

const CODEX: Codex = {
  characters: [
    person('沈砚', '藏锋阁弟子', ['拜入藏锋阁', '夜雨中见到空匣', '借了柳照影的伞', '奉命去前殿见客'], ['沈少侠']),
    {
      ...person('柳照影', '听雨楼的琴师', ['应掌门之邀上山', '山雨里把伞借给沈砚', '夜里独自在听雨楼抚琴'], ['柳姑娘']),
      groups: [{ name: '听雨楼', idx: 0 }],
      bio: [{ text: '听雨楼的琴师，名义上是掌门请来的客卿。眉眼清淡，说话爱绕着弯子逗人，对沈砚似乎格外留心。', idx: 1 }],
    },
    person('陆青崖', '沈砚的师弟', ['巡夜时撞见沈砚出门', '替师兄瞒下去向']),
    person('秦老', '守阁的老者', ['告诉沈砚剑已不在阁中']),
    person('苏晚', '掌门之女', ['回廊上传话']),
    person('顾长风', '北来之客'),
    person('阿蘅', '听雨楼的小童'),
    person('裴十三', '山下铁匠'),
    person('谢无咎', '藏锋阁掌门'),
    person('温如玉', '药庐的大夫'),
    person('韩七', '外门弟子'),
    person('白露', '苏晚的侍女'),
  ],
  terms: [],
  relations: [
    { from: '沈砚', to: '柳照影', kind: '借伞之谊', idx: 0 },
    { from: '沈砚', to: '陆青崖', kind: '师兄弟', idx: 0 },
    { from: '沈砚', to: '秦老', kind: '旧识', idx: 0 },
    { from: '柳照影', to: '谢无咎', kind: '客卿', idx: 0 },
    { from: '柳照影', to: '阿蘅', kind: '主仆', idx: 0 },
    { from: '苏晚', to: '沈砚', kind: '同门', idx: 0 },
  ],
};
const PRESENT = ['沈砚', '柳照影', '陆青崖'];

// ── 示例正文（原创） ───────────────────────────────────────────────────────

const REPLY_1 =
  '柳照影没有回头，指尖仍搭在弦上，只把最后一个音按住了。灯影在她侧脸上晃了一晃。\n' +
  '“沈少侠夜里登门，倒来问我睡没睡。”她这才抬眼，眼尾带着一点笑，“伞是还我的，还是寻个由头？”';
const REPLY_2 =
  '“路过。”她把这两个字在唇间又念了一遍，像是在尝它的真假。\n' +
  '她斟了一盏茶推过来，袖口有意无意擦过他的手背。“藏锋阁在山北，我这里在山南。沈少侠这一路，过得可真远。”';
const REPLY_3_HALF = '她没有立刻答话，只低头拨了一下弦。那一声很轻，像是替她叹了口气。\n“你若真想听，”她说，“就坐近些。隔着一张几案，我怕';

const PROSE = [
  '雨是入夜后才密起来的。柳照影撑着那柄青竹伞站在廊下，伞沿的水珠连成了线，一颗一颗砸在石阶上。',
  '她本可以叫阿蘅把伞送来。这念头在山道上转过三回，三回都被她自己按了下去。',
  '门开的时候，沈砚手里还握着半卷剑谱，衣襟松松系着，显然没料到有客。他看见是她，怔了一瞬，才侧身让出路来。',
  '“伞。”她把伞递过去，却没有松手。',
  '“……多谢。”他握住了伞柄的另一端。两个人隔着一柄伞站着，谁也没有先放开。檐下的灯被风吹得一暗，她听见自己的心跳，比雨声还乱。',
  '“沈少侠不请我进去坐坐？”她先笑了，笑里带着三分挑衅，“还是说，屋里藏了什么见不得人的？”',
  '他耳根慢慢红了，握伞的手却紧了紧。',
].join('\n\n');

const CARDS = [
  { title: '请她进屋', desc: '沈砚让开半步，把伞收了靠在门边。屋里只有一盏灯、一张矮几，她的目光落在那半卷剑谱上，又慢慢移回他脸上。' },
  { title: '就在廊下说话', desc: '他没有让开，只把伞撑开，遮住了两个人。雨声很大，要靠得很近，才听得清彼此在说什么。' },
  { title: '她转身要走', desc: '话一出口她便后悔了，松了手转身下阶。他若不拦，这一夜也就这样过去了。' },
  { title: '陆青崖撞见', desc: '回廊那头亮起一盏灯笼，是巡夜的师弟。两个人握着同一柄伞的样子，全落在了他眼里。' },
];

const DOSSIER: Dossier = {
  id: 'd-preview',
  name: '柳照影',
  focus: '沈砚',
  at: POS,
  sections: {
    身份与处境: '山南听雨楼的琴师，名义上是掌门请来的客卿。在山门里进出自由，人人待她客气，却没有一处真正属于她。',
    相貌与身段: '眉眼清淡，眼尾微微上挑，笑起来才显出几分艳色。身量高挑，惯穿月白衫子，袖口总带着一点松烟墨的气味。',
    性情: '嘴上从不肯吃亏，心里却软。最怕别人看穿她在意什么，所以总抢在前头，把真话说成玩笑。',
    说话: '对生人客气而疏远，句子短。对沈砚则爱绕着弯子逗他，一句话里藏三分试探；真恼了反而不出声。',
    称呼: '自称「我」。叫沈砚「沈少侠」，只有一回失口，叫过他的名字。',
    与要紧的人: '和沈砚：山雨里借过他一柄伞，此后几次借故往来。她心里清楚自己为什么留意他，这件事他还不知道。\n和阿蘅：名为主仆，实则当妹妹看，有话只肯同她说半句。',
    眼下: '雨夜，独自在听雨楼抚琴，琴声停在半阕上。那柄伞还没有还回来。',
  },
  quotes: ['伞是还我的，还是寻个由头？', '沈少侠这一路，过得可真远。', '我说笑的，你当真做什么。'],
  runs: [],
  partial: false,
  model: 'preview',
  promptVersion: DOSSIER_PROMPT_VERSION,
  createdAt: NOW,
};

// ── 摆状态用的小工具 ───────────────────────────────────────────────────────

let seq = 0;
function turn(role: RoleplayTurn['role'], kind: RoleplayTurn['kind'], text: string, extra: Partial<RoleplayTurn> = {}): RoleplayTurn {
  seq += 1;
  return { id: `t${seq}`, role, kind, text, status: 'done', createdAt: NOW, pos: POS, ...extra };
}

function makeSession(mode: RoleplaySession['mode'], turns: RoleplayTurn[], extra: Partial<RoleplaySession> = {}): RoleplaySession {
  return {
    id: `s-${mode}`,
    bookId: 'demo',
    mode,
    target: '柳照影',
    targetAliases: ['柳姑娘'],
    persona: { kind: 'book', name: '沈砚' },
    quality: mode === 'chat' ? 'fast' : 'fine',
    createdAt: NOW,
    updatedAt: NOW,
    turns,
    at: POS,
    ...extra,
  };
}

function st(session: RoleplaySession, patch: Partial<ControllerState> = {}): ControllerState {
  return { session, busy: false, stage: null, cardsBusy: false, waitingWhole: false, preparing: false, notice: null, ...patch };
}

const CHAT_TURNS = () => [
  turn('user', 'say', '（把伞靠在门边）这么晚了，你还没睡？'),
  turn('assistant', 'reply', REPLY_1),
  turn('user', 'say', '雨太大，路过。（在她对面坐下）'),
  turn('assistant', 'reply', REPLY_2),
];

const WRITE: RoleplayStage = { kind: 'writing' };

function chatState(arg?: string): ControllerState {
  switch (arg) {
    case 'empty':
      return st(makeSession('chat', [], { scene: '雨夜，听雨楼。她独自抚琴，你来还伞。' }));
    case 'dossier':
      return st(makeSession('chat', [turn('user', 'say', '（把伞靠在门边）这么晚了，你还没睡？'), turn('assistant', 'reply', '', { status: 'streaming' })]), {
        busy: true,
        stage: { kind: 'dossier', who: '柳照影', step: 'write' },
      });
    case 'thinking':
      return st(makeSession('chat', [...CHAT_TURNS(), turn('user', 'say', '那首曲子，叫什么名字？'), turn('assistant', 'reply', '', { status: 'streaming' })]), {
        busy: true,
        stage: { kind: 'thinking' },
      });
    case 'writing':
      return st(makeSession('chat', [...CHAT_TURNS(), turn('user', 'say', '那首曲子，叫什么名字？'), turn('assistant', 'reply', REPLY_3_HALF, { status: 'streaming' })]), {
        busy: true,
        stage: WRITE,
      });
    case 'error':
      return st(
        makeSession('chat', [
          ...CHAT_TURNS(),
          turn('user', 'say', '那首曲子，叫什么名字？'),
          turn('assistant', 'reply', REPLY_3_HALF, { status: 'error', errorText: '连不上 AI 服务，请检查网络后再试。' }),
        ]),
      );
    case 'stopped':
      return st(makeSession('chat', [...CHAT_TURNS(), turn('user', 'say', '那首曲子，叫什么名字？'), turn('assistant', 'reply', REPLY_3_HALF, { status: 'stopped' })]));
    case 'cut':
      return st(
        makeSession('chat', [
          ...CHAT_TURNS(),
          turn('user', 'say', '那首曲子，叫什么名字？'),
          turn('assistant', 'reply', REPLY_3_HALF, { status: 'error', errorText: INTERRUPTED_TEXT }),
        ]),
      );
    case 'notice':
      return st(makeSession('chat', CHAT_TURNS()), { notice: '没换成：连不上 AI 服务，请检查网络后再试。原来那一版还在。' });
    default:
      return st(makeSession('chat', CHAT_TURNS()));
  }
}

function storyState(arg?: string): ControllerState {
  const premise = turn('user', 'premise', '雨夜，她来还伞。');
  switch (arg) {
    case 'writing':
      return st(makeSession('story', [premise, turn('assistant', 'prose', PROSE.split('\n\n').slice(0, 3).join('\n\n'), { status: 'streaming' })]), { busy: true, stage: WRITE });
    case 'dossier':
      return st(makeSession('story', [premise, turn('assistant', 'prose', '', { status: 'streaming' })]), {
        busy: true,
        stage: { kind: 'dossier', who: '柳照影', step: 'scan' },
      });
    case 'cardsbusy':
      return st(makeSession('story', [premise, turn('assistant', 'prose', PROSE)]), { cardsBusy: true, stage: { kind: 'cards' } });
    case 'nocards':
      return st(makeSession('story', [premise, turn('assistant', 'prose', PROSE, { cardsFailed: true })]));
    case 'error':
      return st(makeSession('story', [premise, turn('assistant', 'prose', '', { status: 'error', errorText: 'AI 服务的账户余额不足，充值后再试。' })]));
    case 'cut':
      return st(makeSession('story', [premise, turn('assistant', 'prose', PROSE.split('\n\n').slice(0, 3).join('\n\n'), { status: 'error', errorText: INTERRUPTED_TEXT })]));
    default:
      return st(makeSession('story', [premise, turn('assistant', 'prose', PROSE, { cards: CARDS, summary: '她冒雨来还伞，两人在门口僵住。' })]));
  }
}

const METAS: SessionMeta[] = [
  { id: 'a', mode: 'chat', target: '柳照影', persona: { kind: 'book', name: '沈砚' }, createdAt: NOW, updatedAt: NOW - 4 * 60_000, rounds: 12, preview: '“路过。”她把这两个字在唇间又念了一遍，像是在尝它的真假。', at: POS, dossierIds: [] },
  { id: 'b', mode: 'story', target: '柳照影', persona: { kind: 'book', name: '沈砚' }, createdAt: NOW, updatedAt: NOW - 26 * 3_600_000, rounds: 2, preview: '雨是入夜后才密起来的。柳照影撑着那柄青竹伞站在廊下，伞沿的水珠连成了线。', at: POS, dossierIds: [] },
  { id: 'c', mode: 'chat', target: '陆青崖', persona: { kind: 'custom', name: '过路的书生' }, createdAt: NOW, updatedAt: NOW - 3 * 86_400_000, rounds: 3, preview: '陆青崖把灯笼往上提了提，照清了来人的脸，这才松了按剑的手。', at: POS, dossierIds: [] },
];

// ── 外壳 ───────────────────────────────────────────────────────────────────

/** 和入戏弹层里一样的外壳：阅读主题推出的配色 + 页面底色。 */
function Frame({ children }: { children: ReactNode }) {
  const { palette } = useLook();
  return (
    <PaletteProvider value={palette}>
      <View style={{ flex: 1, backgroundColor: palette.bg }}>
        {/* 和弹层里一样：浮层（写一句等）画在最外面一层 */}
        <OverlayHost>{children}</OverlayHost>
      </View>
    </PaletteProvider>
  );
}

/** 页面渲染出来之后在网页里做一个动作（滚到底、点一张卡）。 */
function useAfterRender(fn: () => void, ms = 500) {
  useEffect(() => {
    const t = setTimeout(fn, ms);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
}

function click(testId: string) {
  (document.querySelector(`[data-testid="${testId}"]`) as HTMLElement | null)?.click();
}
/**
 * 模拟一根手指按下后拖到一半、不松手（截「手势进行中」的图）。走的是 react-native-web 的触摸事件，
 * 也就是 App 里真实的手势代码。每一步隔一个定时器，让时间戳往前走（PanResponder 按时间戳去重）。
 * from：testID + 在这个元素里 (fx, fy) 比例的起手位置。
 */
function touchDragHold(from: { testId: string; fx: number; fy: number; rightEdge?: boolean }, dx: number, dy: number, steps = 8) {
  // 事件直接发给这个元素（不用 elementFromPoint）。
  const el = document.querySelector(`[data-testid="${from.testId}"]`) as HTMLElement | null;
  if (!el) return;
  const r = el.getBoundingClientRect();
  // 无头浏览器的窗口有最小宽度（实测 491），比 390 的页面宽，App 读到的「屏宽」是窗口宽：
  // 右边缘起手要按窗口宽度算，才落在 App 认的右边缘里。真机上窗口就是屏幕，没有这个差别。
  const x0 = from.rightEdge ? window.innerWidth - 6 : r.left + r.width * from.fx;
  const y0 = r.top + r.height * from.fy;
  const mk = (x: number, y: number) => new Touch({ identifier: 7, target: el, clientX: x, clientY: y, pageX: x, pageY: y });
  const fire = (type: string, t: Touch) =>
    el.dispatchEvent(new TouchEvent(type, { bubbles: true, cancelable: true, touches: [t], targetTouches: [t], changedTouches: [t] }));
  fire('touchstart', mk(x0, y0));
  for (let i = 1; i <= steps; i++) {
    setTimeout(() => fire('touchmove', mk(x0 + (dx * i) / steps, y0 + (dy * i) / steps)), i * 40);
  }
}

function scrollToEnd(testId: string) {
  const el = document.querySelector(`[data-testid="${testId}"]`) as HTMLElement | null;
  if (el) el.scrollTop = el.scrollHeight;
}

const noop = () => {};
const store = createMemoryRoleplayStore();
const common = { book: SEEDED.book, chapters: SEEDED.chapters, getPos: () => POS, store, onOpenSettings: noop };

function Session({ state, preset, after, now }: { state: ControllerState; preset?: Parameters<typeof SessionView>[0]['preset']; after?: () => void; now?: typeof POS }) {
  useAfterRender(() => after?.());
  return (
    <Frame>
      <SessionView {...common} getPos={() => now ?? POS} state={state} actions={NOOP_ACTIONS} onBack={noop} onDelete={noop} preset={{ startedAt: Date.now() - 23_000, ...preset }} />
    </Frame>
  );
}

function NewScene({ mode, preset, scroll }: { mode: 'chat' | 'story'; preset?: NewSessionPreset; scroll?: number }) {
  useAfterRender(() => {
    const el = document.querySelector('[data-testid="rp-new-scroll"]') as HTMLElement | null;
    if (el && scroll) el.scrollTop = scroll;
  });
  const getDeps = () => ({ fs: SEEDED.fs, store, config: DEFAULT_AI_CONFIG });
  return (
    <Frame>
      <NewSessionScreen
        {...common}
        chapterLabel={CHAPTER}
        furthest={{ chapterIdx: 2, blockIdx: 1 }}
        codex={CODEX}
        presentNames={PRESENT}
        getDeps={getDeps}
        codexNotesFor={() => undefined}
        initialMode={mode}
        onBack={noop}
        onStart={noop}
        preset={preset}
      />
    </Frame>
  );
}

function CardScene({ longName }: { longName?: boolean }) {
  const { settings } = useSettings();
  const theme = resolveTheme(settings.themeId);
  const character = longName ? { ...CODEX.characters[1], name: '听雨楼的柳照影姑娘' } : CODEX.characters[1];
  return (
    <View style={{ flex: 1, backgroundColor: theme.background, paddingHorizontal: 20, paddingTop: 50 }}>
      <CodexCharacterCard
        character={character}
        characters={CODEX.characters}
        relations={CODEX.relations}
        theme={theme}
        onBack={noop}
        onSelectCharacter={noop}
        onAskAbout={noop}
        onRoleplay={noop}
      />
    </View>
  );
}

/** 阅读页 + 点一下正文把底栏叫出来。width：模拟更窄的手机。 */
/**
 * 单手手势的截图（readerbar-<主题>-thumb*）：点开底栏里的一个面板，再按住拖到一半。
 * thumbai 问书面板顶部往下拖；thumbset 排版面板往下拖；thumbjump 进度面板往下拖；
 * thumbtoc 目录从右边缘往左划；thumbbook 书签（不拖，看底部那一行）。
 * thumbaiedge / thumbsetedge / thumbjumpedge：问书、排版、进度面板从右边缘往左划（2026-12-30 补的边缘返回）。
 */
const THUMB: Record<string, { open: string; drag?: () => void }> = {
  thumbai: { open: 'reader-bar-ai', drag: () => touchDragHold({ testId: 'ai-drag-handle', fx: 0.72, fy: 0.4 }, 0, 230) },
  thumbset: { open: 'reader-bar-typography', drag: () => touchDragHold({ testId: 'reader-settings-sheet', fx: 0.72, fy: 0.08 }, 0, 150) },
  thumbjump: { open: 'progress-jump-open', drag: () => touchDragHold({ testId: 'progress-jump-sheet', fx: 0.72, fy: 0.12 }, 0, 70) },
  thumbtoc: { open: 'reader-bar-toc', drag: () => touchDragHold({ testId: 'toc-sheet', fx: 1, fy: 0.5, rightEdge: true }, -150, 6) },
  thumbbook: { open: 'reader-bar-bookmarks' },
  thumbaiedge: { open: 'reader-bar-ai', drag: () => touchDragHold({ testId: 'ai-edge-back-page', fx: 1, fy: 0.6, rightEdge: true }, -150, 6) },
  thumbsetedge: { open: 'reader-bar-typography', drag: () => touchDragHold({ testId: 'reader-settings-edge-back-page', fx: 1, fy: 0.7, rightEdge: true }, -150, 6) },
  thumbjumpedge: { open: 'progress-jump-open', drag: () => touchDragHold({ testId: 'progress-jump-edge-back-page', fx: 1, fy: 0.85, rightEdge: true }, -150, 6) },
};

function ReaderBarScene({ width, ai, thumb }: { width?: number; ai?: boolean; thumb?: string }) {
  const t = thumb ? THUMB[thumb] : undefined;
  const [deps, setDeps] = useState<{ repo: InMemoryBookRepository; fs: FakeFileGateway } | null>(null);
  useEffect(() => {
    if (width) {
      document.body.style.width = `${width}px`;
      (document.getElementById('root') as HTMLElement).style.width = `${width}px`;
    }
    const repo = new InMemoryBookRepository();
    const fs = new FakeFileGateway();
    void seedReader(repo, fs, {
      bookId: 'demo',
      title: '长夜听剑录',
      chapters: [
        { title: CHAPTER, body: ['雨是后半夜落下来的。起初只有檐角几声，像谁在暗处数着铜钱，不多时便连成了一片。', '沈砚把灯芯拨亮了些。听雨楼的琴声隔着半座山传过来，断断续续的，像一句没有说完的话。', '“师兄，这么晚了还出门？”陆青崖提着灯笼站在回廊那头。', '“还伞。”他说。'].join('\n') },
        { title: '第十三章 北来之客', body: '前殿里只点了两盏灯。' },
      ],
      progressChapterIndex: 0,
    }).then(() => setDeps({ repo, fs }));
  }, [width]);
  const aiGateway = useMemo(() => {
    const gw = new InMemorySettingsGateway();
    // 已配置、已同意：点开 AI 看到的是正常的问书空页（顶栏有「入戏」）
    if (ai) void saveAiConfig(gw, sanitizeAiConfig({ enabled: true, apiKey: 'sk-preview', consentAt: 1 }));
    return gw;
  }, [ai]);
  useEffect(() => {
    if (!deps || !ai || t) return;
    const timer = setTimeout(() => click('reader-bar-ai'), 1500);
    return () => clearTimeout(timer);
  }, [deps, ai, t]);
  useEffect(() => {
    if (!deps || !t) return;
    const a = setTimeout(() => click(t.open), 1500);
    // 网页的焦点框（手机上没有）会在面板 / 遮罩外面画一圈黑边，截图前藏掉；
    // 边缘返回时页面的阴影，react-native-web 不认 shadowOpacity、画成一条实心黑边，按 iOS 上的样子（16% 的淡影）补回来
    const style = document.createElement('style');
    style.textContent =
      '*:focus,*:focus-visible{outline:none!important}' +
      '[data-testid="edge-back-page"]{box-shadow:4px 0 14px rgba(0,0,0,0.16)!important}';
    document.head.appendChild(style);
    const b = setTimeout(() => {
      (document.activeElement as HTMLElement | null)?.blur();
      t.drag?.();
    }, 3200);
    return () => {
      clearTimeout(a);
      clearTimeout(b);
      style.remove();
    };
  }, [deps, t]);
  useEffect(() => {
    if (!deps) return;
    // 等阅读页排出来，在正文上点一下（触摸事件），底栏才会出来
    const timer = setTimeout(() => {
      const el = document.querySelector('[data-testid="reader-surface"]') as HTMLElement | null;
      if (!el) return;
      const touch = new Touch({ identifier: 1, target: el, clientX: 190, clientY: 420, pageX: 190, pageY: 420 });
      el.dispatchEvent(new TouchEvent('touchstart', { bubbles: true, cancelable: true, touches: [touch], targetTouches: [touch], changedTouches: [touch] }));
      el.dispatchEvent(new TouchEvent('touchend', { bubbles: true, cancelable: true, touches: [], targetTouches: [], changedTouches: [touch] }));
    }, 700);
    return () => clearTimeout(timer);
  }, [deps]);
  if (!deps) return null;
  return (
    <AiConfigProvider gateway={aiGateway}>
      <ReaderScreen repo={deps.repo} fs={deps.fs} bookId="demo" onBack={noop} roleplayStore={store} />
    </AiConfigProvider>
  );
}

function GateScene({ configured }: { configured: boolean }) {
  // 网页里弹层会自动聚焦第一个按钮、画出焦点框（手机上没有）：截图前取消聚焦
  useAfterRender(() => (document.activeElement as HTMLElement | null)?.blur());
  return (
    <RoleplayModal
      visible
      onClose={noop}
      configured={configured}
      consented={false}
      onOpenSettings={noop}
      onConsent={noop}
      book={SEEDED.book}
      chapters={SEEDED.chapters}
      fs={SEEDED.fs}
      aiConfig={DEFAULT_AI_CONFIG}
      getPos={() => POS}
      currentChapterLabel={CHAPTER}
      codex={CODEX}
      presentNames={PRESENT}
      store={store}
    />
  );
}

function HomeScene({ arg }: { arg?: string }) {
  const { rs } = useLook();
  const sessions = arg === 'loading' ? null : arg === 'empty' ? [] : METAS;
  return (
    <Frame>
      <RoleplayHome
        chapterLabel={CHAPTER}
        chapterTitle={(idx) => SEEDED.chapters[idx]?.title ?? ''}
        theme={rs.theme}
        sessions={sessions}
        brokenId={arg === 'broken' ? 'b' : null}
        onNew={noop}
        onOpen={noop}
        onDelete={noop}
        onClose={noop}
        now={() => NOW}
      />
    </Frame>
  );
}

/** 场景表见 README.md。 */
export function RoleplayScene({ scene, arg }: { scene: string; arg?: string }) {
  switch (scene) {
    case 'readerbar':
      return <ReaderBarScene width={arg?.includes('w375') ? 375 : arg?.includes('w320') ? 320 : undefined} ai={arg?.startsWith('ai') || arg?.startsWith('thumbai')} thumb={arg?.startsWith('thumb') ? arg : undefined} />;
    case 'rpcard':
      return <CardScene longName={arg === 'long'} />;
    case 'rpgate':
      return <GateScene configured={arg !== 'config'} />;
    case 'rphome':
      return <HomeScene arg={arg} />;
    case 'rpnew':
      if (arg === 'story') {
        return <NewScene mode="story" scroll={330} preset={{ target: '柳照影', premise: '雨夜，她来还伞，站在门口不肯先松手。', ideas: ['雨夜，她来还伞，站在门口不肯先松手。', '清晨的藏书阁，两个人同时伸手去取同一卷琴谱。', '山下灯会，她扮作寻常女子，在人群里被他一眼认了出来。'] }} />;
      }
      if (arg === 'ideas') return <NewScene mode="story" scroll={330} preset={{ target: '柳照影', ideasStage: { kind: 'dossier', who: '柳照影', step: 'write' } }} />;
      if (arg === 'custom') {
        return <NewScene mode="chat" preset={{ target: '柳照影', personaMode: 'custom', customName: '过路的书生', customNote: '进山避雨的外乡人，不会武功，和山门里的人都不相识，只听过听雨楼琴师的名声。' }} />;
      }
      // 「整理一下」：语音输完还没整理 / 整理好了（出「撤销」）/ 正在整理。滚到设定框那里
      if (arg === 'customtidy' || arg === 'customtidied' || arg === 'customtidying') {
        const raw = '进山避雨的外乡人嗯 不会武功 和山门里的人都不相识 就是 只听过听雨楼琴师的名声';
        const tidied = '进山避雨的外乡人，不会武功，和山门里的人都不相识，只听过听雨楼琴师的名声。';
        const done = arg === 'customtidied';
        return <NewScene mode="chat" scroll={340} preset={{ target: '柳照影', personaMode: 'custom', customName: '过路的书生', customNote: done ? tidied : raw, tidyBefore: done ? raw : undefined, tidyBusy: arg === 'customtidying' }} />;
      }
      if (arg === 'blank') return <NewScene mode="chat" />;
      // 从哪里起：挑时间点的那一页 / 挑了更早的一章之后
      if (arg === 'when') return <NewScene mode="chat" preset={{ target: '柳照影', showWhen: true }} />;
      if (arg === 'early') return <NewScene mode="chat" scroll={120} preset={{ target: '柳照影', when: { kind: 'chapter', at: { chapterIdx: 0, blockIdx: 2 } } }} />;
      return <NewScene mode="chat" preset={{ target: '柳照影' }} />;
    case 'rpchat':
      // 读远了再点开旧存档：这场戏停在第十一章，眼下读到第十二章
      if (arg === 'ask' || arg === 'askmore') {
        const old = makeSession('chat', CHAT_TURNS().map((t) => ({ ...t, pos: { chapterIdx: 0, blockIdx: 2 } })), { at: { chapterIdx: 0, blockIdx: 2 } });
        return <Session state={st(old)} after={arg === 'askmore' ? () => click('rp-more') : undefined} />;
      }
      if (arg === 'preparing') {
        return <Session state={st(makeSession('chat', CHAT_TURNS()), { busy: true, preparing: true, stage: { kind: 'dossier', who: '柳照影', step: 'write' } })} />;
      }
      return <Session state={chatState(arg)} after={() => (arg === 'more' ? click('rp-more') : scrollToEnd('rp-chat-list'))} />;
    case 'rpstory':
      if (arg === 'cards') {
        return (
          <Session
            state={storyState()}
            after={() => {
              click('rp-card-0');
              setTimeout(() => {
                const list = document.querySelector('[data-testid="rp-story-list"]') as HTMLElement | null;
                const card = document.querySelector('[data-testid="rp-card-0"]') as HTMLElement | null;
                if (list && card) list.scrollTop += card.getBoundingClientRect().top - 300;
              }, 300);
            }}
          />
        );
      }
      if (arg === 'compose') return <Session state={storyState()} after={() => click('rp-story-compose')} />;
      if (arg === 'edit') return <Session state={storyState()} after={() => click('rp-card-edit-1')} />;
      return <Session state={storyState(arg)} after={arg && arg !== 'dossier' ? () => scrollToEnd('rp-story-list') : undefined} />;
    case 'rpdossier':
      return <Session state={chatState()} preset={{ dossier: arg === 'none' ? null : DOSSIER }} />;
    default:
      return null;
  }
}
