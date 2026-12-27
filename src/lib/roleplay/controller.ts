/**
 * 入戏：一个存档的状态机（纯逻辑，不依赖 React，可测）。
 *
 * 界面只订阅它：存档、正在写的那一轮、进度阶段都住在这里。它管：
 * 追加一轮 → 出字（合并成每 40ms 一次通知，不让每个字都触发重渲染）→ 终态 → 落盘 →
 *（番外）出行动卡。出错、被停下的那一轮留着已经写出来的字，可以重来。
 *
 * 每一轮在发出时记下读者读到的位置（pos）；这一轮里立传、取原文都以它为界。
 */

import { AiError } from '../ai/client';
import { aiErrorNeedsSettings, aiErrorText } from '../ai/errorText';
import type { BookRecord, ChapterRecord } from '../import/repository';
import type { NameSet } from './passages';
import type { ReadPos } from './position';
import { cardToStep, type PromptContext } from './prompts';
import { prepareContext, runCards, runTurn, type RoleplayDeps } from './run';
import { newRoleplayId } from './store';
import {
  RoleplayError, type ActionCard, type RoleplayQuality, type RoleplaySession, type RoleplayStage, type RoleplayTurn, type TurnKind,
} from './types';

export interface ControllerEnv {
  /** 每次用的时候现取：读者中途改了 AI 配置也能跟上。 */
  getDeps: () => RoleplayDeps;
  book: BookRecord;
  chapters: ChapterRecord[];
  /** 读者眼下读到的位置。 */
  getPos: () => ReadPos;
  codexNotesFor?: (name: string) => string | undefined;
  now?: () => number;
  /** 出字时多久通知一次界面（毫秒）。 */
  flushMs?: number;
}

export interface ControllerState {
  session: RoleplaySession;
  busy: boolean;
  stage: RoleplayStage | null;
  /** 正文写完了，正在出行动卡。 */
  cardsBusy: boolean;
  /** 这一轮收不到逐字输出，正在等整段。 */
  waitingWhole: boolean;
}

/** 入戏自己的出错文案；模型侧的错误仍然只走 errorText.ts。 */
export function roleplayErrorText(e: unknown): string {
  if (e instanceof RoleplayError) {
    if (e.kind === 'not-found') return `${e.message}。往后读到这个人出场，再来找 TA。`;
    return '还没有读到正文，先读一点再来。';
  }
  return aiErrorText(e);
}

export class RoleplayController {
  private state: ControllerState;
  private listeners = new Set<(s: ControllerState) => void>();
  private abort: AbortController | null = null;
  private running = false;
  private disposed = false;
  /** 最近一轮备好的底子：出卡时接着用，不用再备一次。 */
  private lastCtx: PromptContext | null = null;

  constructor(
    private readonly env: ControllerEnv,
    session: RoleplaySession,
  ) {
    this.state = { session, busy: false, stage: null, cardsBusy: false, waitingWhole: false };
  }

  getState(): ControllerState {
    return this.state;
  }

  subscribe(fn: (s: ControllerState) => void): () => void {
    this.listeners.add(fn);
    return () => {
      this.listeners.delete(fn);
    };
  }

  /** 离开这个存档：停掉在途的请求，之后不再通知。 */
  dispose(): void {
    this.disposed = true;
    this.abort?.abort();
    this.listeners.clear();
  }

  private set(patch: Partial<ControllerState>): void {
    this.state = { ...this.state, ...patch };
    if (this.disposed) return;
    for (const fn of this.listeners) fn(this.state);
  }

  private get turns(): RoleplayTurn[] {
    return this.state.session.turns;
  }

  private setTurns(turns: RoleplayTurn[]): void {
    this.set({ session: { ...this.state.session, turns, updatedAt: (this.env.now ?? Date.now)() } });
  }

  private patchTurn(id: string, change: Partial<RoleplayTurn>): void {
    this.setTurns(this.turns.map((t) => (t.id === id ? { ...t, ...change } : t)));
  }

  private persist(): void {
    void this.env.getDeps().store.saveSession(this.state.session);
  }

  private get target(): NameSet {
    return { name: this.state.session.target, aliases: this.state.session.targetAliases };
  }

  // ── 读者的动作 ──────────────────────────────────────────────────────────

