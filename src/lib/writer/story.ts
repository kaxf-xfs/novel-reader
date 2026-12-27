/**
 * 一个存档「现在处在哪一步」：状态定义 + 从后台快照推断状态（纯函数）。
 *
 * 手机端随时可能断线、切后台、被系统回收，后台的生成却不会停。所以界面状态
 * 不靠「我刚才点了什么」，而是每次都能从后台的三样东西重新推出来：
 *   - 待审记录（pending）：写完了、等读者点头的那一章
 *   - 进行中的步骤（live_run）：后台每做完一步写一次
 *   - 最近一次运行记录（latest run）：做完的那一轮，行动卡在里面
 * 本地只记一点辅助信息（刚才发起的是哪一轮、读者选了什么），用来消除歧义。
 */

import { cleanServerMessage } from './errors';
import { extractOptionsFromRun, stepsHaveCompletedActions, type ChapterIntent } from './options';
import type {
  ActionOption,
  AwaitingApproval,
  AwaitingArcReview,
  AwaitingDirectorApproval,
  Chapter,
  DataContext,
  LiveRun,
  LiveText,
  PendingSnapshot,
  WorkflowRun,
  WorkflowStep,
} from './types';

// ── 进度的五个阶段 ─────────────────────────────────────────────────────────

export type StageId = 'prepare' | 'write' | 'check' | 'memory' | 'cards';

export const STAGES: ReadonlyArray<{ id: StageId; label: string; doing: string }> = [
  { id: 'prepare', label: '构思', doing: '正在翻人物和设定' },
  { id: 'write', label: '落笔', doing: '正在写正文' },
  { id: 'check', label: '审读', doing: '正在通读这一章' },
  { id: 'memory', label: '记事', doing: '正在记下这一章发生的事' },
  { id: 'cards', label: '出卡', doing: '正在想接下来的几种走向' },
];

const STEP_STAGE: Record<string, StageId> = {
  director_plan: 'prepare',
  worldkeeper: 'prepare',
  character_load: 'prepare',
  writer: 'write',
  revision: 'write',
  critic: 'check',
  character_update: 'memory',
  memory_update: 'memory',
  plot_arc_update: 'memory',
  background_precompute: 'memory',
  director_actions: 'cards',
};

export function stageOfStep(stepId: string | undefined): StageId | null {
  if (!stepId) return null;
  return STEP_STAGE[stepId] ?? null;
}

export function stageIndex(id: StageId): number {
  return STAGES.findIndex((s) => s.id === id);
}

/** 后台已经做完若干步时，现在大概在做哪个阶段。 */
export function stageFromSteps(steps: WorkflowStep[] | undefined, fallback: StageId): StageId {
  if (!steps || steps.length === 0) return fallback;
  let furthest = -1;
  let running: StageId | null = null;
  for (const s of steps) {
    const st = stageOfStep(s.stepId);
    if (!st) continue;
    if (s.status === 'running') running = st;
    if (s.status === 'done') furthest = Math.max(furthest, stageIndex(st));
  }
  if (running) return running;
  if (furthest < 0) return fallback;
  // 「构思」里有好几步，做完一步不代表这个阶段结束；其余阶段做完就进下一个
  const done = STAGES[furthest].id;
  if (done === 'prepare') {
    const prepDone = steps.filter((s) => stageOfStep(s.stepId) === 'prepare' && s.status === 'done').length;
    return prepDone >= 2 ? 'write' : 'prepare';
  }
  if (done === 'memory') {
    const memDone = new Set(
      steps.filter((s) => stageOfStep(s.stepId) === 'memory' && s.status === 'done').map((s) => s.stepId),
    );
    return memDone.has('memory_update') ? 'cards' : 'memory';
  }
  return STAGES[Math.min(furthest + 1, STAGES.length - 1)].id;
}

// ── 状态 ───────────────────────────────────────────────────────────────────

/** 和后台的连接方式：live = 实时流；polling = 流断了，隔几秒问一次；connecting = 请求刚发出。 */
export type Link = 'connecting' | 'live' | 'polling';

export interface Banner {
  tone: 'error' | 'info';
  title: string;
  hint?: string;
}

