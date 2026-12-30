/**
 * 入戏：一轮生成的编排——备好人物小传和「读到这里」，拼请求，出字，（番外）再出行动卡。
 *
 * 防剧透的边界都在下层（passages.ts 只读已读原文，dossier.ts 按阅读位置取小传）；
 * 这里只保证每一步拿的都是同一个 pos。
 *
 * pos 是「这场戏的时间点」：新开时读者定的（默认眼下，也可以往前选），存档钉着它，
 * 不跟着屏幕翻到哪走。存档还钉着自己用的那份小传（pinnedId）：有它就一直用它，不再重立。
 */

import { AiError } from '../ai/client';
import type { AiConfig } from '../ai/config';
import type { FileGateway } from '../import/importBook';
import type { BookRecord, ChapterRecord } from '../import/repository';
import {
  DOSSIER_SOURCE_BUDGET, assembleDossier, dossierMessages, isDossierStale, pickDossier, type Dossier,
} from './dossier';
import { complete, generate, resolveModel } from './engine';
import { chooseExcerpts, formatExcerpts, readChapterBlocksUpTo, scanCharacterRuns, type NameSet, type PassageRun } from './passages';
import { posLE, type ReadPos } from './position';
import {
  cardsMessages, chatMessages, dropTargetCards, parseCards, parseIdeas, premiseIdeasMessages, storyMessages, tidyNoteMessages, weighMessages, type PromptContext,
} from './prompts';
import type { RoleplayStore } from './store';
import { RoleplayError, type ActionCard, type Persona, type RoleplayQuality, type RoleplaySession, type RoleplayStage, type RoleplayTurn } from './types';

export interface RoleplayDeps {
  fs: FileGateway;
  store: RoleplayStore;
  config: AiConfig;
  /** 能边到边读的 fetch（expo/fetch）。 */
  fetchStream?: typeof fetch;
  /** 普通 fetch；默认全局的。 */
  fetchPlain?: typeof fetch;
  now?: () => number;
}

export interface BookScope {
  book: BookRecord;
  chapters: ChapterRecord[];
  /** 这场戏的时间点（读者读到过的某个位置）。这一轮里所有东西都以它为界。 */
  pos: ReadPos;
}

/** 人物小传一律用「精」档立：只立一次、之后每一轮都靠它，值得多想一会儿。 */
export const DOSSIER_QUALITY: RoleplayQuality = 'fine';

/** 「读到这里」带多少字的原文。 */
const RECENT_TAIL_CHARS = 2400;
const FRESH_BUDGET_CHARS = 3600;

export interface EnsureDossierParams extends BookScope {
  who: NameSet;
  focus: NameSet | null;
  /** 图鉴里记的这个人的事（调用方已按阅读进度过滤）。 */
  codexNotes?: string;
  onStage?: (stage: RoleplayStage) => void;
  signal?: AbortSignal;
  /** 测试用：扫原文的时间上限。 */
  scanBudgetMs?: number;
  /** 存档钉着的那一份（编号）。还在、对得上人、不晚于 pos，就用它，不看新不新。 */
  pinnedId?: string;
  /** 读者点了「重立小传」：不管手里有没有，按 pos 重立一份；立不成就报错，不拿旧的顶。 */
  force?: boolean;
}

export interface EnsuredDossier {
  dossier: Dossier;
  /** 立传位置之后、读者当前位置之前，新读到的写到这个人的小段。 */
  fresh: PassageRun[];
  /** 这次是不是新立的（花了一次模型调用）。 */
  built: boolean;
  /**
   * 这一份已经过期、该重立，但重立没成（或刚失败过、还在等下次再试）：先拿它加上新读到的原文顶着。
   * 顶着用的不能往存档上钉——钉了就不再判过期，一次断网会把一份过期的小传锁死。
   */
  fallback?: true;
}

/**
 * 取这个人的小传。
 *  - 存档钉着一份（pinnedId）：就用它。这场戏从头到尾是同一个人，不因为别处又立了新的而换底。
 *  - 没钉：取不晚于 pos 的最近一份；没有、或者它之后到 pos 之间又有不少他的戏，就按 pos 重立。
 *    重立失败而手里有旧的，先用旧的（加上新读到的原文），不让一次失败挡住整场——
 *    这时带上 fallback 标记：只是顶一下，调用方不能把它当成「这一档的小传」钉住，过一阵还要再试。
 *  - force：读者要重立，直接立。
 */
