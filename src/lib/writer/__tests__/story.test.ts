import {
  LIVE_STALE_MS,
  START_GRACE_MS,
  describeRunFailure,
  draftAlreadySaved,
  liveTextCursor,
  mergeLiveText,
  pickRunForOptionRecovery,
  reconcile,
  stageFromSteps,
  type ReconcileInput,
  type RunMemo,
  type ServerSnapshot,
} from '../story';
import type { AwaitingApproval, Chapter, LiveRun, LiveText, PendingSnapshot, WorkflowRun } from '../types';

const ctx = { novelId: 'n1', sessionId: 's1' };
const NOW = Date.parse('2026-12-24T12:00:00Z');
const iso = (msAgo: number) => new Date(NOW - msAgo).toISOString();

const NO_PENDING: PendingSnapshot = { awaitingApproval: null, awaitingDirectorApproval: null, awaitingArcReview: null };
const ch = (n: number): Chapter => ({ number: n, title: `第${n}章`, body: `**第${n}回**\n\n正文${n}。` });
const cardsOutput = JSON.stringify({ options: [{ id: 1, type: 'plot', tag: '', title: '夜探书房', description: '找那封信。' }] });

const completedRun = (id: string, chapterNumber: number): WorkflowRun => ({
  id,
  status: 'completed',
  result: { chapter_number: chapterNumber, options_count: 1 },
  steps: [{ stepId: 'director_actions', status: 'done', fullOutput: cardsOutput }],
});

const approval = (over: Partial<AwaitingApproval> = {}): AwaitingApproval => ({
  runId: 'run-2',
  chapter_text: '**第二回**\n\n新写的一章。',
  chapter_number: 2,
  chapter_title: '第二回',
  critic_result: { passed: true },
  _pendingCtx: ctx,
  ...over,
});

function run(snapshot: Partial<ServerSnapshot>, memo: RunMemo | null = null, hasIntent = false) {
  const input: ReconcileInput = {
    ctx,
    snapshot: { chapters: [ch(1)], pending: NO_PENDING, live: null, ...snapshot },
    memo,
    hasIntent,
    now: NOW,
  };
  return reconcile(input);
}

describe('reconcile：冷启动（本地什么都不记得）', () => {
  it('空存档 → 写开篇', () => {
    expect(run({ chapters: [] }).phase).toEqual({ kind: 'opening' });
  });

  it('有章节但还没取最新一轮 → 要求再取一次', () => {
    const r = run({});
    expect(r.needLatestRun).toBe(true);
  });

  it('最新一轮做完了 → 显示它的行动卡', () => {
    const r = run({ latestRun: completedRun('run-1', 1) });
    expect(r.phase.kind).toBe('choose');
    if (r.phase.kind === 'choose') expect(r.phase.options.map((o) => o.title)).toEqual(['夜探书房']);
  });

  it('最新一轮的卡是更早章节的（章节已经往前走了）→ 不拿来用', () => {
    const r = run({ chapters: [ch(1), ch(2), ch(3)], latestRun: completedRun('run-1', 1) });
    expect(r.phase).toEqual({ kind: 'choose', options: [] });
  });

  it('最新一轮失败 / 被打断 / 没有记录 → 等读者选，卡是空的（控制器会去翻更早的记录）', () => {
    expect(run({ latestRun: { id: 'x', status: 'failed', error: 'boom' } }).phase).toEqual({ kind: 'choose', options: [] });
    expect(run({ latestRun: { id: 'x', status: 'interrupted' } }).phase).toEqual({ kind: 'choose', options: [] });
    expect(run({ latestRun: null }).phase).toEqual({ kind: 'choose', options: [] });
  });

  it('电脑上正在写（live_run 新鲜）→ 显示正在写，用轮询跟进度', () => {
    const live: LiveRun = { runId: 'run-2', startedAt: iso(60_000), steps: [{ stepId: 'worldkeeper', status: 'done', finishedAt: iso(55_000) }, { stepId: 'character_load', status: 'done', finishedAt: iso(54_000) }] };
    expect(run({ live }).phase).toEqual({ kind: 'writing', stage: 'write', link: 'polling', revising: false });
  });

  it('live_run 是很久以前崩溃留下的 → 忽略它', () => {
    const live: LiveRun = { runId: 'old', startedAt: iso(LIVE_STALE_MS + 60_000), steps: [{ stepId: 'worldkeeper', status: 'done', finishedAt: iso(LIVE_STALE_MS + 1_000) }] };
    const r = run({ live, latestRun: completedRun('run-1', 1) });
    expect(r.phase.kind).toBe('choose');
  });
});