export type StoryPhase =
  /** 第一次同步还没回来 */
  | { kind: 'loading' }
  /** 空存档：写开篇 */
  | { kind: 'opening' }
  /** 等读者选下一步；options 可能为空（卡找不回来了） */
  | { kind: 'choose'; options: ActionOption[] }
  /** 正在写一章（到审读结束）。revising = 按意见重写 */
  | { kind: 'writing'; stage: StageId; link: Link; revising: boolean }
  /** 写完了，等读者点头 */
  | { kind: 'review'; approval: AwaitingApproval; stale: boolean }
  /** 点头之后：记事、出卡 */
  | { kind: 'advancing'; stage: StageId; link: Link; runId: string }
  /** 少数书开了「先看计划」 */
  | { kind: 'plan'; approval: AwaitingDirectorApproval }
  /** 少数书开了「剧情线确认」 */
  | { kind: 'arcs'; review: AwaitingArcReview }
  /** 这一章没写成 */
  | { kind: 'failed'; reason: string; canRetry: boolean };

export interface Draft {
  /** 还没进章节列表的那一章正文（正在写 / 待点头）。 */
  text: string;
  number?: number;
  title?: string;
  /** 模型「想」了多少字（只显示数字，不显示内容）。 */
  thinkingChars: number;
  truncated?: boolean;
}

/** 本地记住的、关于「正在跑的那一轮」的辅助信息。 */
export interface RunMemo {
  kind: 'writing' | 'revising' | 'advancing';
  /** 后台的 runId；请求刚发出、还没收到任何事件时为空。 */
  runId: string | null;
  startedAt: number;
}

export interface ServerSnapshot {
  chapters: Chapter[];
  pending: PendingSnapshot;
  live: LiveRun | null;
  /** 只有在没有待审、没有进行中的步骤时才需要；没取就传 undefined。 */
  latestRun?: WorkflowRun | null;
}

export interface ReconcileInput {
  ctx: DataContext;
  snapshot: ServerSnapshot;
  memo: RunMemo | null;
  hasIntent: boolean;
  now: number;
}

export interface ReconcileResult {
  phase: StoryPhase;
  draft: Draft | null;
  /** 这一轮结束了，本地的 RunMemo 可以清掉。 */
  clearMemo: boolean;
  /** 这一轮已经顺利走完（出了行动卡），读者当初选的那张卡也不用再留。 */
  clearIntent: boolean;
  /** 需要再取一次 latest run 才能下结论。 */
  needLatestRun: boolean;
}

/** 请求发出后这么久还看不到后台有任何动静，才认为没送达。 */
export const START_GRACE_MS = 45_000;
/** live_run 这么久没更新就当它是上次崩溃留下的。 */
export const LIVE_STALE_MS = 20 * 60_000;
/** 润色最长等这么久。 */
export const REVISE_MAX_MS = 12 * 60_000;

function ctxMatches(p: { _pendingCtx?: DataContext } | null | undefined, ctx: DataContext): boolean {
  const c = p?._pendingCtx;
  // 老数据没有 _pendingCtx：接口本身就是按 ctx 查的，认它
  return !c || (c.novelId === ctx.novelId && c.sessionId === ctx.sessionId);
}

function liveLastActivity(live: LiveRun): number {
  let t = live.startedAt ? Date.parse(live.startedAt) : 0;
  for (const s of live.steps ?? []) {
    const f = s.finishedAt ? Date.parse(s.finishedAt) : NaN;
    if (!Number.isNaN(f)) t = Math.max(t, f);
  }
  return Number.isNaN(t) ? 0 : t;
}

export function isLiveFresh(live: LiveRun | null, now: number): live is LiveRun {
  if (!live?.runId) return false;
  const last = liveLastActivity(live);
  // 时间解析不出来：没法判断新旧。宁可当它是旧的——真有一轮在跑，写完会出现待审记录；
  // 反过来把一份崩溃留下的记录当成「还在写」，界面会一直转圈
  return last !== 0 && now - last < LIVE_STALE_MS;
}

