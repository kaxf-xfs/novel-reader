import { InMemorySettingsGateway } from '../../settings/store';
import { WriterApi } from '../api';
import { WriterClient } from '../client';
import { sanitizeWriterConfig } from '../config';
import { WriterMemory } from '../memory';
import { intentFromOpening, intentFromOption } from '../options';
import type { StoryPhase, StoryState } from '../story';
import { StoryController } from '../storyController';
import { createFakeTransport } from '../testing/fakeTransport';
import { DEFAULT_CHAPTER, MockBackend } from '../testing/mockBackend';

const ctx = { novelId: 'n1', sessionId: 's1' };

function setup(opts: { chapters?: number; gateway?: InMemorySettingsGateway; backend?: MockBackend } = {}) {
  const backend = opts.backend ?? new MockBackend({ stepMs: 0, chunkChars: 20 });
  if (!opts.backend) backend.seedSession('n1', 's1', '存档 #1', opts.chapters ?? 0);
  const config = sanitizeWriterConfig({ servers: [{ id: 'a', label: '', url: 'http://10.0.0.1:3000' }] });
  const client = new WriterClient({ transport: createFakeTransport(backend.handler), getConfig: () => config });
  const api = new WriterApi(client);
  const gateway = opts.gateway ?? new InMemorySettingsGateway();
  const memory = new WriterMemory(gateway);
  const controller = new StoryController({ api, memory, ctx, pollMs: 15, names: { novelName: '江山美人赋', sessionName: '存档 #1' } });
  const kinds: string[] = [];
  controller.subscribe((s) => {
    const k = s.phase.kind + (s.phase.kind === 'writing' || s.phase.kind === 'advancing' ? `:${s.phase.link}` : '');
    if (kinds[kinds.length - 1] !== k) kinds.push(k);
  });
  return { backend, controller, memory, gateway, kinds, api };
}

async function until(controller: StoryController, pred: (s: StoryState) => boolean, ms = 4000): Promise<StoryState> {
  const start = Date.now();
  for (;;) {
    const s = controller.getState();
    if (pred(s)) return s;
    if (Date.now() - start > ms) throw new Error(`等不到预期状态，当前：${JSON.stringify(s.phase).slice(0, 200)}`);
    await new Promise((r) => setTimeout(r, 5));
  }
}

const phaseIs = (kind: StoryPhase['kind']) => (s: StoryState) => s.phase.kind === kind;
const post = (backend: MockBackend, path: string) => backend.log.filter((r) => r.method === 'POST' && r.path === path).length;

describe('StoryController：顺利的一整轮', () => {
  it('空存档 → 开篇 → 实时看到正文 → 点头 → 出卡 → 章节进列表', async () => {
    const { controller, backend, kinds, memory } = setup();
    await controller.open();
    expect(controller.getState().phase.kind).toBe('opening');

    controller.start(intentFromOpening('雨夜，她敲开了门。', 'plot', 'continue'));
    const review = await until(controller, phaseIs('review'));
    expect(review.draft?.text).toContain('雨是后半夜落下来的');
    expect(review.draft?.number).toBe(1);
    expect(review.intent?.label).toBe('开篇');
    expect(kinds).toContain('writing:live');

    controller.approve();
    const choose = await until(controller, phaseIs('choose'));
    expect(choose.phase.kind === 'choose' && choose.phase.options.map((o) => o.title)).toEqual(['夜探书房', '雨歇', '隔墙有耳']);
    expect(choose.chapters).toHaveLength(1);
    expect(choose.draft).toBeNull(); // 草稿已经进了章节列表
    expect(choose.intent).toBeNull();
    expect(post(backend, '/api/workflow')).toBe(1);
    expect(post(backend, '/api/workflow/continue')).toBe(1);
    expect(memory.getSave(ctx)).toMatchObject({ chapterCount: 1, status: 'choose', memo: null, intent: null, novelName: '江山美人赋' });
    controller.dispose();
  });

  it('已有章节的存档：打开就能看到上一批行动卡，点卡写下一章', async () => {
    const { controller, backend } = setup({ chapters: 2 });
    await controller.open();
    const s = controller.getState();
    expect(s.chapters).toHaveLength(2);
    expect(s.phase.kind === 'choose' && s.phase.options).toHaveLength(3);

    if (s.phase.kind !== 'choose') throw new Error('unreachable');
    controller.start(intentFromOption(s.phase.options[0], 'complete'));
    await until(controller, phaseIs('review'));
    const sent = backend.log.find((r) => r.method === 'POST' && r.path === '/api/workflow')!.body as Record<string, unknown>;
    expect(sent).toMatchObject({ novelId: 'n1', sessionId: 's1', scene_continuity: 'complete', pov_character: '林晚' });
    expect(String(sent.user_action_choice)).toMatch(/^1 夜探书房\n/);
    controller.dispose();
  });

  it('正文是攒一小会儿才更新一次界面的，但最后一个字都不少', async () => {
    const backend = new MockBackend({ stepMs: 1, chunkChars: 3 });
    backend.seedSession('n1', 's1', '存档 #1', 0);
    const { controller } = setup({ backend });
    let draftUpdates = 0;
    let lastLen = -1;
    controller.subscribe((s) => {
      const len = s.draft?.text.length ?? 0;
      if (len !== lastLen) {
        draftUpdates += 1;
        lastLen = len;
      }
    });
    await controller.open();
    controller.start(intentFromOpening('', undefined, 'continue'));
    const s = await until(controller, phaseIs('review'));
    const full = s.draft!.text;
    expect(full.endsWith('门外没有人应。')).toBe(true);
    expect(draftUpdates).toBeLessThan(full.length / 3); // 远少于分片数
    controller.dispose();
  });
});