export async function ensureDossier(deps: RoleplayDeps, p: EnsureDossierParams): Promise<EnsuredDossier> {
  const { book, chapters, pos, who, signal } = p;
  const focusName = p.focus?.name ?? '';
  const now = deps.now ?? Date.now;
  const usable = (d: Dossier | null): d is Dossier => !!d && d.name === who.name && d.focus === focusName && posLE(d.at, pos);
  let current: Dossier | null = null;
  let pinned = false;
  if (!p.force) {
    if (p.pinnedId) {
      const d = await deps.store.loadDossier(book.id, p.pinnedId);
      // 钉着的那份晚于时间点（不该发生）就不用：防剧透的门不为它开。
      if (usable(d)) {
        current = d;
        pinned = true;
      }
    }
    if (!current) {
      // 索引里挑中的那份打不开（文件坏了）：换下一份，不拿它卡住。
      let metas = await deps.store.listDossiers(book.id);
      for (let i = 0; i < 4 && !current; i++) {
        const meta = pickDossier(metas, who.name, focusName, pos);
        if (!meta) break;
        const d = await deps.store.loadDossier(book.id, meta.id);
        if (usable(d)) current = d;
        else metas = metas.filter((m) => m.id !== meta.id);
      }
    }
  }
  const posKey = `${book.id}|${who.name}|${focusName}|${pos.chapterIdx}:${pos.blockIdx}`;
  let fresh: PassageRun[] = [];
  if (current) {
    // 「立传之后新读到的」同一个位置只扫一次：不然每说一句话都要把中间的章节重读一遍。
    const freshKey = `${posKey}|${current.at.chapterIdx}:${current.at.blockIdx}`;
    const cached = freshCache.get(freshKey);
    if (cached) {
      fresh = cached;
    } else {
      fresh = (
        await scanCharacterRuns(deps, { book, chapters, pos, target: who, focus: p.focus, after: current.at, budgetMs: p.scanBudgetMs, signal })
      ).runs;
      if (!signal?.aborted) remember(freshCache, freshKey, fresh);
    }
    if (pinned || !isDossierStale(current, pos, fresh)) return { dossier: current, fresh, built: false };
    // 这个位置刚重立失败过：先用旧的，隔一阵再试，不让每一轮都白等一分钟、白花一次钱。
    const failedAt = rebuildFailed.get(posKey);
    if (failedAt !== undefined && now() - failedAt < REBUILD_RETRY_MS) return { dossier: current, fresh, built: false, fallback: true };
  }

  p.onStage?.({ kind: 'dossier', who: who.name, step: 'scan' });
  const scan = await scanCharacterRuns(deps, { book, chapters, pos, target: who, focus: p.focus, budgetMs: p.scanBudgetMs, signal });
  if (signal?.aborted) throw new AiError('cancelled', '已取消');
  if (scan.runs.length === 0) {
    // 扫不到新段落时旧的本来就不算过期，不是顶着用（不带 fallback）。
    if (current) return { dossier: current, fresh, built: false };
    throw new RoleplayError('not-found', `读过的部分里还没有写到${who.name}`);
  }
  let runs = chooseExcerpts(scan.runs, DOSSIER_SOURCE_BUDGET);
  if (runs.length === 0) {
    // 唯一的一段比预算还长（极少见的超长段落）：截开头一截，总比空着手去立传强。
    const first = scan.runs[0];
    runs = [{ ...first, text: first.text.slice(0, DOSSIER_SOURCE_BUDGET) }];
  }

  p.onStage?.({ kind: 'dossier', who: who.name, step: 'write' });
  const model = resolveModel(deps.config, DOSSIER_QUALITY, 'dossier');
  try {
    const res = await complete({
      model,
      messages: dossierMessages({
        bookTitle: book.title,
        name: who.name,
        focusName,
        excerptText: formatExcerpts(runs, chapters),
        codexNotes: p.codexNotes,
      }),
      signal,
      fetchPlain: deps.fetchPlain,
    });
    const built = assembleDossier({
      raw: res.content,
      name: who.name,
      focus: focusName,
      at: pos,
      runs,
      partial: scan.truncated,
      model: model.config.model,
      now: now(),
    });
    if (!built) throw new RoleplayError('dossier-failed', `${who.name}的小传没有立成`);
    await deps.store.putDossier(book.id, built);
    rebuildFailed.delete(posKey);
    return { dossier: built, fresh: [], built: true };
  } catch (e) {
    const cancelled = signal?.aborted || (e instanceof AiError && e.kind === 'cancelled');
    if (current && !cancelled) {
      remember(rebuildFailed, posKey, now());
      return { dossier: current, fresh, built: false, fallback: true };
    }
    throw e;
  }
}