export function draftFromApproval(a: AwaitingApproval): Draft {
  return {
    text: a.chapter_text ?? '',
    number: a.chapter_number,
    title: a.chapter_title,
    thinkingChars: 0,
    truncated: a.chapter_truncated === true,
  };
}

function maxChapterNumber(chapters: Chapter[]): number {
  return chapters.reduce((m, c) => Math.max(m, c.number), 0);
}

/** latest run 里的行动卡是不是接在最新一章后面的。 */
function optionsBelongToLatestChapter(run: WorkflowRun, chapters: Chapter[]): boolean {
  const n = run.result?.chapter_number;
  if (typeof n !== 'number') return true;
  return n >= maxChapterNumber(chapters);
}

export function reconcile(input: ReconcileInput): ReconcileResult {
  const { ctx, snapshot, memo, now } = input;
  const { chapters, pending, live, latestRun } = snapshot;
  const base = { draft: null as Draft | null, clearMemo: false, clearIntent: false, needLatestRun: false };

  // 1. 等读者确认的东西：优先级最高
  const plan = pending.awaitingDirectorApproval;
  if (plan && ctxMatches(plan, ctx)) {
    return { ...base, phase: { kind: 'plan', approval: plan }, clearMemo: true };
  }
  const arcs = pending.awaitingArcReview;
  if (arcs && ctxMatches(arcs, ctx)) {
    const text = arcs.chapter_text ?? '';
    return {
      ...base,
      phase: { kind: 'arcs', review: arcs },
      draft: text ? { text, thinkingChars: 0 } : null,
      clearMemo: true,
    };
  }

  const approval = pending.awaitingApproval;
  if (approval && ctxMatches(approval, ctx)) {
    const draft = draftFromApproval(approval);
    const liveFresh = isLiveFresh(live, now);
    // 读者已经点过头、后台还在记事 / 出卡
    const advancingByMemo = memo?.kind === 'advancing' && memo.runId === approval.runId;
    const advancingByLive = liveFresh && live.runId === approval.runId && memo?.kind !== 'revising' && !stepsHaveCompletedActions(live.steps) &&
      (live.steps ?? []).some((s) => s.stepId === 'character_update' || s.stepId === 'memory_update' || s.stepId === 'director_actions');
    if (advancingByMemo || advancingByLive) {
      return {
        ...base,
        phase: {
          kind: 'advancing',
          stage: stageFromSteps(liveFresh && live.runId === approval.runId ? live.steps : undefined, 'memory'),
          link: 'polling',
          runId: approval.runId,
        },
        draft,
      };
    }
    // 正在按意见润色：旧的待审记录要等新稿出来才换掉
    if (memo?.kind === 'revising' && memo.runId === approval.runId) {
      // 润色那条路要到正文写完才第一次写 live_run.json；这之前新版电脑端只回正在写的正文（liveText），
      // 它的 runId 对得上就是这一轮还在写（每一轮结束时电脑端会把它删掉）
      const running = (liveFresh && live.runId === approval.runId) || live?.liveText?.runId === approval.runId;
      const waited = now - memo.startedAt;
      if (running || waited < START_GRACE_MS) {
        return {
          ...base,
          phase: { kind: 'writing', stage: stageFromSteps(running ? live.steps : undefined, 'write'), link: 'polling', revising: true },
          draft: { text: '', number: approval.chapter_number, title: approval.chapter_title, thinkingChars: 0 },
        };
      }
      // 没在跑了、稿子也没换：润色没成，回到原稿
    }
    return {
      ...base,
      phase: { kind: 'review', approval, stale: !(approval.chapter_text ?? '').trim() },
      draft: draft.text ? draft : null,
      clearMemo: true,
    };
  }

  // 2. 没有待审，但后台有一轮正在跑
  if (isLiveFresh(live, now) && !stepsHaveCompletedActions(live.steps)) {
    const isSecondHalf = (live.steps ?? []).some((s) => s.stepId === 'character_update' || s.stepId === 'memory_update');
    if (!isSecondHalf) {
      return {
        ...base,
        phase: { kind: 'writing', stage: stageFromSteps(live.steps, 'prepare'), link: 'polling', revising: false },
      };
    }
    // 第二段在跑、待审记录却已经没了：后台正在收尾（或者在电脑上点的头）。接着等它，
    // 不能当成「没有行动卡」——那样读者会再发起一章，和后台撞车
    return {
      ...base,
      phase: { kind: 'advancing', stage: stageFromSteps(live.steps, 'cards'), link: 'polling', runId: live.runId },
    };
  }

  // 3. 后台是安静的
  if (memo) {
    if (latestRun === undefined) return { ...base, phase: { kind: 'loading' }, needLatestRun: true };
    const sameRun = !!memo.runId && latestRun?.id === memo.runId;
    if (sameRun && latestRun!.status === 'completed') {
      return {
        ...base,
        phase: { kind: 'choose', options: extractOptionsFromRun(latestRun) },
        clearMemo: true,
        clearIntent: true,
      };
    }
    if (sameRun) {
      return {
        ...base,
        phase: { kind: 'failed', reason: describeRunFailure(latestRun!), canRetry: input.hasIntent },
        clearMemo: true,
      };
    }
    if (memo.kind === 'advancing') {
      // 点过头的那一轮不是 latest（极少见：记录被裁掉了）：按冷启动处理
      return { ...reconcileCold(input), clearMemo: true };
    }
    if (now - memo.startedAt < START_GRACE_MS) {
      // 刚发出去，后台还没来得及写下第一步
      return {
        ...base,
        phase: { kind: 'writing', stage: 'prepare', link: 'polling', revising: memo.kind === 'revising' },
      };
    }
    return {
      ...base,
      phase: {
        kind: 'failed',
        reason: memo.runId ? '这一章中途断了，后台没有留下结果。' : '请求好像没有送到电脑上。',
        canRetry: input.hasIntent,
      },
      clearMemo: true,
    };
  }

  return reconcileCold(input);
}