describe('StoryController：记下最近活动（追加 4，首页给书排序用）', () => {
  it('发起写章、写完出卡都记一笔 activeAt', async () => {
    const { controller, memory } = setup({ chapters: 1 });
    await controller.open();
    expect(memory.getSave(ctx)?.activeAt ?? 0).toBe(0);
    const t0 = Date.now();
    controller.start(intentFromOpening('接着写', undefined, 'continue'));
    expect(memory.getSave(ctx)!.activeAt).toBeGreaterThanOrEqual(t0);
    await until(controller, phaseIs('review'));
    const started = memory.getSave(ctx)!.activeAt;
    controller.approve();
    await until(controller, phaseIs('choose'));
    expect(memory.getSave(ctx)!.activeAt).toBeGreaterThanOrEqual(started);
    controller.dispose();
  });
});

describe('StoryController：断线', () => {
  it('写正文时连接断了：不重发，改成隔一会儿问一次，写完照样拿到整章', async () => {
    const { controller, backend, kinds } = setup({ chapters: 1 });
    await controller.open();
    backend.dropNextStreamAfter = 4;
    const release = backend.holdBefore('critic');
    controller.start(intentFromOpening('接着写', undefined, 'continue'));
    await until(controller, (s) => s.phase.kind === 'writing' && s.phase.link === 'polling');
    expect(controller.getState().intent?.detail).toBe('接着写');
    release();
    const s = await until(controller, phaseIs('review'));
    expect(s.draft?.text).toContain('门外没有人应。');
    expect(post(backend, '/api/workflow')).toBe(1);
    expect(kinds.filter((k) => k.startsWith('failed'))).toEqual([]);
    controller.dispose();
  });

  it('改成隔几秒问进度时只问进度，不每次取整份章节；写完取一次章节，照样直接出正文（追加 6）', async () => {
    const { controller, backend } = setup({ chapters: 1 });
    await controller.open();
    backend.dropNextStreamAfter = 4;
    const release = backend.holdBefore('critic');
    controller.start(intentFromOpening('接着写', undefined, 'continue'));
    await until(controller, (s) => s.phase.kind === 'writing' && s.phase.link === 'polling');
    const chaptersBefore = backend.log.filter((r) => r.path === '/api/chapters').length;
    const liveBefore = backend.log.filter((r) => r.path === '/api/workflow-logs/live').length;
    await new Promise((r) => setTimeout(r, 150)); // pollMs = 15：问了好几次
    expect(backend.log.filter((r) => r.path === '/api/workflow-logs/live').length - liveBefore).toBeGreaterThan(3);
    expect(backend.log.filter((r) => r.path === '/api/chapters').length).toBe(chaptersBefore);
    expect(controller.getState().phase.kind).toBe('writing');
    release();
    const s = await until(controller, phaseIs('review'));
    expect(s.draft?.text).toContain('门外没有人应。');
    // 状态变了才取一次章节
    expect(backend.log.filter((r) => r.path === '/api/chapters').length).toBe(chaptersBefore + 1);
    controller.dispose();
  });

  it('问进度连着问不到：照旧数失败、过几次说连不上；连上后接着问', async () => {
    const { controller, backend } = setup({ chapters: 1 });
    await controller.open();
    backend.dropNextStreamAfter = 4;
    const release = backend.holdBefore('critic');
    controller.start(intentFromOpening('接着写', undefined, 'continue'));
    await until(controller, (s) => s.phase.kind === 'writing' && s.phase.link === 'polling');
    backend.offline = true;
    await until(controller, (s) => s.unreachable, 6000);
    backend.offline = false;
    await until(controller, (s) => !s.unreachable, 6000);
    release();
    await until(controller, phaseIs('review'), 6000);
    controller.dispose();
  }, 15000);

  it('请求根本没送到：等过宽限期后说明没送达，可以原样重试', async () => {
    const { controller, backend } = setup({ chapters: 1 });
    let now = Date.now();
    // 用可拨动的时钟让宽限期立刻过去
    const fast = new StoryController({
      api: (controller as unknown as { api: WriterApi }).api,
      memory: (controller as unknown as { memory: WriterMemory }).memory,
      ctx,
      pollMs: 10,
      now: () => now,
    });
    controller.dispose();
    await fast.open();
    backend.loseNextStreamRequest = true;
    fast.start(intentFromOpening('接着写', undefined, 'continue'));
    await until(fast, (s) => s.phase.kind === 'writing' && s.phase.link === 'polling');
    now += 60_000;
    const failed = await until(fast, phaseIs('failed'));
    expect(failed.phase).toEqual({ kind: 'failed', reason: '请求好像没有送到电脑上。', canRetry: true });
    fast.retry();
    await until(fast, phaseIs('review'));
    expect(post(backend, '/api/workflow')).toBe(2);
    fast.dispose();
  });

  it('出卡时连接断了：自动重新接上（后端回 409 说明还在跑），最后拿到卡，只点头一次生效', async () => {
    const { controller, backend } = setup({ chapters: 1 });
    await controller.open();
    controller.start(intentFromOpening('接着写', undefined, 'continue'));
    await until(controller, phaseIs('review'));
    backend.dropNextStreamAfter = 1;
    const release = backend.holdBefore('director_actions');
    controller.approve();
    await until(controller, (s) => s.phase.kind === 'advancing' && s.phase.link === 'polling');
    await new Promise((r) => setTimeout(r, 80)); // 让它轮询几次
    expect(post(backend, '/api/workflow/continue')).toBeGreaterThan(1); // 试着重新接过
    release();
    const s = await until(controller, phaseIs('choose'));
    expect(s.phase.kind === 'choose' && s.phase.options).toHaveLength(3);
    expect(s.chapters).toHaveLength(2); // 记事只落了一次盘
    controller.dispose();
  });

  it('生成中离开页面再回来（换一个控制器实例）：靠本地记的那一轮接上', async () => {
    const gateway = new InMemorySettingsGateway();
    const backend = new MockBackend({ stepMs: 0, chunkChars: 20 });
    backend.seedSession('n1', 's1', '存档 #1', 1);
    const a = setup({ backend, gateway });
    await a.controller.open();
    const release = backend.holdBefore('critic');
    a.controller.start(intentFromOpening('接着写', undefined, 'continue'));
    await until(a.controller, (s) => s.phase.kind === 'writing' && s.phase.link === 'live' && (s.draft?.text.length ?? 0) > 0);
    a.controller.dispose(); // 返回上一页
    await a.memory.flush();

    const b = setup({ backend, gateway });
    await b.controller.open();
    expect(b.controller.getState().phase).toMatchObject({ kind: 'writing', link: 'polling' });
    expect(b.controller.getState().intent?.detail).toBe('接着写');
    release();
    const s = await until(b.controller, phaseIs('review'));
    expect(s.draft?.text).toContain('门外没有人应。');
    expect(post(backend, '/api/workflow')).toBe(1);
    b.controller.dispose();
  });

  it('切后台很久再回来：放弃旧连接，改为对账', async () => {
    const { controller, backend } = setup({ chapters: 1 });
    await controller.open();
    const release = backend.holdBefore('critic');
    controller.start(intentFromOpening('接着写', undefined, 'continue'));
    await until(controller, (s) => s.phase.kind === 'writing' && s.phase.link === 'live');
    controller.onForeground(5_000); // 只离开几秒：连接留着
    expect(controller.getState().phase).toMatchObject({ kind: 'writing', link: 'live' });
    controller.onForeground(90_000);
    expect(controller.getState().phase).toMatchObject({ kind: 'writing', link: 'polling' });
    release();
    await until(controller, phaseIs('review'));
    controller.dispose();
  });

  it('第一次打开就连不上：给出错误，重试连上后恢复', async () => {
    const { controller, backend } = setup({ chapters: 1 });
    backend.offline = true;
    await controller.open();
    const s = controller.getState();
    expect(s.phase.kind).toBe('loading');
    expect(s.loadError).toMatchObject({ kind: 'unreachable' });
    backend.offline = false;
    await controller.sync();
    expect(controller.getState().phase.kind).toBe('choose');
    expect(controller.getState().loadError).toBeNull();
    controller.dispose();
  });

  it('已经有内容时刷新失败：内容留着，只给一条提示', async () => {
    const { controller, backend } = setup({ chapters: 2 });
    await controller.open();
    backend.offline = true;
    await controller.sync();
    const s = controller.getState();
    expect(s.chapters).toHaveLength(2);
    expect(s.phase.kind).toBe('choose');
    expect(s.banner).toMatchObject({ tone: 'error', title: '连不上写作电脑' });
    controller.dispose();
  });
});