describe('reconcile：有待确认的东西', () => {
  it('写完待点头 → review，带草稿', () => {
    const r = run({ pending: { ...NO_PENDING, awaitingApproval: approval() } });
    expect(r.phase).toMatchObject({ kind: 'review', stale: false });
    expect(r.draft).toMatchObject({ text: '**第二回**\n\n新写的一章。', number: 2 });
    expect(r.clearMemo).toBe(true);
  });

  it('待审记录的正文是空的（后端校准章序后清空的那种）→ 标记为失效，只能丢弃', () => {
    const r = run({ pending: { ...NO_PENDING, awaitingApproval: approval({ chapter_text: '' }) } });
    expect(r.phase).toMatchObject({ kind: 'review', stale: true });
    expect(r.draft).toBeNull();
  });

  it('待审记录属于别的存档 → 不认', () => {
    const other = approval({ _pendingCtx: { novelId: 'n1', sessionId: 'other' } });
    const r = run({ pending: { ...NO_PENDING, awaitingApproval: other }, latestRun: completedRun('run-1', 1) });
    expect(r.phase.kind).toBe('choose');
  });

  it('读者点过头（本地记得）、待审还在 → 还在出卡，接着等', () => {
    const memo: RunMemo = { kind: 'advancing', runId: 'run-2', startedAt: NOW - 30_000 };
    const r = run({ pending: { ...NO_PENDING, awaitingApproval: approval() } }, memo);
    expect(r.phase).toEqual({ kind: 'advancing', stage: 'memory', link: 'polling', runId: 'run-2' });
    expect(r.clearMemo).toBe(false);
    expect(r.draft?.text).toContain('新写的一章');
  });

  it('本地不记得，但 live_run 显示同一轮正在记事 → 也算在出卡（在电脑上点的头）', () => {
    const live: LiveRun = { runId: 'run-2', startedAt: iso(20_000), steps: [{ stepId: 'character_update', status: 'done', finishedAt: iso(5_000) }, { stepId: 'memory_update', status: 'done', finishedAt: iso(2_000) }] };
    const r = run({ pending: { ...NO_PENDING, awaitingApproval: approval() }, live });
    expect(r.phase).toEqual({ kind: 'advancing', stage: 'cards', link: 'polling', runId: 'run-2' });
  });

  it('正在润色：旧待审还在、后台在跑 → 显示正在重写', () => {
    const memo: RunMemo = { kind: 'revising', runId: 'run-2', startedAt: NOW - 90_000 };
    const live: LiveRun = { runId: 'run-2', startedAt: iso(90_000), steps: [] };
    const r = run({ pending: { ...NO_PENDING, awaitingApproval: approval() }, live }, memo);
    expect(r.phase).toMatchObject({ kind: 'writing', revising: true, link: 'polling' });
    expect(r.draft?.text).toBe('');
  });

  it('润色出了新稿（runId 换了）→ 回到 review 看新稿', () => {
    const memo: RunMemo = { kind: 'revising', runId: 'run-2', startedAt: NOW - 200_000 };
    const r = run({ pending: { ...NO_PENDING, awaitingApproval: approval({ runId: 'run-2b', chapter_text: '改过的一章。' }) } }, memo);
    expect(r.phase).toMatchObject({ kind: 'review' });
    expect(r.draft?.text).toBe('改过的一章。');
    expect(r.clearMemo).toBe(true);
  });

  it('润色没在跑了、稿子也没换 → 回到原稿', () => {
    const memo: RunMemo = { kind: 'revising', runId: 'run-2', startedAt: NOW - START_GRACE_MS - 1 };
    const r = run({ pending: { ...NO_PENDING, awaitingApproval: approval() } }, memo);
    expect(r.phase).toMatchObject({ kind: 'review' });
    expect(r.clearMemo).toBe(true);
  });

  it('导演计划待批、剧情线待确认优先于别的', () => {
    const plan = { runId: 'p1', plan: { chapter_number: 2 }, _pendingCtx: ctx };
    expect(run({ pending: { ...NO_PENDING, awaitingDirectorApproval: plan, awaitingApproval: approval() } }).phase.kind).toBe('plan');
    const arcs = { runId: 'a1', chapter_text: '正文', arc_updates: [], _pendingCtx: ctx };
    const r = run({ pending: { ...NO_PENDING, awaitingArcReview: arcs } });
    expect(r.phase.kind).toBe('arcs');
    expect(r.draft?.text).toBe('正文');
  });
});

