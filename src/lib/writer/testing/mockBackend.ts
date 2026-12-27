/**
 * 内存里的假 ai-writer：按真后端的接口和时序回话（见 ai-writer `src/app/api/`）。
 *
 * 关键是它和真后端一样「不管客户端在不在线都把活干完」：生成任务自己跑，
 * SSE 只是旁听。这样才能测断线之后靠对账恢复的那几条路。
 * 测试里把 stepMs 调成 0～几毫秒；界面预览里调成几百毫秒，看得到逐字输出。
 */

import type { FakeHandler, FakeReply, FakeRequest, SseStep } from './fakeTransport';
import type {
  ActionOption,
  ActionPreset,
  AwaitingApproval,
  Chapter,
  DirectCard,
  DirectJob,
  DirectSave,
  DirectTurn,
  LiveRun,
  Novel,
  NovelSession,
  WorkflowRun,
  WorkflowStep,
} from '../types';

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** 一条能被多个旁听者读、任务结束后关闭的事件通道。 */
class Channel {
  private items: SseStep[] = [];
  private closed = false;
  private waiters: Array<() => void> = [];

  push(step: SseStep): void {
    this.items.push(step);
    this.wake();
  }

  close(): void {
    this.closed = true;
    this.wake();
  }

  private wake(): void {
    const w = this.waiters;
    this.waiters = [];
    for (const fn of w) fn();
  }

  async *listen(): AsyncGenerator<SseStep> {
    let i = 0;
    for (;;) {
      while (i < this.items.length) yield this.items[i++];
      if (this.closed) return;
      await new Promise<void>((r) => this.waiters.push(r));
    }
  }
}

interface SessionData {
  chapters: Chapter[];
  pending: AwaitingApproval | null;
  live: LiveRun | null;
  /** 正在写的正文（和 ai-writer `src/lib/live-text.ts` 一样：只认写正文这一步，这一轮结束清掉）。 */
  liveText: { runId: string; text: string; thinkingChars: number; writerDone: boolean } | null;
  runs: WorkflowRun[]; // 新的在前
  continuing: boolean;
}

export interface MockOptions {
  /** 每一小步之间等多久。 */
  stepMs?: number;
  /** 正文一次吐多少个字。 */
  chunkChars?: number;
  novels?: Novel[];
  presets?: ActionPreset[];
  chapterText?: (n: number) => string;
  cards?: (n: number) => ActionOption[];
}

export const DEFAULT_CARDS = (n: number): ActionOption[] => [
  { id: 1, type: 'plot', tag: '', title: '夜探书房', description: `第 ${n} 章之后：趁夜色摸进书房，找那封没烧完的信。`, scene_continuity: 'continue', pov_character: '林晚' },
  { id: 2, type: 'daily', tag: '', title: '雨歇', description: '雨停了，两个人在檐下把话说开。', pov_character: '林晚' },
  { id: 3, type: 'perspective_switch', tag: '', title: '隔墙有耳', description: '换到沈策眼里：他其实一直站在门外。', scene_continuity: 'transition', pov_character: '沈策' },
];

export const DEFAULT_CHAPTER = (n: number): string =>
  `**第${n}回 · 灯下旧信**\n\n雨是后半夜落下来的。\n\n林晚把灯芯拨亮了些，信纸上的字迹便从昏黄里浮出来，一笔一画都是她认得的。\n\n“你早就知道了。”她说。\n\n门外没有人应。`;

export class MockBackend {
  readonly log: FakeRequest[] = [];
  private readonly sessions = new Map<string, SessionData>();
  private readonly sessionList = new Map<string, NovelSession[]>();
  private readonly o: Required<MockOptions>;
  private seq = 0;

  // ── 可在测试里随时拨动的开关 ──
  /** 整个后端连不上。 */
  offline = false;
  /** 隧道通但服务没开。 */
  serviceDown = false;
  /** 下一次写正文在后台失败，原因是这句话。 */
  failWriterWith: string | null = null;
  /** 下一次出卡在后台失败。 */
  failCardsWith: string | null = null;
  /** 下一条 SSE 流发出 N 个事件后断线（后台照常跑完）。 */
  dropNextStreamAfter: number | null = null;
  /** 下一次流式请求在送达之前就断（后台没收到）。 */
  loseNextStreamRequest = false;
  /** false = 旧版电脑端：live 接口不认 textFrom，不带正在写的正文。 */
  liveTextSupported = true;
  /** /api/mobile/endpoints 报的隧道地址。 */
  tunnelUrl: string | null = null;
  /** 不为空时 /api/mobile/endpoints 回这个状态码（404 / 500 …；0 = 连不上）。 */
  endpointsStatus?: number;
  /** 生成任务在这一步之前暂停，直到调用 release()。 */
  private gate: { step: string; promise: Promise<void>; release: () => void } | null = null;