describe('StoryController：失败和反悔', () => {
  it('写正文失败：显示后端给的原因，重试成功', async () => {
    const { controller, backend } = setup({ chapters: 1 });
    await controller.open();
    backend.failWriterWith = 'Gemini 会员今天的额度用完了';
    controller.start(intentFromOpening('接着写', undefined, 'continue'));
    const failed = await until(controller, phaseIs('failed'));
    expect(failed.phase).toEqual({ kind: 'failed', reason: 'Gemini 会员今天的额度用完了', canRetry: true });
    controller.retry();
    await until(controller, phaseIs('review'));
    controller.dispose();
  });

  it('出卡失败：回到这一章，提示「只差行动卡」，再点一次不会重复记事', async () => {
    const { controller, backend } = setup({ chapters: 1 });
    await controller.open();
    controller.start(intentFromOpening('接着写', undefined, 'continue'));
    await until(controller, phaseIs('review'));
    backend.failCardsWith = 'Opus 出卡超时';
    controller.approve();
    const back = await until(controller, (s) => s.phase.kind === 'review' && !!s.banner);
    expect(back.banner).toEqual({ tone: 'error', title: '行动卡没出成', hint: 'Opus 出卡超时' });
    expect(back.phase.kind === 'review' && back.phase.approval.phase2Applied).toBe(true);
    controller.approve();
    const s = await until(controller, phaseIs('choose'));
    expect(s.chapters).toHaveLength(2);
    expect(s.banner).toBeNull();
    controller.dispose();
  });

  it('不满意：带意见重写，拿到新稿后回到待点头', async () => {
    const { controller, backend } = setup({ chapters: 1 });
    await controller.open();
    controller.start(intentFromOpening('接着写', undefined, 'continue'));
    const first = await until(controller, phaseIs('review'));
    const oldRunId = first.phase.kind === 'review' ? first.phase.approval.runId : '';
    controller.revise('节奏再慢一点');
    expect(controller.getState().phase).toMatchObject({ kind: 'writing', revising: true });
    const second = await until(controller, (s) => s.phase.kind === 'review' && s.phase.approval.runId !== oldRunId);
    expect(second.draft?.text).toContain('按意见改过：节奏再慢一点');
    expect(backend.log.some((r) => r.path === '/api/workflow/continue' && (r.body as { action?: string }).action === 'reject')).toBe(true);
    controller.dispose();
  });

  it('丢弃这一章：回到上一批行动卡', async () => {
    const { controller } = setup({ chapters: 1 });
    await controller.open();
    controller.start(intentFromOpening('接着写', undefined, 'continue'));
    await until(controller, phaseIs('review'));
    await controller.discard();
    const s = controller.getState();
    expect(s.phase.kind).toBe('choose');
    expect(s.draft).toBeNull();
    expect(s.chapters).toHaveLength(1);
    controller.dispose();
  });

  it('生成中放弃：停止跟进，回到上一批行动卡', async () => {
    const { controller, backend } = setup({ chapters: 1 });
    await controller.open();
    backend.holdBefore('critic');
    controller.start(intentFromOpening('接着写', undefined, 'continue'));
    await until(controller, (s) => s.phase.kind === 'writing' && s.phase.link === 'live');
    await controller.abandon();
    const s = controller.getState();
    expect(s.phase.kind === 'choose' && s.phase.options).toHaveLength(3);
    expect(s.intent).toBeNull();
    expect(post(backend, '/api/workflow/reset-session')).toBe(1);
    controller.dispose();
  });

  it('换一批行动卡；失败时保留原来那批并提示', async () => {
    const { controller, backend } = setup({ chapters: 1 });
    await controller.open();
    await controller.regenerate('想看她先服软');
    let s = controller.getState();
    expect(s.phase.kind === 'choose' && s.phase.options[0].title).toBe('夜探书房·新');
    const body = backend.log.find((r) => r.path === '/api/actions/regenerate')!.body as Record<string, unknown>;
    expect(body).toMatchObject({ user_hint: '想看她先服软', pov_override: '林晚' });
    backend.failCardsWith = '模型忙';
    await controller.regenerate('');
    s = controller.getState();
    expect(s.phase.kind === 'choose' && s.phase.options[0].title).toBe('夜探书房·新');
    expect(s.banner).toEqual({ tone: 'error', title: '这一批没出成', hint: '模型忙' });
    expect(s.regenerating).toBe(false);
    controller.dispose();
  });

  it('最新一轮失败时，从更早的运行记录里把行动卡找回来', async () => {
    const backend = new MockBackend({ stepMs: 0 });
    const data = backend.seedSession('n1', 's1', '存档 #1', 2);
    data.runs.unshift({ id: 'boom', status: 'failed', error: 'x' });
    const { controller } = setup({ backend });
    await controller.open();
    const s = await until(controller, (st) => st.phase.kind === 'choose' && st.phase.options.length > 0);
    expect(s.phase.kind === 'choose' && s.phase.options[0].title).toBe('夜探书房');
    controller.dispose();
  });

  it('不在合适的状态时，动作不生效（防止连点、乱序）', async () => {
    const { controller, backend } = setup({ chapters: 1 });
    await controller.open();
    controller.approve(); // 没有待点头的章
    controller.retry(); // 没有失败
    backend.holdBefore('critic');
    controller.start(intentFromOpening('一', undefined, 'continue'));
    controller.start(intentFromOpening('二', undefined, 'continue')); // 已经在写了
    await until(controller, (s) => s.phase.kind === 'writing' && s.phase.link === 'live');
    expect(post(backend, '/api/workflow')).toBe(1);
    expect(post(backend, '/api/workflow/continue')).toBe(0);
    controller.dispose();
  });
});