describe('reconcile：本地记得刚才发起了一轮', () => {
  const writing = (msAgo: number, runId: string | null = 'run-2'): RunMemo => ({ kind: 'writing', runId, startedAt: NOW - msAgo });

  it('刚发出去，后台还没留下任何痕迹 → 先等着', () => {
    const r = run({ latestRun: completedRun('run-1', 1) }, writing(5_000, null), true);
    expect(r.phase).toEqual({ kind: 'writing', stage: 'prepare', link: 'polling', revising: false });
    expect(r.clearMemo).toBe(false);
  });

  it('等过了宽限期还是没有痕迹、连 runId 都没拿到 → 判定没送达，可以重试', () => {
    const r = run({ latestRun: completedRun('run-1', 1) }, writing(START_GRACE_MS + 1, null), true);
    expect(r.phase).toEqual({ kind: 'failed', reason: '请求好像没有送到电脑上。', canRetry: true });
    expect(r.clearMemo).toBe(true);
  });

  it('这一轮在后台失败了（运行记录里有）→ 失败并带原因', () => {
    const latestRun: WorkflowRun = { id: 'run-2', status: 'failed', error: 'Error: Gemini 会员今天的额度用完了' };
    const r = run({ latestRun }, writing(120_000), true);
    expect(r.phase).toEqual({ kind: 'failed', reason: 'Gemini 会员今天的额度用完了', canRetry: true });
  });

  it('没有选过东西（换了手机）时失败不提供原样重试', () => {
    const latestRun: WorkflowRun = { id: 'run-2', status: 'failed', error: 'x' };
    expect(run({ latestRun }, writing(120_000), false).phase).toMatchObject({ kind: 'failed', canRetry: false });
  });

  it('这一轮中途没了、没留下结果 → 失败', () => {
    const r = run({ latestRun: completedRun('run-1', 1) }, writing(200_000), true);
    expect(r.phase).toMatchObject({ kind: 'failed', reason: '这一章中途断了，后台没有留下结果。' });
  });

  it('后台还在写 → 跟着 live_run 显示进度', () => {
    const live: LiveRun = { runId: 'run-2', startedAt: iso(100_000), steps: [{ stepId: 'worldkeeper', status: 'done', finishedAt: iso(99_000) }, { stepId: 'character_load', status: 'done', finishedAt: iso(98_000) }, { stepId: 'writer', status: 'done', finishedAt: iso(5_000) }] };
    expect(run({ live }, writing(100_000)).phase).toMatchObject({ kind: 'writing', stage: 'check' });
  });

  it('点过头的那一轮做完了（待审没了、运行记录是它）→ 出卡，清掉本地记的选择', () => {
    const memo: RunMemo = { kind: 'advancing', runId: 'run-2', startedAt: NOW - 300_000 };
    const r = run({ chapters: [ch(1), ch(2)], latestRun: completedRun('run-2', 2) }, memo, true);
    expect(r.phase.kind).toBe('choose');
    expect(r.clearMemo).toBe(true);
    expect(r.clearIntent).toBe(true);
  });

  it('点过头、待审没了，但还没取运行记录 → 要求取', () => {
    const memo: RunMemo = { kind: 'advancing', runId: 'run-2', startedAt: NOW - 300_000 };
    expect(run({}, memo).needLatestRun).toBe(true);
  });
});