  /** 对话里说一句 / 番外里给由头或自己写下一步。正在写时忽略，返回 false。 */
  send(text: string): boolean {
    const clean = text.trim();
    if (!clean || this.running) return false;
    const mode = this.state.session.mode;
    const kind: TurnKind = mode === 'chat' ? 'say' : this.turns.length > 0 ? 'custom' : 'premise';
    return this.push(kind, clean);
  }

  /** 对话：请对方先开口。只在还没人说话时有用。 */
  open(): boolean {
    if (this.running || this.state.session.mode !== 'chat' || this.turns.length > 0) return false;
    return this.push('open', '');
  }

  /** 番外：点了一张行动卡（edited = 读者改过的文字）。 */
  pickCard(card: ActionCard, edited?: string): boolean {
    if (this.running || this.state.session.mode !== 'story') return false;
    const text = edited?.trim() || cardToStep(card);
    if (!text) return false;
    return this.push(edited?.trim() ? 'custom' : 'card', text);
  }

  private push(kind: TurnKind, text: string): boolean {
    const now = (this.env.now ?? Date.now)();
    const pos = this.env.getPos();
    const mode = this.state.session.mode;
    const user: RoleplayTurn = { id: newRoleplayId('u', now), role: 'user', kind, text, status: 'done', createdAt: now, pos };
    const answer: RoleplayTurn = {
      id: newRoleplayId('a', now), role: 'assistant', kind: mode === 'chat' ? 'reply' : 'prose', text: '', status: 'streaming', createdAt: now, pos,
    };
    this.setTurns([...this.turns, user, answer]);
    this.persist(); // 读者的话先落盘：中途被杀，重开也知道说过什么
    void this.execute(answer.id);
    return true;
  }

  /** 最后一轮没写成（出错 / 被停下）：用同一句话再写一次。 */
  retry(): boolean {
    const last = this.turns[this.turns.length - 1];
    if (this.running || !last || last.role !== 'assistant' || (last.status !== 'error' && last.status !== 'stopped')) return false;
    return this.rewriteLast();
  }

  /** 最后一轮写成了但不满意：丢掉，用同一句话换一个写法。 */
  regenerate(): boolean {
    const last = this.turns[this.turns.length - 1];
    if (this.running || !last || last.role !== 'assistant' || last.status !== 'done') return false;
    return this.rewriteLast();
  }

  private rewriteLast(): boolean {
    const last = this.turns[this.turns.length - 1];
    const before = this.turns[this.turns.length - 2];
    if (!before || before.role !== 'user') return false;
    const pos = this.env.getPos();
    const { errorText: _e, needsSettings: _n, summary: _s, cards: _c, cardsFailed: _f, cutOff: _o, whole: _w, ...rest } = last;
    this.setTurns([...this.turns.slice(0, -1), { ...rest, text: '', status: 'streaming', pos }]);
    void this.execute(last.id);
    return true;
  }

  /** 行动卡没出成：重出一次。 */
  remakeCards(): boolean {
    const last = this.turns[this.turns.length - 1];
    if (this.running || this.state.cardsBusy) return false;
    if (!last || last.role !== 'assistant' || last.status !== 'done' || this.state.session.mode !== 'story') return false;
    void this.makeCards(last.id);
    return true;
  }

  stop(): void {
    this.abort?.abort();
  }

  setQuality(quality: RoleplayQuality): void {
    if (this.state.session.quality === quality) return;
    this.set({ session: { ...this.state.session, quality } });
    if (this.turns.length > 0) this.persist();
  }

  // ── 生成 ────────────────────────────────────────────────────────────────

  private scope(pos: ReadPos) {
    return {
      book: this.env.book,
      chapters: this.env.chapters,
      pos,
      target: this.target,
      persona: this.state.session.persona,
      codexNotesFor: this.env.codexNotesFor,
    };
  }