/** 本地什么都不记得时（冷启动 / 换了手机）：只看后台。 */
function reconcileCold(input: ReconcileInput): ReconcileResult {
  const { chapters, latestRun } = input.snapshot;
  const base = { draft: null as Draft | null, clearMemo: false, clearIntent: false, needLatestRun: false };
  if (chapters.length === 0) {
    // 空存档也可能有一轮失败的记录，但对读者来说就是「还没开始」
    return { ...base, phase: { kind: 'opening' } };
  }
  if (latestRun === undefined) return { ...base, phase: { kind: 'loading' }, needLatestRun: true };
  if (latestRun && latestRun.status === 'completed' && optionsBelongToLatestChapter(latestRun, chapters)) {
    return { ...base, phase: { kind: 'choose', options: extractOptionsFromRun(latestRun) } };
  }
  return { ...base, phase: { kind: 'choose', options: [] } };
}

export function describeRunFailure(run: WorkflowRun): string {
  if (run.status === 'interrupted') return '这一章写到一半被打断了。';
  const failedStep = [...(run.steps ?? [])].reverse().find((s) => s.status === 'failed');
  const raw = run.error || failedStep?.error || '';
  const msg = cleanServerMessage(raw);
  return msg ? msg : '这一章没写成，后台没说原因。';
}

/**
 * 最新一轮不是「做完并带着行动卡」时，从运行记录列表里找还能用的那批卡：
 * 最近一条做完的、且接在最新一章后面的。返回要去取的 runId（没有就是 null）。
 */
export function pickRunForOptionRecovery(runs: WorkflowRun[], chapters: Chapter[]): string | null {
  const latestNumber = maxChapterNumber(chapters);
  for (const r of runs) {
    if (r.status !== 'completed') continue;
    const n = r.result?.chapter_number;
    if (typeof n === 'number' && n < latestNumber) return null; // 更早章节的卡已经过时
    if ((r.result?.options_count ?? 1) === 0) continue;
    return r.id;
  }
  return null;
}

/** 草稿那一章是不是已经进了章节列表（进了就不用再单独显示草稿）。 */
/** 续接时带给电脑端核对位置的「末尾几个字」有多长。 */
const LIVE_TAIL_CHARS = 8;