/** 重立失败后隔多久再试。 */
const REBUILD_RETRY_MS = 10 * 60_000;
const CACHE_MAX = 24;
const freshCache = new Map<string, PassageRun[]>();
const rebuildFailed = new Map<string, number>();

function remember<V>(map: Map<string, V>, key: string, value: V): void {
  map.delete(key);
  map.set(key, value);
  while (map.size > CACHE_MAX) {
    const oldest = map.keys().next().value;
    if (oldest === undefined) break;
    map.delete(oldest);
  }
}

/** 清掉进程内的小缓存（测试用）。 */
export function resetRunCaches(): void {
  freshCache.clear();
  rebuildFailed.clear();
}

/** 读者眼下正读着的地方：当前章读过的最后一截原文。 */
export async function readRecentTail(deps: { fs: FileGateway }, scope: BookScope, maxChars = RECENT_TAIL_CHARS): Promise<string> {
  const blocks = await readChapterBlocksUpTo(deps.fs, scope.book, scope.chapters, scope.pos.chapterIdx, scope.pos);
  const kept: string[] = [];
  let used = 0;
  for (let i = blocks.length - 1; i >= 0; i--) {
    if (kept.length > 0 && used + blocks[i].length > maxChars) break;
    kept.unshift(blocks[i]);
    used += blocks[i].length + 1;
  }
  const title = scope.chapters[scope.pos.chapterIdx]?.title;
  const body = kept.join('\n');
  if (!body) return '';
  // 章名本身就是第一段时不重复标。
  return title && !body.startsWith(title) ? `〔${title}〕\n${body}` : body;
}

export interface PrepareParams extends BookScope {
  target: NameSet;
  persona: Persona;
  /** 图鉴里记的这个人的事。pos 是这场戏的时间点：只许给到那时为止的。 */
  codexNotesFor?: (name: string, pos: ReadPos) => string | undefined;
  onStage?: (stage: RoleplayStage) => void;
  signal?: AbortSignal;
  scanBudgetMs?: number;
  /** 存档钉着的两份小传（编号）。 */
  pins?: { target?: string; persona?: string };
  /** 读者点了「重立小传」：两个人都按 pos 重立。 */
  force?: boolean;
}

/** 备好的底子，外加「哪一份小传只是顶着用的」。 */
export interface PreparedContext extends PromptContext {
  /** 重立没成、先拿旧的顶着的那几份（见 EnsuredDossier.fallback）。存档不钉它们。 */
  fallback?: { target?: true; persona?: true };
}

/** 备好这一轮要用的全部底子：对方的小传、读者代入的人的小传（书里的人才有）、读到这里。 */
export async function prepareContext(deps: RoleplayDeps, p: PrepareParams): Promise<PreparedContext> {
  const { book, chapters, pos, target, persona, signal } = p;
  const personaNames: NameSet | null = persona.kind === 'book' ? { name: persona.name, aliases: persona.aliases } : null;
  const targetJob = ensureDossier(deps, {
    book, chapters, pos, who: target, focus: personaNames, codexNotes: p.codexNotesFor?.(target.name, pos), onStage: p.onStage, signal, scanBudgetMs: p.scanBudgetMs,
    pinnedId: p.pins?.target, force: p.force,
  });
  // 读者代入的是书里的人：也给他立一份（番外里要写他；对话里对方得知道面前是谁）。并着立，省等待。
  const personaJob = personaNames
    ? ensureDossier(deps, {
        book, chapters, pos, who: personaNames, focus: target, codexNotes: p.codexNotesFor?.(personaNames.name, pos), onStage: p.onStage, signal, scanBudgetMs: p.scanBudgetMs,
        pinnedId: p.pins?.persona, force: p.force,
      }).catch((e: unknown) => {
        // 他的小传立不成不挡路（对方的小传里本来就写了两人的关系）；但取消、Key 不对这类要照常报。
        if (e instanceof RoleplayError) return null;
        throw e;
      })
    : Promise.resolve(null);
  const [t, pd] = await Promise.all([targetJob, personaJob]);

  let recent = await readRecentTail(deps, { book, chapters, pos });
  if (t.fresh.length) {
    const freshText = formatExcerpts(chooseExcerpts(t.fresh, FRESH_BUDGET_CHARS), chapters);
    if (freshText && !recent.includes(freshText.slice(-80))) {
      recent = `（上面的小传写成之后，读者又读到了这些）\n${freshText}\n\n${recent}`;
    }
  }
  const fallback = { ...(t.fallback ? { target: true as const } : {}), ...(pd?.fallback ? { persona: true as const } : {}) };
  return {
    bookTitle: book.title, chapters, target: t.dossier, persona, personaDossier: pd?.dossier ?? null, recent,
    ...(fallback.target || fallback.persona ? { fallback } : {}),
  };
}