  // ── 旧版直写 ──
  directCards: DirectCard[] = [{ key: 'xl', name: '洋馆', openings: ['【清晨，女仆长来叫他起床】', '【雨夜，有客来访】'], defaultOpening: 1 }];
  directSaves = new Map<string, DirectSave>();
  directJobs = new Map<string, DirectJob & { done?: boolean }>();
  failDirectWith: string | null = null;

  constructor(opts: MockOptions = {}) {
    this.o = {
      stepMs: opts.stepMs ?? 0,
      chunkChars: opts.chunkChars ?? 12,
      novels: opts.novels ?? [{ id: 'n1', name: '江山美人赋', createdAt: '2026-04-27T04:33:27.963Z' }],
      presets: opts.presets ?? [{ id: 'p1', label: '雨夜，她敲开了门。', content: '雨夜，她敲开了门。', sceneType: 'plot' }],
      chapterText: opts.chapterText ?? DEFAULT_CHAPTER,
      cards: opts.cards ?? DEFAULT_CARDS,
    };
    for (const n of this.o.novels) this.sessionList.set(n.id, []);
  }

  /** 生成任务跑到某一步之前停住；返回放行函数。 */
  holdBefore(step: string): () => void {
    let release = () => {};
    const promise = new Promise<void>((r) => {
      release = r;
    });
    this.gate = { step, promise, release };
    return () => {
      release();
      this.gate = null;
    };
  }

  private async pass(step: string): Promise<void> {
    if (this.gate?.step === step) await this.gate.promise;
    if (this.o.stepMs) await sleep(this.o.stepMs);
  }

  session(novelId: string, sessionId: string): SessionData {
    const key = `${novelId}/${sessionId}`;
    let s = this.sessions.get(key);
    if (!s) {
      s = { chapters: [], pending: null, live: null, liveText: null, runs: [], continuing: false };
      this.sessions.set(key, s);
    }
    return s;
  }

  /** 预置一个存档。chapters = 已有几章（并带一批可用的行动卡）。 */
  seedSession(novelId: string, sessionId: string, name: string, chapters = 0, createdAt = '2026-12-19T05:09:30.826Z'): SessionData {
    const list = this.sessionList.get(novelId) ?? [];
    list.push({ id: sessionId, novelId, name, createdAt, chapterCount: 0 });
    this.sessionList.set(novelId, list);
    const s = this.session(novelId, sessionId);
    for (let n = 1; n <= chapters; n += 1) {
      const text = this.o.chapterText(n);
      s.chapters.push({ number: n, title: `第${n}回`, body: text });
      s.runs.unshift(this.completedRun(`seed-${n}`, n));
    }
    return s;
  }

  private completedRun(id: string, n: number): WorkflowRun {
    return {
      id,
      status: 'completed',
      startedAt: new Date().toISOString(),
      finishedAt: new Date().toISOString(),
      trigger: '…',
      result: { chapter_number: n, options_count: this.o.cards(n).length },
      steps: [{ stepId: 'director_actions', status: 'done', label: '行动选项', fullOutput: JSON.stringify({ options: this.o.cards(n) }) }],
    };
  }