/**
 * 问 live 接口时带上的位置：手上已经有多少字、末尾几个字（电脑端拿它核对，对得上才只回新写的）。
 * 只有正在写时手上的草稿才是这一轮的；别的时候从头要。
 */
export function liveTextCursor(draft: Draft | null, writing: boolean): { from: number; tail: string } {
  const text = writing ? (draft?.text ?? '') : '';
  if (!text) return { from: 0, tail: '' };
  // 草稿停在一个四字节字符（emoji 等）的前半个：手上的已经不完整，整段重要（半个字符在网址里也编不了码）
  const last = text.charCodeAt(text.length - 1);
  if (last >= 0xd800 && last <= 0xdbff) return { from: 0, tail: '' };
  let tail = text.slice(-LIVE_TAIL_CHARS);
  // 不从后半个开始切
  const first = tail.charCodeAt(0);
  if (first >= 0xdc00 && first <= 0xdfff) tail = tail.slice(1);
  return { from: text.length, tail };
}

/**
 * 把电脑端回的正在写的正文并进手上的草稿：from = 0 是整段（整段换，写完时电脑端清理过正文也走这里），
 * 否则接在手上的后面。位置对不上返回 null（不动，下次电脑端会整段给）。没有新东西就原样返回同一个对象。
 */
export function mergeLiveText(draft: Draft | null, lt: LiveText): Draft | null {
  const base: Draft = draft ?? { text: '', thinkingChars: 0 };
  let text: string;
  if (lt.from === 0) text = lt.text;
  else if (lt.from === base.text.length) text = base.text + lt.text;
  else return null;
  const thinkingChars = Math.max(base.thinkingChars, lt.thinkingChars ?? 0);
  if (draft && text === base.text && thinkingChars === base.thinkingChars) return draft;
  return { ...base, text, thinkingChars };
}

export function draftAlreadySaved(draft: Draft | null, chapters: Chapter[]): boolean {
  if (!draft || typeof draft.number !== 'number') return false;
  return chapters.some((c) => c.number === draft.number);
}

export interface StoryState {
  ctx: DataContext;
  phase: StoryPhase;
  chapters: Chapter[];
  draft: Draft | null;
  /** 读者这一轮选了什么（界面上显示「你选了」，失败时原样重发）。 */
  intent: ChapterIntent | null;
  /** 这一轮从什么时候开始的（显示用时）。 */
  runStartedAt: number | null;
  /**
   * 还没和后台对上账时的出错原因。没有任何可显示的内容时整页显示它；
   * 有上次缓存的内容（verifying）时，内容照常显示，它只占一行提示。
   */
  loadError: unknown | null;
  /**
   * 现在显示的是手机上缓存的上次内容，还没和电脑核对过。核对完之前不让发起生成
   * （缓存里的「等选卡」可能已经过时：电脑上可能已经写了新的一章）。
   */
  verifying: boolean;
  /** 正在同步（下拉刷新 / 回到前台）。 */
  syncing: boolean;
  banner: Banner | null;
  /** 正在换一批行动卡。 */
  regenerating: boolean;
  /** 正在提交一个很快的动作（丢弃、放弃这次生成）。 */
  busy: boolean;
  /** 生成中轮询连着几次都连不上电脑（后台多半还在写，只是现在问不到）。 */
  unreachable: boolean;
  /** 连不上的原因（手机没网 / 电脑没回应），unreachable 时给提示用。 */
  linkError: unknown | null;
  /**
   * 电脑端能不能在流断了之后接着给正在写的正文（新版 ai-writer 的 live 接口带 liveText）。
   * null = 还没问过；false = 旧版，流断了之后要等整章写完才看得到（提示文案按这个说）。
   */
  liveTextSupported: boolean | null;
}

export function initialStoryState(ctx: DataContext): StoryState {
  return {
    ctx,
    phase: { kind: 'loading' },
    chapters: [],
    draft: null,
    intent: null,
    runStartedAt: null,
    loadError: null,
    verifying: false,
    syncing: false,
    banner: null,
    regenerating: false,
    busy: false,
    unreachable: false,
    linkError: null,
    liveTextSupported: null,
  };
}
