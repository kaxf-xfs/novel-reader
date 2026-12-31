// 界面预览入口：按 location.hash 渲染一个场景，给无头浏览器截图用（用法见 README.md）。
// 所有示例文字都是为截图现写的，不是任何一本真实小说的内容。
// 这个目录不参与 App 打包，也不在 tsc 的检查范围内（tsconfig 的 exclude）。
import { Buffer } from 'buffer';
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { Animated, ScrollView, View } from 'react-native';

import { EMPTY_PACE, recordAdvance } from '../../src/lib/atlas/pace';
import { savePace } from '../../src/lib/atlas/paceStore';
import type { AtlasChapter } from '../../src/lib/atlas/sections';
import { InMemoryBookRepository, type Bookmark } from '../../src/lib/import/repository';
import { createLocalCoverStore, installLocalCovers } from '../../src/lib/library/localCovers';
import type { ThemeId } from '../../src/lib/settings/settings';
import { InMemorySettingsGateway } from '../../src/lib/settings/store';
import { computeReaderStyles } from '../../src/lib/settings/styles';
import { BookAtlas } from '../../src/reader/atlas/BookAtlas';
import { ProgressJumpSheet } from '../../src/reader/ProgressJumpSheet';
import { TypesetBlock } from '../../src/reader/typeset/TypesetBlock';
import { LibraryScreen } from '../../src/screens/LibraryScreen';
import { ReaderScreen } from '../../src/screens/ReaderScreen';
import { AiConfigProvider } from '../../src/settings/AiConfigContext';
import { ReaderSettingsSheet } from '../../src/settings/ReaderSettingsSheet';
import { AiSettingsModal } from '../../src/settings/AiSettingsModal';
import { ReaderSyncProvider } from '../../src/settings/ReaderSyncContext';
import { INITIAL_SYNC_STATUS, type ReaderSync, type SyncStatus } from '../../src/lib/sync/syncManager';
import { AiPanel } from '../../src/reader/AiPanel';
import { CodexModal } from '../../src/reader/CodexModal';
import type { Codex } from '../../src/lib/ai/codex';
import type { AiChat } from '../../src/reader/useAiChat';
import type { ChatTurn } from '../../src/lib/ai/chatThread';
import { SettingsProvider, useSettings } from '../../src/settings/SettingsContext';
import { FakeFileGateway, seedReader } from '../../src/test-utils/fakes';
// @ts-expect-error 预览打包时图片内联成 data URL（见 build.mjs 的 loader）
import previewLocalCover from '../../assets/covers/wanming.jpg';
import { RoleplayScene } from './roleplayScenes';

(globalThis as unknown as { Buffer: typeof Buffer }).Buffer = Buffer;

