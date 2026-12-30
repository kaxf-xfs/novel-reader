/**
 * 入戏：一个存档的状态机（纯逻辑，不依赖 React，可测）。
 *
 * 界面只订阅它：存档、正在写的那一轮、进度阶段都住在这里。它管：
 * 追加一轮 → 出字（合并成每 40ms 一次通知，不让每个字都触发重渲染）→ 终态 → 落盘 →
 *（番外）出行动卡。出错、被停下的那一轮留着已经写出来的字，可以重来。
 *
 * 存档钉着自己的时间点（session.at）和用的那两份小传（session.dossiers）：每一轮都按它们取材，
 * 不看屏幕翻到哪。读者读远了再回来接着聊，对方还是当时的那个人；要让 TA 知道后来的事，
 * 得读者自己点（advanceTo）。提示词升级后想换一份新小传，也是读者自己点（rebuildDossier）。
 * 每一轮仍然记下产生时的时间点（turn.pos）：请求里只带不晚于存档时间点的前文（turnsWithin）。
 *
 * 写正文和出卡是两件各自能取消的事：出卡的时候读者又发了一轮 / 点了重写，先把出卡停掉；
 * 晚回来的出卡结果要核对「还是不是给这一段出的」才落下，不然会把旧卡贴到新写的正文上。
 */

import { AiError } from '../ai/client';
import { aiErrorNeedsSettings, aiErrorText } from '../ai/errorText';
import type { BookRecord, ChapterRecord } from '../import/repository';
import type { NameSet } from './passages';
import { clampPos, comparePos, posLE, samePos, type ReadPos } from './position';
import { cardToStep, type PromptContext } from './prompts';
import { joinContinuation, prepareContext, runCards, runTurn, type PreparedContext, type RoleplayDeps } from './run';
import { newRoleplayId } from './store';
import {
  RoleplayError, type ActionCard, type RoleplayQuality, type RoleplaySession, type RoleplayStage, type RoleplayTurn, type TurnKind,
} from './types';

export interface ControllerEnv {
  /** 每次用的时候现取：读者中途改了 AI 配置也能跟上。 */
  getDeps: () => RoleplayDeps;
  book: BookRecord;
  chapters: ChapterRecord[];
  /**
   * 读到过的最远的位置。存档的时间点本来就不会超过它（新开时限制了）；这里再拦一道——
   * 万一存档文件里的时间点坏了、比读到的还靠后，按它夹回来，没读过的内容不进请求。
   */
  getLimit?: () => ReadPos | null | undefined;
  /**
   * 图鉴里记的这个人的事，只给到 pos（这场戏的时间点）为止的。
   * wholeChapter：pos 正好是那一章的最后一段，那一章算整章读完（见 codexCutoff）。
   */
  codexNotesFor?: (name: string, pos: ReadPos, wholeChapter?: boolean) => string | undefined;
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
  /** 正在备小传（读者点了重立 / 把时间点往后挪了），不是在写某一轮。这时 busy 也是 true。 */
  preparing: boolean;
  /**
   * 「换一个写法」没成、原来那一轮已经放回去了：给读者看的一句话（为什么没成）。
   * 下一次发出任何一轮时清掉。
   */
  notice: string | null;
}

/** 入戏自己的出错文案；模型侧的错误仍然只走 errorText.ts。 */
export function roleplayErrorText(e: unknown): string {
  if (e instanceof RoleplayError) {
    switch (e.kind) {
      case 'not-found':
        return `${e.message}。往后读到这个人出场，再来找 TA。`;
      case 'empty':
        return '这一轮没有写出东西，再试一次看看。';
      case 'dossier-failed':
        return `${e.message}，再试一次看看。`;
      default:
        return '还没有读到正文，先读一点再来。';
    }
  }
  return aiErrorText(e);
}