  // ── 请求分发 ────────────────────────────────────────────────────────────
  readonly handler: FakeHandler = async (req) => {
    this.log.push(req);
    if (this.offline) return { fail: 'network' };
    if (this.serviceDown) return { status: 502, text: 'Bad Gateway' };
    const { method, path, query } = req;
    const body = (req.body ?? {}) as Record<string, unknown>;
    const ctxOf = (src: Record<string, unknown>) => this.session(String(src.novelId ?? 'n1'), String(src.sessionId ?? 's1'));
    let m: RegExpExecArray | null;

    if (path === '/api/reading-prefs') return { json: { fontSize: 17 } };
    if (path === '/api/mobile/endpoints') {
      if (this.endpointsStatus === 0) return { fail: 'network' };
      if (this.endpointsStatus) return { status: this.endpointsStatus, json: { error: 'x' } };
      return { json: { tunnelUrl: this.tunnelUrl } };
    }
    if (path === '/api/novels' && method === 'GET') return { json: { novels: this.o.novels, defaultCtx: { novelId: 'n1', sessionId: 's1' } } };
    if ((m = /^\/api\/novels\/([^/]+)\/sessions$/.exec(path))) {
      const novelId = decodeURIComponent(m[1]);
      const list = this.sessionList.get(novelId) ?? [];
      if (method === 'GET') return { json: { sessions: list } };
      const id = `session-${++this.seq}`;
      const name = typeof body.name === 'string' && body.name ? body.name : `存档 #${list.length + 1}`;
      const session = { id, novelId, name, createdAt: new Date().toISOString(), chapterCount: 0 };
      list.push(session);
      this.sessionList.set(novelId, list);
      return { json: { session } };
    }
    if ((m = /^\/api\/novels\/([^/]+)\/presets$/.exec(path))) return { json: { presets: this.o.presets, groups: [] } };
    if (path === '/api/chapters') return { json: { chapters: ctxOf(query).chapters } };
    if (path === '/api/workflow/pending' && method === 'GET') {
      const s = ctxOf(query);
      return {
        json: {
          awaitingApproval: s.pending ? { ...s.pending, _pendingCtx: { novelId: query.novelId, sessionId: query.sessionId } } : null,
          awaitingDirectorApproval: null,
          awaitingArcReview: null,
        },
      };
    }
    if (path === '/api/workflow/pending' && method === 'DELETE') {
      for (const s of this.sessions.values()) if (s.pending?.runId === body.runId) s.pending = null;
      return { json: { ok: true } };
    }
    if (path === '/api/workflow-logs/live') return { json: this.liveReply(ctxOf(query), query) };
    if (path === '/api/workflow-logs') {
      const s = ctxOf(query);
      if (query.latest === '1') return { json: s.runs[0] ?? null };
      return { json: s.runs.map(({ steps, ...rest }) => ({ ...rest, stepsCount: steps?.length ?? 0 })) };
    }
    if ((m = /^\/api\/workflow-logs\/([^/]+)$/.exec(path))) {
      const run = ctxOf(query).runs.find((r) => r.id === decodeURIComponent(m![1]));
      return run ? { json: run } : { status: 404, json: { error: 'Run not found' } };
    }
    if (path === '/api/workflow' && method === 'POST') return this.streamReply(() => this.startChapter(body));
    if (path === '/api/workflow/continue' && method === 'POST') return this.continueRun(body);
    if (path === '/api/workflow/reset-session') {
      const s = ctxOf(body);
      s.pending = null;
      s.live = null;
      s.liveText = null;
      const last = s.runs.find((r) => r.status === 'completed');
      return { json: { ok: true, recoveredOptions: last ? JSON.parse(last.steps![0].fullOutput!).options : [], suggestedTrigger: null } };
    }
    if (path === '/api/actions/regenerate') {
      const s = ctxOf(body);
      await this.pass('regenerate');
      if (this.failCardsWith) {
        const msg = this.failCardsWith;
        this.failCardsWith = null;
        return { status: 500, json: { error: `Error: ${msg}` } };
      }
      const n = s.chapters.length;
      const options = this.o.cards(n).map((c) => ({ ...c, title: `${c.title}·新` }));
      if (s.runs[0]) s.runs[0] = { ...s.runs[0], steps: [{ stepId: 'director_actions', status: 'done', fullOutput: JSON.stringify({ options }) }] };
      return { json: { options, source: 'online' } };
    }

    // 旧版直写
    if (path === '/api/direct-play' && method === 'GET') {
      const saves = [...this.directSaves.values()].map((s) => ({
        id: s.id, title: s.cardName, cardName: s.cardName, provider: s.provider, model: s.model,
        updatedAt: new Date().toISOString(), turnCount: s.turns.length, lastHeading: '', spentUsd: 0.05 * s.turns.length,
      }));
      return { json: { saves, cards: this.directCards } };
    }
    if (path === '/api/direct-play' && method === 'POST') {
      const id = `dp-${++this.seq}`;
      const card = this.directCards.find((c) => c.key === body.cardKey) ?? this.directCards[0];
      const save: DirectSave = { id, cardName: card.name, provider: String(body.provider ?? 'deepseek'), model: 'deepseek-v4-pro', turns: [] };
      this.directSaves.set(id, save);
      return { json: { save } };
    }
    if ((m = /^\/api\/direct-play\/([^/]+)$/.exec(path))) {
      const save = this.directSaves.get(decodeURIComponent(m[1]));
      if (!save) return { status: 404, json: { error: '存档不存在' } };
      const j = this.directJobs.get(save.id);
      return { json: { save, spentUsd: 0.05 * save.turns.length, job: j && !j.done ? { ...j } : null } };
    }
    if ((m = /^\/api\/direct-play\/([^/]+)\/turn$/.exec(path))) return this.directTurn(decodeURIComponent(m[1]), body);

    return { status: 404, text: '<html>404</html>' };
  };