// 无头浏览器里动画帧走得很慢，会截到「升起到一半」的画面：预览里让动画一步到位
// （和 scripts/writer-preview 同一个做法，只影响这个预览包）。地址带 ?anim=1 可以保留动画。
if (new URLSearchParams(location.search).get('anim') !== '1') {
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

const CH12 = [
  '雨是后半夜落下来的。起初只有檐角几声，像谁在暗处数着铜钱，不多时便连成了一片。',
  '沈砚把灯芯拨亮了些，抬头道:"你方才说,那柄剑不在藏锋阁?"',
  '“不在。”老者把斗笠搁在门边，声音压得很低，“三日前就有人取走了，留下的只是个空匣子......”',
  '所谓“藏锋阁”，不过是山门后一间不起眼的石屋。可屋里那只空匣，沈砚是亲眼见过的。',
  '※　　　　　　※　　　　　　※',
  '更多精校小说尽在某某书屋下载：www.example-books.com',
  '天亮时雨还没停.',
  '"师兄!"少女提着裙角从回廊那头跑来,"掌门让你即刻去前殿──他说,有客自北边来."',
  '沈砚应了一声，却没有动。他望着檐下垂落的雨线，忽然想起师父说过的话：',
  '“剑在匣中，是器；剑在心里，才是命。”',
  '他把这句话在心里默念了一遍，才转身往前殿走去。回廊尽头的铜铃被风吹得轻响，一声，又一声。',
].join('\n');

const CH13 = [
  '前殿里只点了两盏灯。',
  '来客坐在下首，一身灰布长衫，膝上横着一只狭长的木匣。见沈砚进来，他并不起身，只是笑了笑。',
  '“沈少侠，久仰。”',
  '“阁下是？”',
  '“一个送东西的人。”那人把木匣往前推了半尺，“有人托我把它带回来，物归原主。”',
].join('\n');

const BOOK = [
  { title: '第十二章 夜雨听剑', body: CH12 },
  { title: '第十三章 北来之客', body: CH13 },
  { title: '第十四章 匣中', body: '匣子打开的时候，殿里的灯暗了一瞬。' },
];

/** 卷首：卷标题自己是一条记录，后面跟着这一卷的第一章。 */
const VOLUME_BOOK = [
  { title: '第二卷 初入江湖', body: '山门之外，才是江湖。' },
  {
    title: '第一百一十九章 渡口',
    body: [
      '船是黄昏时靠岸的。',
      '“客官，往南还是往北？”船家把缆绳绕了两圈，头也不抬。',
      '沈砚望着对岸的灯火，没有立刻回答。',
    ].join('\n'),
  },
  { title: '第一百二十章', body: ['这一章没有名字。', '“有些事，不必有名字。”'].join('\n') },
];

function Provider({ theme, extra, children }: { theme: ThemeId; extra?: object; children: ReactNode }) {
  const gateway = useMemo(() => new InMemorySettingsGateway(), []);
  const [ready, setReady] = useState(false);
  useEffect(() => {
    void gateway.write(JSON.stringify({ themeId: theme, ...extra })).then(() => setReady(true));
  }, [gateway, theme, extra]);
  if (!ready) return null;
  return <SettingsProvider gateway={gateway}>{children}</SettingsProvider>;
}

/** 在阅读页正文上「点一下」（按下、抬起，不移动），呼出底部工具栏。 */
function tapReaderSurface(): boolean {
  const el = document.querySelector('[data-testid="reader-surface"]') as HTMLElement | null;
  if (!el) return false;
  const r = el.getBoundingClientRect();
  const point = { identifier: 1, target: el, clientX: r.left + r.width / 2, clientY: r.top + r.height / 2, pageX: r.left + r.width / 2, pageY: r.top + r.height / 2 };
  const touch = new Touch(point);
  el.dispatchEvent(new TouchEvent('touchstart', { bubbles: true, cancelable: true, touches: [touch], targetTouches: [touch], changedTouches: [touch] }));
  el.dispatchEvent(new TouchEvent('touchend', { bubbles: true, cancelable: true, touches: [], targetTouches: [], changedTouches: [touch] }));
  return true;
}

/** 两千多章的长书：只为看工具栏中间「第几章 / 共几章」最长的时候会不会被截。 */
const LONG_BOOK = Array.from({ length: 2463 }, (_, i) => ({ title: `第${i + 1}章 行路`, body: i === 1887 ? CH12 : '路还长。' }));

function ReaderScene({ chapter = 0, volume = false, bar = false, long = false }: { chapter?: number; volume?: boolean; bar?: boolean; long?: boolean }) {
  const [deps, setDeps] = useState<{ repo: InMemoryBookRepository; fs: FakeFileGateway } | null>(null);
  // bar：等正文排出来后点一下屏幕，截「工具栏呼出」的样子
  useEffect(() => {
    if (!bar || !deps) return;
    const timer = setInterval(() => {
      if (tapReaderSurface()) clearInterval(timer);
    }, 200);
    return () => clearInterval(timer);
  }, [bar, deps]);
  useEffect(() => {
    const repo = new InMemoryBookRepository();
    const fs = new FakeFileGateway();
    void seedReader(repo, fs, { bookId: 'demo', title: '长夜听剑录', chapters: long ? LONG_BOOK : volume ? VOLUME_BOOK : BOOK, progressChapterIndex: chapter }).then(() =>
      setDeps({ repo, fs }),
    );
  }, [chapter, volume, long]);
  const aiGateway = useMemo(() => new InMemorySettingsGateway(), []);
  if (!deps) return null;
  return (
    <AiConfigProvider gateway={aiGateway}>
      <ReaderScreen repo={deps.repo} fs={deps.fs} bookId="demo" onBack={() => {}} />
    </AiConfigProvider>
  );
}

/** 排版面板背后垫的一页正文（直接用精排块渲染，看开关的效果）。 */
function PageBehind() {
  const { settings } = useSettings();
  const rs = useMemo(() => computeReaderStyles(settings), [settings]);
  const options = { layout: settings.typesetLayout, dialogue: settings.typesetDialogue, cleanup: settings.typesetCleanup };
  const blocks = [BOOK[0].title, ...CH12.split('\n')];
  return (
    <ScrollView style={{ flex: 1, backgroundColor: rs.theme.background }} contentContainerStyle={{ paddingHorizontal: 24, paddingTop: 30 }}>
      {blocks.map((t, i) => (
        <TypesetBlock key={i} text={t} isTitle={i === 0} rs={rs} options={options} highlightTerm={null} />
      ))}
    </ScrollView>
  );
}

// ── 全书地图用的假书：11 卷、2,463 章，章节长短用固定种子生成 ─────────────
function rng(seed: number) {
  let s = seed;
  return () => {
    s = (s * 1664525 + 1013904223) % 4294967296;
    return s / 4294967296;
  };
}

const VOLUMES: Array<[string, number]> = [
  ['第一卷 山门旧事', 118],
  ['第二卷 初入江湖', 204],
  ['第三卷 北境风雪', 263],
  ['第四卷 藏锋', 187],
  ['第五卷 群峰会', 240],
  ['第六卷 南渡', 310],
  ['第七卷 故人', 152],
  ['第八卷 长夜', 278],
  ['第九卷 问剑', 221],
  ['第十卷 归墟', 196],
  ['第十一卷 听雨', 294],
];
const NAMES = ['夜雨听剑', '北来之客', '匣中', '故人书', '山门雪', '渡口', '旧约', '孤灯', '问路', '归人', '一剑', '风起'];

function volumeBook(): AtlasChapter[] {
  const rand = rng(7);
  const out: AtlasChapter[] = [];
  let cursor = 0;
  const push = (title: string, level: 0 | 1, bytes: number) => {
    out.push({ index: out.length, title, level, byteStart: cursor, byteEnd: cursor + bytes });
    cursor += bytes;
  };
  let n = 0;
  for (const [vol, count] of VOLUMES) {
    push(vol, 0, 60);
    for (let i = 1; i < count; i++) {
      n += 1;
      const r = rand();
      const bytes = r < 0.12 ? 3600 + rand() * 1500 : r > 0.9 ? 17000 + rand() * 9000 : 8200 + rand() * 3800;
      push(`第${n}章 ${NAMES[n % NAMES.length]}`, 1, Math.round(bytes));
    }
  }
  return out;
}

function flatBook(): AtlasChapter[] {
  const rand = rng(11);
  const out: AtlasChapter[] = [];
  let cursor = 0;
  for (let i = 0; i < 1591; i++) {
    const bytes = Math.round(rand() > 0.9 ? 15000 + rand() * 6000 : 7000 + rand() * 3500);
    out.push({ index: i, title: `第${i + 1}章 ${NAMES[i % NAMES.length]}`, level: 1, byteStart: cursor, byteEnd: cursor + bytes });
    cursor += bytes;
  }
  return out;
}

const NOW = new Date(2026, 11, 24, 22, 30, 0).getTime();

function AtlasScene({ flat, select, noPace, top }: { flat?: boolean; select?: number; noPace?: boolean; top?: boolean }) {
  const chapters = useMemo(() => (flat ? flatBook() : volumeBook()), [flat]);
  const current = flat ? 842 : top ? 61 : 118 + 204 + 263 + 73;
  const [gateway, setGateway] = useState<InMemorySettingsGateway | null>(null);
  useEffect(() => {
    const g = new InMemorySettingsGateway();
    let pace = EMPTY_PACE;
    if (!noPace) {
      // 近 7 天每天读二十来章，每章三千多字用四分钟左右。
      for (let d = 0; d < 7; d++) {
        for (let i = 0; i < 18 + (d % 3) * 4; i++) {
          pace = recordAdvance(pace, { chars: 3300, elapsedMs: 4.1 * 60_000, now: NOW - d * 86_400_000 - i * 60_000 });
        }
      }
    }
    void savePace(g, pace).then(() => setGateway(g));
  }, [noPace]);
  const bookmarks: Bookmark[] = [current - 61, current - 40, current - 12, current + 30].map((c, i) => ({
    id: `b${i}`, bookId: 'demo', chapterIndex: c, blockIndex: 3, snippet: '', createdAt: NOW,
  }));
  const repo = useMemo(() => ({ listBookmarks: async () => bookmarks }), []);

  // 需要「预览别的章」的截图时，等地图渲染出来后在天际线上点一下。
  useEffect(() => {
    if (select == null || !gateway) return;
    const timer = setTimeout(() => {
      const el = document.querySelector('[data-testid^="atlas-skyline-"]') as HTMLElement | null;
      if (!el) return;
      const r = el.getBoundingClientRect();
      const x = r.left + (select % 34) * 10 + 3;
      const y = r.top + Math.floor(select / 34) * 29 + 6;
      const opts = { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0 };
      el.dispatchEvent(new MouseEvent('mousedown', opts));
      el.dispatchEvent(new MouseEvent('mouseup', opts));
    }, 600);
    return () => clearTimeout(timer);
  }, [select, gateway]);

  if (!gateway) return null;
  return (
    <BookAtlas
      visible
      onClose={() => {}}
      onJump={() => {}}
      repo={repo}
      bookId="demo"
      bookTitle={flat ? '北荒纪事' : '长夜听剑录'}
      chapters={chapters}
      currentChapterIndex={current}
      getChapterFraction={() => 0.35}
      paceGateway={gateway}
      now={() => NOW}
    />
  );
}

function JumpScene() {
  const toc = BOOK.map((c, i) => ({ index: i, title: c.title }));
  return (
    <View style={{ flex: 1 }}>
      <PageBehind />
      <ProgressJumpSheet visible chapters={toc} currentIndex={1} onJump={() => {}} onClose={() => {}} onOpenAtlas={() => {}} />
    </View>
  );
}

function SettingsScene() {
  return (
    <View style={{ flex: 1 }}>
      <PageBehind />
      <ReaderSettingsSheet visible onClose={() => {}} />
    </View>
  );
}

const OFF = { typesetLayout: false, typesetDialogue: false, typesetCleanup: false };

// ── 书架：九本有定稿封面的书 + 一本没有封面的（看占位还在） ───────────────
const DEFAULT_SHELF: Array<{ title: string; read?: number }> = [
  { title: '春秋风华录', read: 1 },
  { title: '如影逐形' },
  { title: '昊天传' },
  { title: '凡人修仙传' },
  { title: '还没封面的新书' },
  { title: '魔天记' },
  { title: '晚明' },
  { title: '龙魂侠影' },
  { title: '无职转生：剑，魔法帽与恋爱系统' },
  { title: '风月大陆' },
];

/**
 * 「电脑自动画的封面」那一档：三本没有内置插画的书（一本在读、一本书名很长），本地各有一张图。
 * 真的图上没有字；预览里没有那样的图，拿一张定稿插画顶替——只看书名叠字的位置、大小、压底。
 */
const LOCAL_SHELF: Array<{ title: string; read?: number }> = [
  { title: '长夜行', read: 2 },
  { title: '重生之我在大明当首辅（精校全本）' },
  { title: '雪中' },
  { title: '春秋风华录', read: 1 },
  { title: '还没封面的新书' },
];

function installPreviewCovers(count: number): void {
  const names = Array.from({ length: count }, (_, i) => `shelf-${i}-v1.jpg`);
  const store = createLocalCoverStore({
    list: async () => names,
    uri: () => previewLocalCover as unknown as string,
    download: async () => 0,
    canDecode: async () => false,
    rename: async () => {},
    remove: async () => {},
  });
  installLocalCovers(store);
}

function LibraryScene({ local = false }: { local?: boolean }) {
  const [deps, setDeps] = useState<{ repo: InMemoryBookRepository; fs: FakeFileGateway } | null>(null);
  useEffect(() => {
    const repo = new InMemoryBookRepository();
    const fs = new FakeFileGateway();
    const SHELF = local ? LOCAL_SHELF : DEFAULT_SHELF;
    if (local) installPreviewCovers(3);
    (async () => {
      for (let i = 0; i < SHELF.length; i++) {
        const b = SHELF[i];
        await seedReader(repo, fs, {
          bookId: `shelf-${i}`,
          title: b.title,
          chapters: [
            { title: '第一章 开篇', body: '示例正文。' },
            { title: '第二章 起程', body: '示例正文。' },
            { title: '第三章 远方', body: '示例正文。' },
            { title: '第四章 归途', body: '示例正文。' },
          ],
          progressChapterIndex: b.read,
          lastReadAt: b.read != null ? NOW - i * 1000 : undefined,
          importedAt: NOW - i * 60_000,
        });
      }
      setDeps({ repo, fs });
    })();
  }, [local]);
  if (!deps) return null;
  return <LibraryScreen repo={deps.repo} fs={deps.fs} onOpenBook={() => {}} onOpenStats={() => {}} />;
}

/** 挂载后按 testID 点一下（react-native-web 把 testID 渲染成 data-testid）。 */
function useClickAfterMount(testId: string | null) {
  useEffect(() => {
    if (!testId) return;
    const t = setTimeout(() => (document.querySelector(`[data-testid="${testId}"]`) as HTMLElement | null)?.click(), 300);
    return () => clearTimeout(t);
  }, [testId]);
}

/** 问书面板：一次出错（返回的是网页），「详情」已展开。 */
function AiErrorScene({ kind }: { kind?: string }) {
  const now = NOW;
  const page = kind !== 'bad';
  const turns: ChatTurn[] = [
    { id: 'u1', role: 'user', kind: 'ask', text: '沈砚是谁？到目前为止做过哪些事，和哪些人有关系？', chapterIdx: 1, createdAt: now, status: 'done' },
    {
      id: 'a1', role: 'assistant', kind: 'ask', text: '', chapterIdx: 1, createdAt: now, status: 'error', needsSettings: true,
      errorText: page
        ? '这个服务地址返回的是网页，不是 AI 接口。请到「设置」里检查服务地址（例如 https://api.deepseek.com）。'
        : 'AI 服务返回的内容无法识别。可以展开「详情」看它返回了什么，或到「设置」里点「测试连接」检查服务地址。',
      errorDetail: page
        ? '流式 · HTTP 200 · 类型 text/html; charset=utf-8 · 地址 https://www.example.com/chat/completions · 模型 deepseek-chat · 收到 5120 字节 · 返回开头：<!DOCTYPE html><html lang="zh"><head><meta charset="utf-8"><title>欢迎来到示例网站</title>'
        : '流式读不出数据 · HTTP 200 · 类型 text/event-stream · 地址 https://api.example.com/v1/chat/completions · 模型 some-model · 收到 0 字节 · 返回开头：（空）；改用普通请求：HTTP 200 · 类型 application/json · 返回开头：{"weird":true}',
    },
  ];
  const chat: AiChat = {
    turns, loaded: true, busy: false, stage: null,
    send: () => false, backfill: () => false, stop: () => {}, retry: () => false, clear: () => {},
  };
  useClickAfterMount('ai-error-detail-toggle');
  // 消息的浮入动画是 JS 驱动的，无头浏览器的虚拟时间里常常停在透明度 0，截出来一片空白：定格到终点。
  useEffect(() => {
    const style = document.createElement('style');
    style.textContent = '[data-testid^="ai-turn-"]{opacity:1!important;transform:none!important}';
    document.head.appendChild(style);
    return () => style.remove();
  }, []);
  return (
    <AiPanel
      visible onClose={() => {}} configured consented onOpenSettings={() => {}} onConsent={() => {}}
      chat={chat} scopeLabel="第二章 夜雨" currentChapterIdx={1} chapterTitleOf={(i) => `第${i + 1}章`}
      suggestions={[{ label: '这一章讲到哪了？', text: '这一章到目前为止讲了什么？', kind: 'ask' }]}
    />
  );
}

/** AI 设置：已点过「测试连接」。 */
function AiSettingsScene({ variant }: { variant?: string }) {
  const results = {
    ok: { ok: true, title: '连接正常，回答可以逐字显示。', reply: '好', detail: '模型 deepseek-flash · 612 毫秒' },
    fallback: { ok: true, title: '连接正常，但逐字显示没成功，已自动改用整段返回（回答会整段出现）。', reply: '好', detail: '模型 deepseek-chat · 1380 毫秒 · 已改用普通请求' },
    page: { ok: false, title: '这个服务地址返回的是网页，不是 AI 接口。请检查服务地址（例如 https://api.deepseek.com）。', detail: 'HTTP 403 · 类型 text/html · 地址 https://www.example.com/chat/completions · 模型 deepseek-chat · 返回开头：<!DOCTYPE HTML PUBLIC "-//W3C//DTD HTML 4.01 Transitional//EN"> <HTML><HEAD><TITLE>ERROR' },
  } as const;
  const r = results[(variant as keyof typeof results) ?? 'ok'] ?? results.ok;
  useClickAfterMount('ai-test-connection');
  const aiGw = useMemo(() => new InMemorySettingsGateway(), []);
  return (
    <AiConfigProvider gateway={aiGw}>
      <AiSettingsModal visible onClose={() => {}} testConnection={async () => ({ ...r })} />
    </AiConfigProvider>
  );
}

/** AI 设置最下面的「数据同步」一节（滚到底）：ok 刚同步成功 / fail 没同步上 / busy 正在同步 / never 还没同步过。 */
function AiSyncScene({ variant }: { variant?: string }) {
  const now = Date.now();
  const states: Record<string, Partial<SyncStatus>> = {
    ok: { lastSuccessAt: now - 4 * 60_000, lastAttemptAt: now - 4 * 60_000, lastBytes: 2_640_000, lastVia: 'lan' },
    fail: { lastError: '电脑没回应', lastAttemptAt: now - 3 * 60_000, lastSuccessAt: now - 2 * 3_600_000, lastBytes: 2_640_000, lastVia: 'tunnel' },
    busy: { syncing: true, lastSuccessAt: now - 4 * 60_000 },
    never: {},
  };
  const status: SyncStatus = { ...INITIAL_SYNC_STATUS, ...(states[variant ?? 'ok'] ?? states.ok) };
  const sync = useMemo<ReaderSync>(() => ({
    notifyChanged: () => {}, onForeground: () => {}, syncNow: async () => ({ ok: true }), getStatus: () => status,
    subscribe: () => () => {}, hydrate: () => {}, dispose: () => {},
  }), []); // eslint-disable-line react-hooks/exhaustive-deps
  const aiGw = useMemo(() => new InMemorySettingsGateway(), []);
  useEffect(() => {
    const id = setTimeout(() => document.querySelector('[data-testid="sync-section"]')?.scrollIntoView({ block: 'end' }), 300);
    return () => clearTimeout(id);
  }, []);
  return (
    <ReaderSyncProvider sync={sync}>
      <AiConfigProvider gateway={aiGw}>
        <AiSettingsModal visible onClose={() => {}} />
      </AiConfigProvider>
    </ReaderSyncProvider>
  );
}

/** 图鉴顶部状态条的挡章兜底那一行：默认 = 有章没整理出来；pro = 只有换 Pro 做成的；cap = 换 Pro 到了上限；both = 再加上抽取没整理全的。 */
function CodexBarScene({ variant }: { variant?: string }) {
  const person = (name: string, identity: string, idx: number) => ({
    name, aliases: [], identity: [{ text: identity, idx }], origin: [], groups: [], firstChapterIdx: idx,
    events: [{ text: `${name}在渡口露面`, idx }], bio: [{ text: `${name}，${identity}。在渡口第一次露面，之后一路同行。`, idx }],
  });
  const codex: Codex = {
    characters: [person('沈砚', '青石渡的摆渡人', 0), person('陆听雪', '北山药铺的学徒', 2), person('顾三', '镇上的更夫', 5)],
    terms: [], relations: [],
  };
  const skipped = ['第一百三十八章 夜雨', '第九十七章 旧账'];
  const note =
    variant === 'pro' ? { skipped: [], proCount: 14, proUsd: 0.028 }
      : variant === 'cap' ? { skipped: [...skipped, '第一百四十章', '第一百四十一章'], proCount: 60, proUsd: 0.12, capHit: true }
        : { skipped, proCount: 14, proUsd: 0.03 };
  const noop = () => {};
  return (
    <CodexModal
      visible onClose={noop} configured consented onOpenSettings={noop} onConsent={noop}
      codex={codex} complete versionMismatch={false} currentChapterLabel="第一百四十二章" busy={false} progress={null} error={null}
      onComplete={noop} onRebuild={noop} onCancel={noop}
      fallbackNote={note} missedChapters={variant === 'both' ? ['第七十三章 渡口'] : []}
    />
  );
}

function App() {
  const [scene, themeRaw, arg] = location.hash.replace('#', '').split('-');
  const theme = (themeRaw || 'dark') as ThemeId;
  const font = arg === 'kai' ? { fontId: 'cangEr' } : {};
  switch (scene) {
    case 'reader':
      return <Provider theme={theme} extra={font}><ReaderScene volume={arg === 'vol'} bar={arg === 'bar' || arg === 'barlast' || arg === 'barlong'} long={arg === 'barlong'} chapter={arg === 'barlast' ? BOOK.length - 1 : arg === 'barlong' ? 1887 : 0} /></Provider>;
    case 'readeroff':
      return <Provider theme={theme} extra={{ ...OFF, ...font }}><ReaderScene /></Provider>;
    case 'page':
      return <Provider theme={theme} extra={font}><PageBehind /></Provider>;
    case 'atlas':
      return <Provider theme={theme}><AtlasScene select={arg === 'pick' ? 40 : undefined} noPace={arg === 'nopace'} top={arg === 'top' || arg === 'nopace'} /></Provider>;
    case 'atlasflat':
      return <Provider theme={theme}><AtlasScene flat /></Provider>;
    case 'jump':
      return <Provider theme={theme}><JumpScene /></Provider>;
    case 'settings':
      return <Provider theme={theme}><SettingsScene /></Provider>;
    case 'aierror':
      return <Provider theme={theme}><AiErrorScene kind={arg} /></Provider>;
    case 'aisettings':
      return <Provider theme={theme}><AiSettingsScene variant={arg} /></Provider>;
    case 'aisync':
      return <Provider theme={theme}><AiSyncScene variant={arg} /></Provider>;
    case 'codexbar':
      return <Provider theme={theme}><CodexBarScene variant={arg} /></Provider>;
    case 'library':
      return <Provider theme={theme} extra={arg === 'cards' || arg === 'localcards' ? { libraryLayout: 'cards' } : undefined}><LibraryScene local={arg === 'local' || arg === 'localcards'} /></Provider>;
    default:
      // 「入戏」的场景（rp* / readerbar）在 roleplayScenes.tsx
      return <Provider theme={theme}><RoleplayScene scene={scene} arg={arg} /></Provider>;
  }
}

createRoot(document.getElementById('root')!).render(<App />);