/**
 * 请求里能带的前文：只带不晚于这场戏时间点的。
 *
 * 一句读者的话和跟着它的回应算一组，组里有一条晚于时间点就整组不带——「你一句、TA 一句」不拆开。
 * 最后一组（读者刚发的那句）一定带。新存档的每一轮都不晚于时间点，这里什么都不筛；筛掉的只会是
 * 老版本留下的档：在后面的章节聊过，又翻回前面接着聊，前文里就混着对方那时还不该知道的话。纯函数。
 */
export function turnsWithin(turns: RoleplayTurn[], at: ReadPos): RoleplayTurn[] {
  const groups: RoleplayTurn[][] = [];
  for (const t of turns) {
    if (t.role === 'user' || groups.length === 0) groups.push([t]);
    else groups[groups.length - 1].push(t);
  }
  return groups.flatMap((g, i) => (i === groups.length - 1 || g.every((t) => posLE(t.pos, at)) ? g : []));
}

/** 写的途中锁了屏 / 切去别的 App，回来时连接已经断了。 */
export const INTERRUPTED_TEXT = '锁屏或切到别的 App 时连接断了。已经写出来的留着，可以接着写。';

export class RoleplayController {
  private state: ControllerState;
  private listeners = new Set<(s: ControllerState) => void>();
  private turnAbort: AbortController | null = null;
  private cardsAbort: AbortController | null = null;
  /** 出卡的世代号：每开一次出卡、每发出一轮都加一；晚回来的结果对不上号就作废。 */
  private cardsGen = 0;
  /** 正在给哪一轮出卡。 */
  private cardsFor: string | null = null;
  private running = false;
  private disposed = false;
  /** 最近一轮备好的底子：出卡时接着用，不用再备一次。 */
  private lastCtx: PromptContext | null = null;
  /** 这一轮写的途中 App 去过后台（锁屏 / 切走）：断了的话换一句说明。 */
  private wentBackground = false;

  constructor(
    private readonly env: ControllerEnv,
    session: RoleplaySession,
  ) {
    this.state = { session, busy: false, stage: null, cardsBusy: false, waitingWhole: false, preparing: false, notice: null };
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
    this.stop();
    this.listeners.clear();
  }

  private set(patch: Partial<ControllerState>): void {
    this.state = { ...this.state, ...patch };
    if (this.disposed) return;
    for (const fn of [...this.listeners]) {
      try {
        fn(this.state);
      } catch {
        // 界面那头抛了也不能把状态机卡死。
      }
    }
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
    try {
      void this.env.getDeps().store.saveSession(this.state.session);
    } catch {
      // 存不了不挡路。
    }
  }

  private get target(): NameSet {
    return { name: this.state.session.target, aliases: this.state.session.targetAliases };
  }

  /** 这场戏的时间点（书被重新导入、章数变少时夹回最后一章）。 */
  private pos(): ReadPos {
    const count = this.env.chapters.length;
    const at = clampPos(this.state.session.at, count);
    const limit = this.env.getLimit?.();
    return limit && comparePos(at, limit) > 0 ? clampPos(limit, count) : at;
  }

  /**
   * 这一轮实际用的小传记到存档上：之后一直用这两份。
   * 顶着用的（该重立、没立成，见 EnsuredDossier.fallback）不记：记了就被当成这一档的小传、再也不判过期，
   * 一次断网会把一份过期的锁死。不记的话下一轮照旧按节流重试，立成了那一轮再钉。
   */
  private notePins(ctx: PreparedContext): void {
    const session = this.state.session;
    const before = session.dossiers ?? {};
    const target = (!ctx.fallback?.target && ctx.target.id) || before.target;
    // 读者代入的人的小传这次没备成（null）：原来钉着的留着。
    const persona = session.persona.kind === 'book' ? (!ctx.fallback?.persona && ctx.personaDossier?.id) || before.persona : undefined;
    if (target === before.target && persona === before.persona) return;
    const dossiers = { ...(target ? { target } : {}), ...(persona ? { persona } : {}) };
    this.set({ session: { ...session, dossiers } });
  }