  /** 照 ai-writer 的 /api/workflow-logs/live：带 textFrom 时顺带回正在写的正文。 */
  private liveReply(s: SessionData, query: Record<string, string>): unknown {
    if (!this.liveTextSupported || query.textFrom === undefined) return s.live;
    const e = s.liveText && (!s.live || s.liveText.runId === s.live.runId) ? s.liveText : null;
    let liveText = null;
    if (e) {
      const from = Number(query.textFrom);
      const tail = query.textTail ?? '';
      const ok = Number.isInteger(from) && from > 0 && from <= e.text.length && (!tail || e.text.slice(from - tail.length, from) === tail);
      const start = ok ? from : 0;
      liveText = { runId: e.runId, from: start, text: e.text.slice(start), total: e.text.length, thinkingChars: e.thinkingChars, writerDone: e.writerDone };
    }
    if (s.live) return { ...s.live, liveText };
    return liveText ? { liveText } : null;
  }

  /** 照 ai-writer 的 noteLiveText：工作流每发一条进度就记一笔。 */
  private noteText(s: SessionData, runId: string, step: string, status: string, extra: Record<string, unknown>): void {
    if (step !== 'writer') return;
    if (status === 'running' || !s.liveText || s.liveText.runId !== runId) {
      s.liveText = { runId, text: '', thinkingChars: 0, writerDone: false };
    }
    const e = s.liveText;
    if (status === 'streaming' && typeof extra.delta === 'string') e.text += extra.delta;
    else if (status === 'thinking_delta' && typeof extra.delta === 'string') e.thinkingChars += extra.delta.length;
    else if (status === 'done') {
      if (typeof extra.fullOutput === 'string' && extra.fullOutput) e.text = extra.fullOutput;
      e.writerDone = true;
    }
  }

  private streamReply(start: () => Channel | FakeReply): FakeReply {
    if (this.loseNextStreamRequest) {
      this.loseNextStreamRequest = false;
      return { fail: 'network' };
    }
    const started = start();
    if (!(started instanceof Channel)) return started;
    const dropAfter = this.dropNextStreamAfter ?? undefined;
    this.dropNextStreamAfter = null;
    return { sse: started.listen(), dropAfter };
  }