describe('辅助判断', () => {
  it('阶段推断', () => {
    expect(stageFromSteps(undefined, 'prepare')).toBe('prepare');
    expect(stageFromSteps([{ stepId: 'worldkeeper', status: 'done' }], 'prepare')).toBe('prepare');
    expect(stageFromSteps([{ stepId: 'writer', status: 'running' }], 'prepare')).toBe('write');
    expect(stageFromSteps([{ stepId: 'writer', status: 'done' }], 'write')).toBe('check');
    expect(stageFromSteps([{ stepId: 'character_update', status: 'done' }], 'memory')).toBe('memory');
    expect(stageFromSteps([{ stepId: 'character_update', status: 'done' }, { stepId: 'memory_update', status: 'done' }], 'memory')).toBe('cards');
    expect(stageFromSteps([{ stepId: 'unknown_step', status: 'done' }], 'write')).toBe('write');
  });

  it('失败原因：被打断 / 取步骤里的错 / 没原因', () => {
    expect(describeRunFailure({ id: 'x', status: 'interrupted' })).toBe('这一章写到一半被打断了。');
    expect(describeRunFailure({ id: 'x', status: 'failed', steps: [{ stepId: 'writer', status: 'failed', error: 'Error: 模型拒写' }] })).toBe('模型拒写');
    expect(describeRunFailure({ id: 'x', status: 'failed' })).toBe('这一章没写成，后台没说原因。');
  });

  it('找还能用的行动卡：最近一条做完的、接在最新一章后面的', () => {
    const runs: WorkflowRun[] = [
      { id: 'r4', status: 'failed' },
      { id: 'r3', status: 'interrupted' },
      { id: 'r2', status: 'completed', result: { chapter_number: 2, options_count: 6 } },
      { id: 'r1', status: 'completed', result: { chapter_number: 1, options_count: 6 } },
    ];
    expect(pickRunForOptionRecovery(runs, [ch(1), ch(2)])).toBe('r2');
    expect(pickRunForOptionRecovery(runs, [ch(1), ch(2), ch(3)])).toBeNull();
    expect(pickRunForOptionRecovery([], [ch(1)])).toBeNull();
  });

  it('草稿那一章已经进了章节列表就不再单独显示', () => {
    expect(draftAlreadySaved({ text: 'x', number: 2, thinkingChars: 0 }, [ch(1), ch(2)])).toBe(true);
    expect(draftAlreadySaved({ text: 'x', number: 3, thinkingChars: 0 }, [ch(1), ch(2)])).toBe(false);
    expect(draftAlreadySaved({ text: 'x', thinkingChars: 0 }, [ch(1)])).toBe(false);
    expect(draftAlreadySaved(null, [ch(1)])).toBe(false);
  });
});

describe('reconcile：评审后补的几条', () => {
  it('第二段在跑、待审记录已经没了（后台正在收尾）→ 接着等，不当成「没有行动卡」', () => {
    const live: LiveRun = { runId: 'run-2', startedAt: iso(60_000), steps: [{ stepId: 'character_update', status: 'done', finishedAt: iso(9_000) }, { stepId: 'memory_update', status: 'done', finishedAt: iso(4_000) }] };
    expect(run({ live, latestRun: completedRun('run-1', 1) }).phase).toEqual({ kind: 'advancing', stage: 'cards', link: 'polling', runId: 'run-2' });
  });

  it('live_run 的时间解析不出来 → 当成旧的，不会一直显示「正在写」', () => {
    const live = { runId: 'x', startedAt: 'not-a-date', steps: [] } as LiveRun;
    expect(run({ live, latestRun: completedRun('run-1', 1) }).phase.kind).toBe('choose');
    expect(run({ live: { runId: 'y' } as LiveRun, latestRun: completedRun('run-1', 1) }).phase.kind).toBe('choose');
  });
});