describe('StoryController：评审后补的几条', () => {
  it('生成中电脑一直连不上：连着几次之后明说连不上（不再只说「还在写」），连上后自动恢复', async () => {
    const { controller, backend } = setup({ chapters: 1 });
    await controller.open();
    backend.dropNextStreamAfter = 2;
    const release = backend.holdBefore('critic');
    controller.start(intentFromOpening('接着写', undefined, 'continue'));
    await until(controller, (s) => s.phase.kind === 'writing' && s.phase.link === 'polling');
    backend.offline = true;
    const off = await until(controller, (s) => s.unreachable, 6000);
    expect(off.phase.kind).toBe('writing'); // 状态不乱跳，只是多了「连不上」
    backend.offline = false;
    release();
    const s = await until(controller, phaseIs('review'), 6000);
    expect(s.unreachable).toBe(false);
    controller.dispose();
  }, 15000);

  it('发起新的一轮时，之前还在路上的对账结果作废（不会用旧快照盖掉「正在写」）', async () => {
    const { controller, backend } = setup({ chapters: 1 });
    await controller.open();
    backend.holdBefore('critic');
    const slow = controller.sync(); // 这次对账看到的是「还没开始写」
    controller.start(intentFromOpening('接着写', undefined, 'continue'));
    await slow;
    expect(controller.getState().phase.kind).toBe('writing');
    expect(controller.getState().syncing).toBe(false);
    controller.dispose();
  });

  it('后台报的是英文原因：前面加一句人话，原文当补充', async () => {
    const { controller, backend } = setup({ chapters: 1 });
    await controller.open();
    backend.failWriterWith = 'fetch failed: 429 Too Many Requests';
    controller.start(intentFromOpening('接着写', undefined, 'continue'));
    const failed = await until(controller, phaseIs('failed'));
    expect(failed.phase.kind === 'failed' && failed.phase.reason).toBe('后台没说原因（后台原话：fetch failed: 429 Too Many Requests）');
    controller.dispose();
  });
});