  /** 读者又动了：在途的出卡作废。 */
  private cancelCards(): void {
    this.cardsGen += 1;
    this.cardsAbort?.abort();
    this.cardsAbort = null;
    this.cardsFor = null;
    if (this.state.cardsBusy) this.set({ cardsBusy: false, ...(this.state.stage?.kind === 'cards' ? { stage: null } : {}) });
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

  private answerTurn(pos: ReadPos, now: number): RoleplayTurn {
    return {
      id: newRoleplayId('a', now),
      role: 'assistant',
      kind: this.state.session.mode === 'chat' ? 'reply' : 'prose',
      text: '',
      status: 'streaming',
      createdAt: now,
      pos,
    };
  }

  private push(kind: TurnKind, text: string): boolean {
    this.cancelCards();
    const now = (this.env.now ?? Date.now)();
    const pos = this.pos();
    const user: RoleplayTurn = { id: newRoleplayId('u', now), role: 'user', kind, text, status: 'done', createdAt: now, pos };
    const answer = this.answerTurn(pos, now);
    this.setTurns([...this.turns, user, answer]);
    this.persist(); // 读者的话先落盘：中途被杀，重开也知道说过什么
    void this.execute(answer.id, null);
    return true;
  }

  /**
   * 最后一轮没写成：用同一句话再写一次。
   * 没写成有三种样子：出错、被停下、或者干脆只剩读者那句话（还没出字就被停下 / App 被杀，
   * 空的占位没有存下来）——第三种在这里补一个占位接着写，不再追加一句读者的话。
   */
  retry(): boolean {
    const last = this.turns[this.turns.length - 1];
    if (this.running || !last) return false;
    if (last.role === 'user') {
      this.cancelCards();
      const now = (this.env.now ?? Date.now)();
      const answer = this.answerTurn(this.pos(), now);
      this.setTurns([...this.turns, answer]);
      void this.execute(answer.id, null);
      return true;
    }
    if (last.status !== 'error' && last.status !== 'stopped') return false;
    // 已经写出半截的：从头重写要是一个字没写出来就断了，把半截放回去，不能让它丢了
    return this.rewriteLast(!!last.text.trim());
  }

  /**
   * 最后一轮写到一半断了（出错 / 被停下，但已经有字）：带着已经写出来的字，让模型从断开处接着写。
   * 写出来的字一个不丢；接着写又断了，也只是又多了一截。
   */
  resume(): boolean {
    const last = this.turns[this.turns.length - 1];
    const before = this.turns[this.turns.length - 2];
    if (this.running || !last || last.role !== 'assistant' || !before || before.role !== 'user') return false;
    if ((last.status !== 'error' && last.status !== 'stopped') || !last.text.trim()) return false;
    this.cancelCards();
    // 当初替对方算的账（weigh）留着：接着写不重算，正文照旧看它，写成后下一段算账也还带它。
    const { errorText: _e, needsSettings: _n, summary: _s, cards: _c, cardsFailed: _f, cutOff: _o, whole: _w, ...rest } = last;
    this.setTurns([...this.turns.slice(0, -1), { ...rest, status: 'streaming', pos: this.pos() }]);
    void this.execute(last.id, null, last.text);
    return true;
  }

  /** 能不能「接着写」（给界面决定显示哪个按钮）。 */
  canResume(): boolean {
    const last = this.turns[this.turns.length - 1];
    const before = this.turns[this.turns.length - 2];
    return (
      !this.running && !!last && last.role === 'assistant' && before?.role === 'user' && (last.status === 'error' || last.status === 'stopped') && !!last.text.trim()
    );
  }

  /** App 去了后台（锁屏 / 切走）。正在写的话记一笔：之后断了，告诉读者是这个原因。 */
  noteBackground(): void {
    if (this.running) this.wentBackground = true;
  }

  /** 最后一轮写成了但不满意：用同一句话换一个写法。没换成的话，原来那一轮还在。 */
  regenerate(): boolean {
    const last = this.turns[this.turns.length - 1];
    if (this.running || !last || last.role !== 'assistant' || last.status !== 'done') return false;
    return this.rewriteLast(true);
  }

  private rewriteLast(keepOld: boolean): boolean {
    const last = this.turns[this.turns.length - 1];
    const before = this.turns[this.turns.length - 2];
    if (!before || before.role !== 'user') return false;
    this.cancelCards();
    // 账（weigh）跟梗概、卡一样撤掉：重写要重算一份。没写成放回旧稿时，旧账跟着旧稿（backup）回来。
    const { errorText: _e, needsSettings: _n, summary: _s, cards: _c, cardsFailed: _f, cutOff: _o, whole: _w, weigh: _g, ...rest } = last;
    this.setTurns([...this.turns.slice(0, -1), { ...rest, text: '', status: 'streaming', pos: this.pos() }]);
    void this.execute(last.id, keepOld ? last : null);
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

  /** 停下：正在写的一轮和正在出的卡都停。 */
  stop(): void {
    this.turnAbort?.abort();
    const pending = this.cardsFor;
    this.cancelCards();
    // 出卡被读者停下：记成「没出成」，界面才有地方让他重出。
    if (pending && !this.disposed && this.turns.some((t) => t.id === pending && !t.cards?.length)) {
      this.patchTurn(pending, { cardsFailed: true });
      this.persist();
    }
  }

  setQuality(quality: RoleplayQuality): void {
    if (this.state.session.quality === quality) return;
    this.set({ session: { ...this.state.session, quality } });
    if (this.turns.length > 0) this.persist();
  }

  dismissNotice(): void {
    if (this.state.notice) this.set({ notice: null });
  }

  /**
   * 重立小传：按这场戏的时间点给两个人各重立一份，立好之后这一档就用新的。
   * 提示词升级后老存档还停在旧小传上，或者读者觉得这份小传不对，用它。正在写时忽略，返回 false。
   */
  rebuildDossier(): boolean {
    if (this.running || this.state.cardsBusy) return false;
    void this.prepare({ force: true, done: '小传重立好了，这一档之后都用新的。', failed: '小传没重立成，还用原来那份' });
    return true;
  }

  /**
   * 让对方知道后来的事：把这场戏的时间点往后挪到 pos，按新位置备小传（那里有现成的就用，没有就立）。
   * 只能往后挪；没挪成（出错 / 被停下）就退回原来的时间点和小传。正在写时忽略，返回 false。
   */
  advanceTo(pos: ReadPos): boolean {
    if (this.running || this.state.cardsBusy) return false;
    const next = clampPos(pos, this.env.chapters.length);
    if (comparePos(next, this.pos()) <= 0) return false;
    const session = this.state.session;
    const restore = { at: session.at, dossiers: session.dossiers, keptAt: session.keptAt, atEnd: session.atEnd, quiet: session.quiet };
    const { dossiers: _d, keptAt: _k, atEnd: _e, quiet: _q, ...rest } = session;
    this.set({ session: { ...rest, at: next } });
    void this.prepare({
      force: false,
      restore,
      done: '好了，TA 现在知道后来的事了。',
      // 时间点已经挪过去了，后来读到的原文也带上了；只是按新位置的小传没立成，这一份不钉，之后的轮次会再试。
      stale: 'TA 知道后来的事了，但新小传这次没立成：先用旧的加上后来读到的原文顶着，过一会儿接着聊时会自己再试。',
      failed: '没换成，TA 还是原来的样子',
    });
    return true;
  }

  /**
   * 读者被问「要不要让 TA 知道后来的事」，选了不换：记下那时读到的位置（pos），读得更远了才再问。
   * 以前已经选过一次不换、这是第二次：这一档之后不再主动问（quiet）。
   * 只是记一笔，不动时间点和小传。
   */
  declineAdvance(pos: ReadPos): void {
    const kept = clampPos(pos, this.env.chapters.length);
    const old = this.state.session.keptAt;
    if (comparePos(kept, this.pos()) <= 0 || (old && comparePos(kept, old) <= 0)) return;
    this.set({ session: { ...this.state.session, keptAt: kept, ...(old ? { quiet: true as const } : {}) } });
    if (this.turns.length > 0) this.persist();
  }

  // ── 生成 ────────────────────────────────────────────────────────────────

  private scope(pos: ReadPos) {
    const { at, atEnd } = this.state.session;
    const notes = this.env.codexNotesFor;
    return {
      book: this.env.book,
      chapters: this.env.chapters,
      pos,
      target: this.target,
      persona: this.state.session.persona,
      // 「读完这一章」只对存档自己的时间点成立；被夹过（章数变少、超过最远处）就按没读完算。
      codexNotesFor: notes ? (name: string, p: ReadPos) => notes(name, p, !!atEnd && samePos(p, at)) : undefined,
      pins: this.state.session.dossiers,
    };
  }

  /**
   * 备小传，不写正文（rebuildDossier / advanceTo 共用）。
   * @param restore 没备成时把时间点和小传退回这个样子。
   * @param stale   对方那份小传只是顶着用的（该重立、没立成）时说的话；不给就用 done。
   */
  private async prepare(opts: {
    force: boolean;
    restore?: Pick<RoleplaySession, 'at' | 'dossiers' | 'keptAt' | 'atEnd' | 'quiet'>;
    done: string;
    stale?: string;
    failed: string;
  }): Promise<void> {
    this.running = true;
    this.cancelCards();
    this.lastCtx = null;
    const ctrl = new AbortController();
    this.turnAbort = ctrl;
    let notice: string | null = null;
    const rollback = () => {
      if (!opts.restore) return;
      const { dossiers: _d, keptAt: _k, atEnd: _e, quiet: _q, ...rest } = this.state.session;
      const { at, dossiers, keptAt, atEnd, quiet } = opts.restore;
      this.set({
        session: { ...rest, at, ...(dossiers ? { dossiers } : {}), ...(keptAt ? { keptAt } : {}), ...(atEnd ? { atEnd } : {}), ...(quiet ? { quiet } : {}) },
      });
    };
    try {
      this.set({ busy: true, preparing: true, stage: null, waitingWhole: false, notice: null });
      const ctx = await prepareContext(this.env.getDeps(), {
        ...this.scope(this.pos()),
        force: opts.force,
        signal: ctrl.signal,
        onStage: (stage) => {
          if (!ctrl.signal.aborted) this.set({ stage });
        },
      });
      if (ctrl.signal.aborted) {
        rollback();
      } else {
        this.lastCtx = ctx;
        this.notePins(ctx);
        notice = ctx.fallback && opts.stale ? opts.stale : opts.done;
      }
    } catch (e) {
      rollback();
      const cancelled = ctrl.signal.aborted || (e instanceof AiError && e.kind === 'cancelled');
      if (!cancelled) notice = `${opts.failed}：${roleplayErrorText(e)}`;
    } finally {
      this.running = false;
      if (this.turnAbort === ctrl) this.turnAbort = null;
      this.set({ busy: false, preparing: false, stage: null, notice });
      // 还没说过话的新档不落盘（和别处一样：发出第一轮时才存）
      if (this.turns.length > 0) this.persist();
    }
  }

  /**
   * @param backup  「换一个写法」时原来写成的那一轮：新的没写出一个字就失败 / 被停下，就把它放回去。
   * @param partial 「接着写」时已经写出来的半截：新写的接在它后面，断了也不丢它。
   */
  private async execute(answerId: string, backup: RoleplayTurn | null, partial = ''): Promise<void> {
    this.running = true;
    this.wentBackground = false;
    const ctrl = new AbortController();
    this.turnAbort = ctrl;
    let ok = false;
    /** 这一次新写出来的（接着写时不含半截）。 */
    let fresh = '';
    /** 屏幕上这一轮该有的全文：半截 + 新写的。 */
    const full = () => (partial ? joinContinuation(partial, fresh) : fresh);
    let buffered = partial;
    let shown = partial;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const session = this.state.session;
    /** 没写成时的收尾：有旧稿且新稿一个字没有 → 放回旧稿并说明；否则把这一轮标成停下 / 出错。 */
    const fail = (status: 'stopped' | 'error', e?: unknown) => {
      if (backup && !buffered.trim()) {
        this.setTurns(this.turns.map((t) => (t.id === answerId ? backup : t)));
        const kept = backup.status === 'done' ? '原来那一版还在。' : '上次写出来的还在，可以接着写。';
        this.set({ notice: status === 'error' ? `${backup.status === 'done' ? '没换成' : '重写没成'}：${roleplayErrorText(e)}${kept}` : null });
        return;
      }
      const change: Partial<RoleplayTurn> = { text: buffered, status };
      if (status === 'error') {
        const cutByBackground = this.wentBackground && e instanceof AiError && (e.kind === 'network' || e.kind === 'timeout');
        change.errorText = cutByBackground ? INTERRUPTED_TEXT : roleplayErrorText(e);
        change.needsSettings = aiErrorNeedsSettings(e) || undefined;
      }
      this.patchTurn(answerId, change);
    };
    try {
      this.set({ busy: true, stage: null, waitingWhole: false, notice: null });
      const idx = this.turns.findIndex((t) => t.id === answerId);
      const pos = this.pos();
      const request = turnsWithin(this.turns.slice(0, idx), pos);
      const flush = () => {
        timer = null;
        if (buffered === shown) return;
        shown = buffered;
        this.patchTurn(answerId, { text: shown });
      };
      const res = await runTurn(this.env.getDeps(), {
        ...this.scope(pos),
        session: { mode: session.mode, scene: session.scene, quality: session.quality },
        turns: request,
        signal: ctrl.signal,
        partial: partial || undefined,
        // 接着写：沿用这一轮当初那份账（resume 没把它撤掉）。旧存档没有就是 undefined，照旧。
        weighPrior: partial ? this.turns[idx]?.weigh : undefined,
        // 账一算出来就记到这一轮上：正文断了（锁屏断线）也留得住，接着写、下一段算账都靠它。
        onWeigh: (weigh) => {
          if (!ctrl.signal.aborted) this.patchTurn(answerId, { weigh });
        },
        onStage: (stage) => {
          if (!ctrl.signal.aborted) this.set({ stage });
        },
        onDelta: (delta) => {
          if (ctrl.signal.aborted) return;
          fresh += delta;
          buffered = full();
          if (!timer) timer = setTimeout(flush, this.env.flushMs ?? 40);
        },
        onWhole: () => {
          if (!ctrl.signal.aborted) this.set({ waitingWhole: true });
        },
      });
      if (timer) clearTimeout(timer);
      if (ctrl.signal.aborted) {
        fail('stopped');
      } else {
        this.lastCtx = res.ctx;
        this.notePins(res.ctx);
        const change: Partial<RoleplayTurn> = { text: partial ? joinContinuation(partial, res.text) : res.text, status: 'done' };
        if (res.cutOff) change.cutOff = true;
        if (res.whole) change.whole = true;
        if (res.weigh) change.weigh = res.weigh;
        this.patchTurn(answerId, change);
        ok = true;
      }
    } catch (e) {
      if (timer) clearTimeout(timer);
      const cancelled = ctrl.signal.aborted || (e instanceof AiError && e.kind === 'cancelled');
      // 已经写出来的半截留着，读者不至于眼看着字消失。
      fail(cancelled ? 'stopped' : 'error', e);
    } finally {
      this.running = false;
      if (this.turnAbort === ctrl) this.turnAbort = null;
      // 番外写成了接着出卡：「写完」和「开始出卡」放在同一次通知里。分两次的话，中间那一下
      // 看起来什么都没在做，后台登记表（liveSessions）会把已经没人看的状态机提前拿掉、keep-awake 也会关掉。
      const cardsNext = ok && session.mode === 'story' && !this.disposed;
      this.set({ busy: false, stage: cardsNext ? { kind: 'cards' } : null, waitingWhole: false, ...(cardsNext ? { cardsBusy: true } : {}) });
      this.persist();
    }
    if (ok && session.mode === 'story' && !this.disposed) await this.makeCards(answerId);
  }

  private async makeCards(answerId: string): Promise<void> {
    const turn = this.turns.find((t) => t.id === answerId);
    if (!turn) {
      if (this.state.cardsBusy) this.set({ cardsBusy: false, stage: null });
      return;
    }
    const gen = (this.cardsGen += 1);
    const ctrl = new AbortController();
    this.cardsAbort = ctrl;
    this.cardsFor = answerId;
    const text = turn.text;
    /** 还是不是给这一段出的：没被作废、这一轮还在、正文没变。 */
    const current = () => {
      if (gen !== this.cardsGen || ctrl.signal.aborted) return false;
      const now = this.turns.find((t) => t.id === answerId);
      return !!now && now.status === 'done' && now.text === text;
    };
    this.set({ cardsBusy: true, stage: { kind: 'cards' } });
    try {
      const deps = this.env.getDeps();
      const pos = this.pos();
      const ctx = this.lastCtx ?? (await prepareContext(deps, { ...this.scope(pos), signal: ctrl.signal }));
      this.lastCtx = ctx;
      const idx = this.turns.findIndex((t) => t.id === answerId);
      const res = await runCards(deps, { ctx, turns: turnsWithin(this.turns.slice(0, idx + 1), pos), signal: ctrl.signal });
      if (!current()) return;
      const change: Partial<RoleplayTurn> = res.cards.length ? { cards: res.cards, cardsFailed: undefined } : { cardsFailed: true };
      if (res.summary) change.summary = res.summary;
      this.patchTurn(answerId, change);
    } catch {
      if (current()) this.patchTurn(answerId, { cardsFailed: true });
    } finally {
      // 只收自己的尾：已经被新的一轮作废了，就别去动人家的进度。
      if (gen === this.cardsGen) {
        if (this.cardsAbort === ctrl) this.cardsAbort = null;
        this.cardsFor = null;
        this.set({ cardsBusy: false, ...(this.running ? {} : { stage: null }) });
        this.persist();
      }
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
  /** 这场戏的时间点：对方只知道书里到这里为止的事。 */
  at: ReadPos;
  /** 时间点正好是那一章的最后一段（挑的是「读完这一章的时候」）。 */
  atEnd?: boolean;
  /** 读者故意挑了比眼下早的时间点：这一档不主动问要不要挪。 */
  quiet?: boolean;
  now?: number;
}): RoleplaySession {
  const now = p.now ?? Date.now();
  const session: RoleplaySession = {
    id: newRoleplayId('s', now),
    bookId: p.bookId,
    mode: p.mode,
    target: p.target.name.trim(),
    targetAliases: (p.target.aliases ?? []).map((a) => a.trim()).filter((a) => a.length > 0),
    persona: { ...p.persona, name: p.persona.name.trim() },
    quality: p.quality,
    createdAt: now,
    updatedAt: now,
    turns: [],
    at: { chapterIdx: p.at.chapterIdx, blockIdx: p.at.blockIdx },
  };
  if (p.scene?.trim()) session.scene = p.scene.trim();
  if (p.atEnd) session.atEnd = true;
  if (p.quiet) session.quiet = true;
  return session;
}