/** 模型偶尔会在开头加个标题、在末尾加一句「未完待续」：去掉。 */
export function cleanOutput(text: string): string {
  let out = text.replace(/\r\n/g, '\n').trim();
  out = out.replace(/^(?:#{1,6}\s*[^\n]*|【[^】\n]{1,20}】|\*\*[^*\n]{1,30}\*\*)\n+/, '');
  out = out.replace(/\n*[（(]\s*(?:未完待续|待续|完)\s*[）)]\s*$/, '');
  return out.trim();
}

export interface RunTurnParams extends PrepareParams {
  session: Pick<RoleplaySession, 'mode' | 'scene' | 'quality'>;
  /** 到这一轮为止的全部轮次；最后一条是读者刚发的。 */
  turns: RoleplayTurn[];
  onDelta: (delta: string) => void;
  /** 这一轮收不到逐字输出、改等整段时通知一声。 */
  onWhole?: () => void;
  /**
   * 接着写：这一轮上次写到一半断了（锁屏、切 App、断网），这是已经写出来的字。
   * 有它时请求里带上这半截，让模型从断开处往下写；返回的 text 只是新接上的部分（可能为空）。
   */
  partial?: string;
  /**
   * 番外：写正文前先替对方把这一下的账算一遍（weighMessages），交给写正文的当底。默认开；
   * 接着写（partial）时不算——半截正文已经定了方向，再算一遍可能和它对不上，改用 weighPrior。false 只给实测对照用。
   */
  weigh?: boolean;
  /**
   * 接着写时：这一轮当初算好的那份账（存档里那一轮的 weigh）。不重算，照样放进正文请求的落笔提醒，
   * 返回里也带着它。只在番外接着写时用；不传（旧存档、当初没算成）就和没有账一样。
   */
  weighPrior?: string;
  /**
   * 新算出一份账就立刻交出来（正文请求还没发）：调用方先记到这一轮上，正文流到一半断了账也不丢。
   * 沿用 weighPrior 时不调；没算出来（失败、对话、关了）也不调。
   */
  onWeigh?: (weigh: string) => void;
}

export interface RunTurnResult {
  text: string;
  /** 写到了长度上限。 */
  cutOff: boolean;
  /** 这次是整段返回的（没能逐字显示）。 */
  whole: boolean;
  ctx: PreparedContext;
  /** 正文照着写的那笔账：这次新算的，或接着写时沿用的 weighPrior（开了 weigh 才有）。 */
  weigh?: string;
}

/** 写一轮：对话里是对方的一次回应，番外里是一段正文。 */
export async function runTurn(deps: RoleplayDeps, p: RunTurnParams): Promise<RunTurnResult> {
  const ctx = await prepareContext(deps, p);
  if (p.signal?.aborted) throw new AiError('cancelled', '已取消');
  const partial = p.partial?.trim() ? p.partial : '';
  p.onStage?.({ kind: 'thinking' });
  let weigh = '';
  if (p.session.mode === 'story' && p.weigh !== false) {
    if (partial) {
      // 接着写：不重算，沿用这一轮当初那份（没有就空着，和以前一样）。
      weigh = p.weighPrior?.trim() ?? '';
    } else {
      weigh = await runWeigh(deps, ctx, p.turns, p.signal);
      if (weigh && !p.signal?.aborted) p.onWeigh?.(weigh);
    }
  }
  // 番外正文用收窄版（12-30 上线）：按两人的关系分——亲近惯了的照平常亲近，只管两人正僵着、拿条件逼对方点头的时候。
  const base = p.session.mode === 'chat' ? chatMessages(ctx, p.turns, p.session.scene) : storyMessages(ctx, p.turns, { weigh, soft: 'narrow' });
  const messages = partial ? [...base, ...continueMessages(partial)] : base;
  const model = resolveModel(deps.config, p.session.quality, p.session.mode);
  let started = false;
  const once = () =>
    generate({
      model,
      messages,
      signal: p.signal,
      fetchStream: deps.fetchStream,
      fetchPlain: deps.fetchPlain,
      onWhole: p.onWhole,
      onDelta: (d) => {
        if (!started) {
          started = true;
          p.onStage?.({ kind: 'writing' });
        }
        p.onDelta(d);
      },
    });
  let res = await once();
  // 12-28 合并轮实测：DeepSeek 偶尔把整段正文写进思考、正式输出一个字也没有（番外第二段约 8%，对话也有）。
  // 一个字都没显示出来时原样再要一次，读者只是多等一会儿；两回都空才报错。接着写的不算（见下）。
  if (!partial && !started && !cleanOutput(res.content).trim() && !p.signal?.aborted) res = await once();
  const text = partial ? res.content.replace(/\r\n/g, '\n') : cleanOutput(res.content);
  // 接着写时模型认为已经写完、什么都没补，不算错：半截就是全部。
  if (!text.trim() && !partial) throw new RoleplayError('empty', '这一轮没有写出内容');
  return { text, cutOff: res.finishReason === 'length', whole: !res.streamed, ctx, ...(weigh ? { weigh } : {}) };
}

/**
 * 算账里引号括着的现成台词去掉，只留盘算：合并轮挑刺看到正文逐字照搬（至少 7 段），对方像照着稿子演。
 * 点词用的短引号（只肯走到「握手」与「拥抱」之间、以「查营」为由）留着——收尾轮挑刺看到连它们一起删了，
 * 算账里剩下「只肯走到与之间」这种缺字。算台词的：跟在冒号逗号后面、跟在「道」「说」这类字后面、
 * 里头带标点、或者长过十个字的。纯函数。
 */
export function stripWeighLines(text: string): string {
  return text
    .replace(/([：:，,]?)(\s*)([“「『"])([^”」』"\n]*)([”」』"])/g, (all: string, lead: string, _sp: string, _o: string, inner: string, _c: string, offset: number, whole: string) => {
      const before = whole.slice(0, offset).trimEnd().slice(-1);
      const spoken = lead !== '' || /[道说問问答骂喝啐笑]/.test(before) || /[，。！？…；,.!?;~～]/.test(inner) || inner.length > 10;
      return spoken ? '' : all;
    })
    .trim();
}

/** 替对方算账：短活，出错就当没有（照平常写），不挡正文。 */
async function runWeigh(deps: RoleplayDeps, ctx: PromptContext, turns: RoleplayTurn[], signal?: AbortSignal): Promise<string> {
  try {
    const res = await complete({ model: resolveModel(deps.config, 'fast', 'weigh'), messages: weighMessages(ctx, turns), signal, fetchPlain: deps.fetchPlain });
    return stripWeighLines(res.content);
  } catch (e) {
    if (signal?.aborted || (e instanceof AiError && e.kind === 'cancelled')) throw e;
    return '';
  }
}

/**
 * 接着写时追加在请求末尾的两条：已经写出来的半截（作为模型自己说过的话），和一句「从断开处接着写」。
 *
 * 注意：这句是这次合并时为「被打断后接着写」新加的，**不属于审过的提示词**（prompts.ts / dossier.ts 没动）。
 * 提示词审稿意见回来后，按审稿的口径再定这句怎么说、放在哪。
 */
export const CONTINUE_NOTE = '（上面这一条写到一半断了。从断开的那个字直接接着往下写：不要重复已经写出来的字，不要另起开头，不要解释。）';

export function continueMessages(partial: string): { role: 'assistant' | 'user'; content: string }[] {
  return [
    { role: 'assistant', content: partial },
    { role: 'user', content: CONTINUE_NOTE },
  ];
}

/**
 * 把接着写出来的部分接到半截后面：去掉模型把半截末尾又抄了一遍的重叠；
 * 断在段落之间就隔一个换行，断在句子中间就直接接上。
 */
export function joinContinuation(partial: string, more: string): string {
  const head = partial.replace(/\s+$/, '');
  let tail = more.replace(/^\s+/, '');
  if (!tail) return head;
  for (let k = Math.min(tail.length, head.length, 80); k >= 4; k--) {
    if (head.endsWith(tail.slice(0, k))) {
      tail = tail.slice(k).replace(/^\s+/, '');
      break;
    }
  }
  if (!tail) return head;
  const atBreak = /\n\s*$/.test(partial) || /^\s*\n/.test(more);
  return head + (atBreak ? '\n' : '') + tail;
}

/** 番外一段写完之后：出行动卡 + 记梗概。失败不抛，返回空（界面给「重出」）。 */
export async function runCards(
  deps: RoleplayDeps,
  p: { ctx: PromptContext; turns: RoleplayTurn[]; signal?: AbortSignal },
): Promise<{ cards: ActionCard[]; summary: string }> {
  const messages = cardsMessages(p.ctx, p.turns);
  let best: { cards: ActionCard[]; summary: string } = { cards: [], summary: '' };
  // 出卡是短活、便宜；偶尔会回来一个空的或坏的，再要一次就好。
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const res = await complete({
        model: resolveModel(deps.config, 'fast', 'cards'),
        messages,
        signal: p.signal,
        fetchPlain: deps.fetchPlain,
        responseFormat: 'json_object',
      });
      const raw = parseCards(res.content);
      const parsed = { ...raw, cards: dropTargetCards(raw.cards, p.ctx.target.name) };
      if (parsed.cards.length > 0) return parsed;
      if (parsed.summary && !best.summary) best = parsed;
    } catch (e) {
      if (p.signal?.aborted || (e instanceof AiError && e.kind === 'cancelled')) throw e;
      // Key 不对、没钱这类再试也没用。
      if (e instanceof AiError && (e.kind === 'auth' || e.kind === 'no-key' || e.kind === 'insufficient-balance')) break;
    }
  }
  return best;
}

export interface TidyNoteParams {
  note: string;
  bookTitle?: string;
  /** 书里已经出场的人名（按阅读进度过滤过的），帮模型认出听错的名字。 */
  names?: string[];
  signal?: AbortSignal;
}

/**
 * 「自己设一个」的设定框里点「整理一下」：修错字、补标点、理顺，交回整理后的设定。
 * 空设定不发请求；回来是空的、或写到长度上限被截断（半截设定会丢事实），都按「没写出东西」报。
 */
export async function tidyPersonaNote(deps: Pick<RoleplayDeps, 'config' | 'fetchPlain'>, p: TidyNoteParams): Promise<string> {
  if (!p.note.trim()) throw new RoleplayError('empty', '设定是空的');
  let res;
  try {
    res = await complete({
      model: resolveModel(deps.config, 'fast', 'tidy'),
      messages: tidyNoteMessages(p),
      signal: p.signal,
      fetchPlain: deps.fetchPlain,
    });
  } catch (e) {
    if (e instanceof AiError && e.kind === 'empty-response') throw new RoleplayError('empty', '没有整理出内容');
    throw e;
  }
  const text = cleanOutput(res.content);
  if (!text || res.finishReason === 'length') throw new RoleplayError('empty', '没有整理出内容');
  return text;
}

/** 帮读者起几个番外的由头。会先备好小传（可能要立传）。 */
export async function runPremiseIdeas(deps: RoleplayDeps, p: PrepareParams): Promise<string[]> {
  const ctx = await prepareContext(deps, p);
  if (p.signal?.aborted) throw new AiError('cancelled', '已取消');
  p.onStage?.({ kind: 'thinking' });
  const res = await complete({
    model: resolveModel(deps.config, 'fast', 'cards'),
    messages: premiseIdeasMessages(ctx),
    signal: p.signal,
    fetchPlain: deps.fetchPlain,
    responseFormat: 'json_object',
  });
  return parseIdeas(res.content);
}