describe('StoryController：断线后接着看正在写的正文（2026-12-26）', () => {
  /** 正文一次吐 5 个字，方便卡在中间。 */
  const make = (over: { supported?: boolean } = {}) => {
    const backend = new MockBackend({ stepMs: 0, chunkChars: 5 });
    backend.seedSession('n1', 's1', '存档 #1', 1);
    if (over.supported === false) backend.liveTextSupported = false;
    return setup({ backend });
  };
  const full = DEFAULT_CHAPTER(2);
  const liveQueries = (backend: MockBackend) => backend.log.filter((r) => r.path === '/api/workflow-logs/live').map((r) => r.query);

  it('写到一半流断了：轮询把已经写出来的接上、接着往下长；写完换成整章，一个字不重复', async () => {
    const { controller, backend } = make();
    const texts: string[] = [];
    controller.subscribe((s) => {
      const t = s.draft?.text ?? '';
      if (t && texts[texts.length - 1] !== t) texts.push(t);
    });
    await controller.open();
    // 前 8 个事件：世界观 ×2、角色、开始写、思考、正文 3 段（15 字）
    backend.dropNextStreamAfter = 8;
    const holdMid = backend.holdBefore('writer-chunk-10');
    controller.start(intentFromOpening('接着写', undefined, 'continue'));
    await until(controller, (s) => s.phase.kind === 'writing' && s.phase.link === 'polling');
    const mid = await until(controller, (s) => (s.draft?.text.length ?? 0) === 50);
    expect(mid.draft?.text).toBe(full.slice(0, 50));
    expect(mid.liveTextSupported).toBe(true);
    // 问进度时带着手上已有的字数，电脑端只回后面新写的
    const q = liveQueries(backend);
    expect(q.some((x) => Number(x.textFrom) === 15 && x.textTail === full.slice(7, 15))).toBe(true);

    // 假后端同一时间只卡一个关口：先放行，紧接着（同步地）卡在审读前
    holdMid();
    const holdCritic = backend.holdBefore('critic');
    const done = await until(controller, (s) => s.phase.kind === 'writing' && s.draft?.text === full);
    expect(done.phase.kind).toBe('writing');
    holdCritic();
    const review = await until(controller, phaseIs('review'));
    expect(review.draft?.text).toBe(full);
    // 每一次显示的都是整章的开头一段：没有重复、没有错位
    for (const t of texts) expect(full.startsWith(t)).toBe(true);
    expect(texts.length).toBeGreaterThan(2);
    controller.dispose();
  });

  it('写的时候离开页面再回来（换一个控制器）：一打开就看到已经写出来的，接着往下长', async () => {
    const gateway = new InMemorySettingsGateway();
    const backend = new MockBackend({ stepMs: 0, chunkChars: 5 });
    backend.seedSession('n1', 's1', '存档 #1', 1);
    const a = setup({ backend, gateway });
    await a.controller.open();
    const holdMid = backend.holdBefore('writer-chunk-6');
    a.controller.start(intentFromOpening('接着写', undefined, 'continue'));
    await until(a.controller, (s) => (s.draft?.text.length ?? 0) === 30);
    a.controller.dispose();
    await a.memory.flush();

    const b = setup({ backend, gateway });
    await b.controller.open();
    expect(b.controller.getState().phase).toMatchObject({ kind: 'writing', link: 'polling' });
    expect(b.controller.getState().draft?.text).toBe(full.slice(0, 30));
    // 假后端同一时间只卡一个关口：先放行，紧接着（同步地）卡在审读前
    holdMid();
    const holdCritic = backend.holdBefore('critic');
    const w = await until(b.controller, (s) => s.draft?.text === full);
    expect(w.phase.kind).toBe('writing'); // 写完、还在审读时就已经是整章
    holdCritic();
    const s = await until(b.controller, phaseIs('review'));
    expect(s.draft?.text).toBe(full);
    b.controller.dispose();
  });

  it('旧版电脑端（不带正文）：和原来一样等整章，不报错；状态里记着不支持（提示文案用）', async () => {
    const { controller, backend } = make({ supported: false });
    await controller.open();
    backend.dropNextStreamAfter = 8;
    const holdCritic = backend.holdBefore('critic');
    controller.start(intentFromOpening('接着写', undefined, 'continue'));
    await until(controller, (s) => s.phase.kind === 'writing' && s.phase.link === 'polling');
    const polling = await until(controller, (s) => s.liveTextSupported === false);
    expect(polling.draft?.text).toBe(full.slice(0, 15)); // 流里收到的留着，不往下长
    holdCritic();
    const review = await until(controller, phaseIs('review'));
    expect(review.draft?.text).toBe(full);
    controller.dispose();
  });

  it('按意见重写时流断了：接上的是新稿，不会把旧稿当成新稿；章号标题留着', async () => {
    const { controller, backend } = make();
    await controller.open();
    controller.start(intentFromOpening('接着写', undefined, 'continue'));
    await until(controller, phaseIs('review'));
    backend.dropNextStreamAfter = 1; // 只收到「开始重写」
    const holdCritic = backend.holdBefore('critic');
    controller.revise('节奏再慢一点');
    const s = await until(controller, (x) => x.phase.kind === 'writing' && (x.draft?.text ?? '').includes('按意见改过'));
    expect(s.phase).toMatchObject({ kind: 'writing', revising: true });
    expect(s.draft).toMatchObject({ number: 2, title: '第2回' });
    expect(s.draft?.text.startsWith(full)).toBe(true);
    holdCritic();
    const review = await until(controller, (x) => x.phase.kind === 'review' && (x.draft?.text ?? '').includes('按意见改过'));
    expect(review.draft?.text).toBe(s.draft?.text);
    controller.dispose();
  });
  it('按意见重写写到一半、流断了超过 45 秒：照样接着长新稿，不退回旧稿（评审第 1 条）', async () => {
    const { controller, backend } = make();
    let now = Date.now();
    const fast = new StoryController({
      api: (controller as unknown as { api: WriterApi }).api,
      memory: (controller as unknown as { memory: WriterMemory }).memory,
      ctx,
      pollMs: 15,
      now: () => now,
    });
    controller.dispose();
    await fast.open();
    fast.start(intentFromOpening('接着写', undefined, 'continue'));
    await until(fast, phaseIs('review'));
    backend.dropNextStreamAfter = 1; // 只收到「开始重写」
    const hold = backend.holdBefore('revise-chunk-3');
    fast.revise('节奏再慢一点');
    await until(fast, (x) => x.phase.kind === 'writing' && x.draft?.text.length === 15);
    expect(backend.session('n1', 's1').live).toBeNull(); // 和真后端一样：润色写完之前没有 live_run
    now += 60_000; // 过了 45 秒宽限期
    await new Promise((r) => setTimeout(r, 120)); // 让它多问几次
    const mid = fast.getState();
    expect(mid.phase).toMatchObject({ kind: 'writing', revising: true });
    expect(mid.draft).toMatchObject({ number: 2, title: '第2回' });
    expect(mid.draft?.text).toBe(full.slice(0, 15));
    hold();
    const review = await until(fast, (x) => x.phase.kind === 'review' && (x.draft?.text ?? '').includes('按意见改过'));
    expect(review.draft?.text.startsWith(full)).toBe(true);
    fast.dispose();
  });
});