  private async execute(answerId: string): Promise<void> {
    this.running = true;
    const ctrl = new AbortController();
    this.abort = ctrl;
    this.set({ busy: true, stage: null, cardsBusy: false, waitingWhole: false });

    const idx = this.turns.findIndex((t) => t.id === answerId);
    const answer = this.turns[idx];
    const request = this.turns.slice(0, idx);
    const session = this.state.session;

    let buffered = '';
    let shown = '';
    let timer: ReturnType<typeof setTimeout> | null = null;
    const flush = () => {
      timer = null;
      if (buffered === shown) return;
      shown = buffered;
      this.patchTurn(answerId, { text: shown });
    };
    let ok = false;
    try {
      const res = await runTurn(this.env.getDeps(), {
        ...this.scope(answer.pos),
        session: { mode: session.mode, scene: session.scene, quality: session.quality },
        turns: request,
        signal: ctrl.signal,
        onStage: (stage) => {
          if (!ctrl.signal.aborted) this.set({ stage });
        },
        onDelta: (delta) => {
          if (ctrl.signal.aborted) return;
          buffered += delta;
          if (!timer) timer = setTimeout(flush, this.env.flushMs ?? 40);
        },
        onWhole: () => {
          if (!ctrl.signal.aborted) this.set({ waitingWhole: true });
        },
      });
      if (timer) clearTimeout(timer);
      if (ctrl.signal.aborted) {
        this.patchTurn(answerId, { text: buffered, status: 'stopped' });
      } else {
        this.lastCtx = res.ctx;
        const change: Partial<RoleplayTurn> = { text: res.text, status: 'done' };
        if (res.cutOff) change.cutOff = true;
        if (res.whole) change.whole = true;
        this.patchTurn(answerId, change);
        ok = true;
      }
    } catch (e) {
      if (timer) clearTimeout(timer);
      const cancelled = ctrl.signal.aborted || (e instanceof AiError && e.kind === 'cancelled');
      if (cancelled) {
        this.patchTurn(answerId, { text: buffered, status: 'stopped' });
      } else {
        // 已经写出来的半截留着，读者不至于眼看着字消失。
        this.patchTurn(answerId, {
          text: buffered,
          status: 'error',
          errorText: roleplayErrorText(e),
          needsSettings: aiErrorNeedsSettings(e) || undefined,
        });
      }
    } finally {
      this.running = false;
      if (this.abort === ctrl) this.abort = null;
      this.set({ busy: false, stage: null, waitingWhole: false });
      this.persist();
    }
    if (ok && session.mode === 'story' && !this.disposed) await this.makeCards(answerId);
  }

  private async makeCards(answerId: string): Promise<void> {
    const idx = this.turns.findIndex((t) => t.id === answerId);
    if (idx < 0) return;
    const ctrl = new AbortController();
    this.abort = ctrl;
    this.set({ cardsBusy: true, stage: { kind: 'cards' } });
    try {
      const deps = this.env.getDeps();
      const ctx = this.lastCtx ?? (await prepareContext(deps, { ...this.scope(this.turns[idx].pos), signal: ctrl.signal }));
      this.lastCtx = ctx;
      const res = await runCards(deps, { ctx, turns: this.turns.slice(0, idx + 1), signal: ctrl.signal });
      if (ctrl.signal.aborted) return;
      const change: Partial<RoleplayTurn> = res.cards.length ? { cards: res.cards, cardsFailed: undefined } : { cardsFailed: true };
      if (res.summary) change.summary = res.summary;
      this.patchTurn(answerId, change);
    } catch {
      if (!ctrl.signal.aborted) this.patchTurn(answerId, { cardsFailed: true });
    } finally {
      if (this.abort === ctrl) this.abort = null;
      this.set({ cardsBusy: false, stage: null });
      this.persist();
    }
  }
}

/** 新开一档（还没落盘；发出第一轮时才存）。 */
export function newSession(p: {
  bookId: string;
  mode: RoleplaySession['mode'];
  target: NameSet;
  persona: RoleplaySession['persona'];
  scene?: string;
  quality: RoleplayQuality;
  now?: number;
}): RoleplaySession {
  const now = p.now ?? Date.now();
  const session: RoleplaySession = {
    id: newRoleplayId('s', now),
    bookId: p.bookId,
    mode: p.mode,
    target: p.target.name.trim(),
    targetAliases: (p.target.aliases ?? []).filter((a) => a.trim().length > 0),
    persona: p.persona,
    quality: p.quality,
    createdAt: now,
    updatedAt: now,
    turns: [],
  };
  if (p.scene?.trim()) session.scene = p.scene.trim();
  return session;
}