describe('续接正在写的正文（2026-12-26）', () => {
  const lt = (from: number, text: string, extra: Partial<LiveText> = {}): LiveText => ({ runId: 'r1', from, text, total: from + text.length, ...extra });

  it('电脑端只回了新写的部分：接在手上的后面', () => {
    const d = mergeLiveText({ text: '雨是后半夜', number: 3, title: '灯下', thinkingChars: 2 }, lt(5, '落下来的。'));
    expect(d).toEqual({ text: '雨是后半夜落下来的。', number: 3, title: '灯下', thinkingChars: 2 });
  });

  it('电脑端回的是整段（from = 0）：整段换掉，章号、标题留着', () => {
    expect(mergeLiveText({ text: '旧的', number: 3, thinkingChars: 0 }, lt(0, '终稿', { writerDone: true }))).toEqual({ text: '终稿', number: 3, thinkingChars: 0 });
    expect(mergeLiveText(null, lt(0, '开头'))).toEqual({ text: '开头', thinkingChars: 0 });
  });

  it('位置对不上：不动，返回 null（下次从头要）', () => {
    expect(mergeLiveText({ text: '一二三', thinkingChars: 0 }, lt(5, '六七'))).toBeNull();
  });

  it('没有新字：原样返回同一个对象（不触发界面刷新）；思考字数取大的', () => {
    const d = { text: '一二三', thinkingChars: 4 };
    expect(mergeLiveText(d, lt(3, ''))).toBe(d);
    expect(mergeLiveText(d, lt(3, '', { thinkingChars: 9 }))).toEqual({ text: '一二三', thinkingChars: 9 });
  });

  it('问的时候带上手上已有的字数和末尾几个字；不在写或者没字时从头要', () => {
    expect(liveTextCursor({ text: '雨是后半夜落下来的，灯还亮着', thinkingChars: 0 }, true)).toEqual({ from: 14, tail: '落下来的，灯还亮着'.slice(-8) });
    expect(liveTextCursor({ text: '雨', thinkingChars: 0 }, false)).toEqual({ from: 0, tail: '' });
    expect(liveTextCursor(null, true)).toEqual({ from: 0, tail: '' });
  });

  it('润色写到一半（电脑端还没写 live_run，只回 liveText）：过了 45 秒宽限期也认它在跑，不退回旧稿（评审第 1 条）', () => {
    const memo: RunMemo = { kind: 'revising', runId: 'run-2', startedAt: NOW - 120_000 };
    // 只有正文、没有步骤和 runId 的回复（ai-writer live 接口在没有 live_run.json 时这样回）
    const live = { liveText: { runId: 'run-2', from: 0, text: '改到一半', total: 4 } } as unknown as LiveRun;
    const r = run({ pending: { ...NO_PENDING, awaitingApproval: approval() }, live }, memo);
    expect(r.phase).toMatchObject({ kind: 'writing', revising: true, link: 'polling' });
    expect(r.clearMemo).toBe(false);
  });

  it('只回了 liveText 但是别的一轮的：不认，过了宽限期照旧回到原稿', () => {
    const memo: RunMemo = { kind: 'revising', runId: 'run-2', startedAt: NOW - 120_000 };
    const live = { liveText: { runId: 'run-9', from: 0, text: '别的', total: 2 } } as unknown as LiveRun;
    const r = run({ pending: { ...NO_PENDING, awaitingApproval: approval() }, live }, memo);
    expect(r.phase).toMatchObject({ kind: 'review' });
  });

  it('草稿停在四字节字符的前半个：整段重要（半个字符网址编码会出错，评审第 5 条）', () => {
    const text = `${'字'.repeat(10)}${String.fromCharCode(0xd83d)}`; // 草稿恰好停在 emoji 中间
    const c = liveTextCursor({ text, thinkingChars: 0 }, true);
    expect(c).toEqual({ from: 0, tail: '' }); // 手上的不完整：整段重要
    expect(() => encodeURIComponent(c.tail)).not.toThrow();
  });

  it('末尾几个字不从一个四字节字符（emoji 等）的后半个开始', () => {
    // 字字字😀字字字字字字字：末尾 8 个 UTF-16 单元正好从 😀 的后半个开始
    const c = liveTextCursor({ text: `${'字'.repeat(3)}😀${'字'.repeat(7)}`, thinkingChars: 0 }, true);
    expect(c.from).toBe(12);
    expect(c.tail).toBe('字'.repeat(7));
  });
});