  // ── 写一章（第一段） ────────────────────────────────────────────────────
  private startChapter(body: Record<string, unknown>): Channel {
    const s = this.session(String(body.novelId), String(body.sessionId));
    const runId = `run-${++this.seq}`;
    const ch = new Channel();
    const startedAt = new Date().toISOString();
    const steps: WorkflowStep[] = [];
    const n = s.chapters.reduce((mx, c) => Math.max(mx, c.number), 0) + 1;
    const trigger = String(body.user_action_choice ?? '');
    const progress = (step: string, status: string, extra: Record<string, unknown> = {}) => {
      this.noteText(s, runId, step, status, extra);
      ch.push({ event: 'progress', data: { step, status, runId, ...extra } });
    };
    const stepDone = (stepId: string, label: string, extra: Record<string, unknown> = {}) => {
      steps.push({ stepId, label, status: 'done', finishedAt: new Date().toISOString() });
      s.live = { runId, startedAt, trigger, steps: [...steps] };
      progress(stepId, 'done', { label, ...extra });
    };

    void (async () => {
      try {
        await this.pass('worldkeeper');
        progress('worldkeeper', 'running', { label: '世界观校验' });
        stepDone('worldkeeper', '世界观校验');
        await this.pass('character_load');
        stepDone('character_load', '角色装载');
        await this.pass('writer');
        progress('writer', 'running', { label: '正文创作' });
        if (this.failWriterWith) {
          const msg = this.failWriterWith;
          this.failWriterWith = null;
          throw new Error(msg);
        }
        progress('writer', 'thinking_delta', { delta: '先想想这一章怎么开头。' });
        const text = this.o.chapterText(n);
        for (let i = 0, k = 0; i < text.length; i += this.o.chunkChars, k += 1) {
          await this.pass('writer-chunk');
          if (this.gate?.step === `writer-chunk-${k}`) await this.gate.promise;
          progress('writer', 'streaming', { delta: text.slice(i, i + this.o.chunkChars) });
        }
        stepDone('writer', '正文创作', { fullOutput: text, payload: { truncated: false } });
        await this.pass('critic');
        progress('critic', 'running', { label: '质量审查' });
        stepDone('critic', '质量审查');
        s.pending = {
          runId,
          chapter_text: text,
          chapter_number: n,
          chapter_title: `第${n}回`,
          action_type: 'plot',
          pov_character: '林晚',
          critic_result: { passed: true, score: { plot: 8, character: 8, writing: 8, consistency: 9 }, issues: [] },
          phase2Applied: false,
          chapter_truncated: false,
        };
        s.live = null;
        s.liveText = null;
        ch.push({ event: 'awaiting_approval', data: { ...s.pending } });
        ch.push({ event: 'done', data: { runId, phase: 'awaiting_approval' } });
      } catch (e) {
        s.live = null;
        s.liveText = null;
        s.runs.unshift({ id: runId, status: 'failed', startedAt, trigger, steps, error: String(e) });
        ch.push({ event: 'error', data: { message: String(e), runId } });
      } finally {
        ch.close();
      }
    })();
    return ch;
  }

  // ── 点头 / 润色（第二段） ───────────────────────────────────────────────
  private continueRun(body: Record<string, unknown>): FakeReply {
    const runId = String(body.runId ?? '');
    let owner: SessionData | null = null;
    for (const s of this.sessions.values()) if (s.pending?.runId === runId) owner = s;
    if (!owner) return { status: 404, json: { error: 'Pending run not found' } };
    if (owner.continuing) return { status: 409, json: { error: 'This pending run is already continuing', code: 'already_continuing' } };
    const s = owner;
    const pending = s.pending!;
    return this.streamReply(() => {
      const ch = new Channel();
      s.continuing = true;
      const startedAt = new Date().toISOString();
      const steps: WorkflowStep[] = [];
      const progress = (step: string, status: string, extra: Record<string, unknown> = {}) => {
        this.noteText(s, runId, step, status, extra);
        ch.push({ event: 'progress', data: { step, status, runId, ...extra } });
      };
      const stepDone = (stepId: string, label: string) => {
        steps.push({ stepId, label, status: 'done', finishedAt: new Date().toISOString() });
        s.live = { runId, startedAt, steps: [...steps] };
        progress(stepId, 'done', { label });
      };

      void (async () => {
        try {
          if (body.action === 'reject') {
            await this.pass('writer');
            progress('writer', 'running', { label: '润色' });
            const text = `${pending.chapter_text}\n\n（按意见改过：${String(body.revision_instructions ?? '')}）`;
            // 和真后端一样逐段写；live_run 要到写完（stepDone）才有，这之前 live 接口只回正在写的正文
            for (let i = 0, k = 0; i < text.length; i += this.o.chunkChars, k += 1) {
              await this.pass('revise-chunk');
              if (this.gate?.step === `revise-chunk-${k}`) await this.gate.promise;
              progress('writer', 'streaming', { delta: text.slice(i, i + this.o.chunkChars) });
            }
            stepDone('writer', '润色');
            await this.pass('critic');
            stepDone('critic', '质量审查');
            const newRunId = `run-${++this.seq}`;
            s.pending = { ...pending, runId: newRunId, chapter_text: text };
            s.live = null;
            s.liveText = null;
            ch.push({ event: 'awaiting_approval', data: { runId: newRunId, chapter_text: text, critic_result: pending.critic_result, chapter_number: pending.chapter_number, chapter_title: pending.chapter_title } });
            ch.push({ event: 'done', data: { runId, phase: 'awaiting_approval' } });
            return;
          }
          if (!pending.phase2Applied) {
            await this.pass('character_update');
            progress('character_update', 'running', { label: '人物卡更新' });
            stepDone('character_update', '人物卡更新');
            await this.pass('memory_update');
            stepDone('memory_update', '记忆区更新');
            s.chapters.push({ number: pending.chapter_number!, title: pending.chapter_title!, body: pending.chapter_text });
            pending.phase2Applied = true;
          }
          await this.pass('director_actions');
          progress('director_actions', 'running', { label: '行动选项' });
          if (this.failCardsWith) {
            const msg = this.failCardsWith;
            this.failCardsWith = null;
            throw new Error(msg);
          }
          const options = this.o.cards(pending.chapter_number!);
          stepDone('director_actions', '行动选项');
          s.runs.unshift(this.completedRun(runId, pending.chapter_number!));
          s.pending = null;
          s.live = null;
          s.liveText = null;
          ch.push({ event: 'done', data: { runId, chapter_text: pending.chapter_text, options, current_scene_type: 'plot', current_pov: '林晚' } });
        } catch (e) {
          s.live = null;
          s.liveText = null;
          ch.push({ event: 'error', data: { message: String(e), runId } });
        } finally {
          s.continuing = false;
          ch.close();
        }
      })();
      return ch;
    });
  }

  // ── 旧版直写的一轮 ──────────────────────────────────────────────────────
  private directTurn(id: string, body: Record<string, unknown>): FakeReply {
    const save = this.directSaves.get(id);
    if (!save) return { status: 409, json: { error: '存档不存在' } };
    const running = this.directJobs.get(id);
    if (running && !running.done && running.phase !== 'error') return { status: 409, json: { error: '这一档正在生成，等它写完' } };
    return this.streamReply(() => {
      const ch = new Channel();
      const regenerate = body.regenerate === true;
      const last = save.turns[save.turns.length - 1];
      const userText = regenerate ? last?.user ?? '' : String(body.text ?? '');
      const kind = (regenerate ? last?.userKind : body.kind) as DirectTurn['userKind'];
      const job: DirectJob & { done?: boolean } = { phase: 'thinking', userText, userKind: kind ?? 'custom', regenerate, thinkingChars: 0, content: '', startedAt: Date.now() };
      this.directJobs.set(id, job);
      void (async () => {
        try {
          await this.pass('direct-think');
          job.thinkingChars = 120;
          ch.push({ data: { type: 'thinking', chars: 120 } });
          if (this.failDirectWith) {
            const msg = this.failDirectWith;
            this.failDirectWith = null;
            throw new Error(msg);
          }
          const n = save.turns.length + (regenerate ? 0 : 1);
          const text = `# 第${n}回 晨光\n\n她推门进来。\n\n# 接下来的行动选择\n**1** 【装睡】\n- 闭着眼不动\n**2** 【起身】\n- 坐起来问早`;
          job.phase = 'writing';
          for (let i = 0; i < text.length; i += this.o.chunkChars) {
            await this.pass('direct-chunk');
            const delta = text.slice(i, i + this.o.chunkChars);
            job.content = (job.content ?? '') + delta;
            ch.push({ data: { type: 'content', delta } });
          }
          const turn: DirectTurn = { id: `t${++this.seq}`, user: userText, userKind: kind ?? 'custom', assistant: text, costUsd: 0.05, elapsedMs: 1000, finishReason: 'stop' };
          if (regenerate) save.turns[save.turns.length - 1] = turn;
          else save.turns.push(turn);
          job.done = true;
          ch.push({ data: { type: 'done', turn, totalCostUsd: 0.05 * save.turns.length } });
        } catch (e) {
          job.phase = 'error';
          job.error = e instanceof Error ? e.message : String(e);
          ch.push({ data: { type: 'error', message: job.error } });
        } finally {
          ch.close();
        }
      })();
      return ch;
    });
  }
}
