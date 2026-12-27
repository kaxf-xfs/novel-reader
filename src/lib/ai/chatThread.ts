/**
 * 问书对话的数据模型 + 按书持久化（纯逻辑，可测）。
 *
 * 每本书一条对话线，存成一个小 JSON 文件（走 SettingsGateway，和 ai-config.json 同一套机制，
 * 不动 SQLite 表结构）。sanitizeTurns 是唯一信任边界，永不抛。
 *
 * 防剧透：每条消息记下「提问时正在读第几章」(chapterIdx)。带历史给模型时只带
 * chapterIdx ≤ 当前章的问答——读者往回翻重读时，不会把更靠后的进度下聊过的内容再喂回去。
 */

import type { SettingsGateway } from '../settings/store';
import type { AskHistoryTurn } from './companion';
import { ASK_HISTORY_TURNS } from './companion';

export type ChatTurnKind = 'ask' | 'recap' | 'backfill';
export type ChatTurnStatus = 'done' | 'streaming' | 'error' | 'stopped';

export interface ChatTurn {
  id: string;
  /** notice = 系统提示（例如「已整理完全部已读章节」），不是问答。 */
  role: 'user' | 'assistant' | 'notice';
  kind: ChatTurnKind;
  text: string;
  /** 这条消息产生时读者正在读的章（0-based）。 */
  chapterIdx: number;
  createdAt: number;
  status: ChatTurnStatus;
  /** status==='error' 时给用户看的话（来自 errorText.ts）。 */
  errorText?: string;
  /** 这个错误要去「设置」才能解决。 */
  needsSettings?: boolean;
  /** 出错时的脱敏诊断（状态码、content-type、返回开头），界面收在「详情」里。 */
  errorDetail?: string;
  /** 回答依据是否完整：partial = 只参考了原文检索 + 最近几章的梗概。 */
  coverage?: 'full' | 'partial';
  /** partial 时还有多少章已读内容没整理。 */
  missingChapters?: number;
}

/** 每本书最多保留这么多条消息（超出丢最旧的）。 */
export const MAX_TURNS = 80;

const KINDS: ReadonlySet<string> = new Set(['ask', 'recap', 'backfill']);
const ROLES: ReadonlySet<string> = new Set(['user', 'assistant', 'notice']);
const STATUSES: ReadonlySet<string> = new Set(['done', 'streaming', 'error', 'stopped']);

/** 把磁盘上读到的任意东西收敛成合法的消息数组；坏条目丢弃，不抛。 */
export function sanitizeTurns(raw: unknown): ChatTurn[] {
  if (!Array.isArray(raw)) return [];
  const out: ChatTurn[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const t = item as Record<string, unknown>;
    if (typeof t.id !== 'string' || !t.id || seen.has(t.id)) continue;
    if (typeof t.role !== 'string' || !ROLES.has(t.role)) continue;
    if (typeof t.text !== 'string') continue;
    const kind = typeof t.kind === 'string' && KINDS.has(t.kind) ? (t.kind as ChatTurnKind) : 'ask';
    let status = typeof t.status === 'string' && STATUSES.has(t.status) ? (t.status as ChatTurnStatus) : 'done';
    // 上次退出时还在生成的回答：进程已经没了，不可能再续上，按「已停止」处理。
    if (status === 'streaming') status = 'stopped';
    const turn: ChatTurn = {
      id: t.id,
      role: t.role as ChatTurn['role'],
      kind,
      text: t.text,
      chapterIdx: typeof t.chapterIdx === 'number' && Number.isFinite(t.chapterIdx) ? Math.max(0, Math.floor(t.chapterIdx)) : 0,
      createdAt: typeof t.createdAt === 'number' && Number.isFinite(t.createdAt) ? t.createdAt : 0,
      status,
    };
    if (typeof t.errorText === 'string' && t.errorText) turn.errorText = t.errorText;
    if (t.needsSettings === true) turn.needsSettings = true;
    if (typeof t.errorDetail === 'string' && t.errorDetail) turn.errorDetail = t.errorDetail.slice(0, 1000);
    if (t.coverage === 'full' || t.coverage === 'partial') turn.coverage = t.coverage;
    if (typeof t.missingChapters === 'number' && Number.isFinite(t.missingChapters) && t.missingChapters > 0) {
      turn.missingChapters = Math.floor(t.missingChapters);
    }
    seen.add(turn.id);
    out.push(turn);
  }
  return out.slice(-MAX_TURNS);
}

export interface ChatStore {
  load(bookId: string): Promise<ChatTurn[]>;
  save(bookId: string, turns: ChatTurn[]): Promise<void>;
}

/** bookId → 安全的文件名片段（只留字母数字、下划线、连字符）。 */
export function chatFileName(bookId: string): string {
  const safe = bookId.replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 80) || 'book';
  return `ai-chat-${safe}.json`;
}

/** 用「每本书一个 SettingsGateway」实现 ChatStore。读写失败都吞掉——对话记录丢了不该让问书用不了。 */
export function createGatewayChatStore(gatewayFor: (fileName: string) => SettingsGateway): ChatStore {
  return {
    async load(bookId) {
      try {
        const raw = await gatewayFor(chatFileName(bookId)).read();
        if (!raw) return [];
        return sanitizeTurns(JSON.parse(raw) as unknown);
      } catch {
        return [];
      }
    },
    async save(bookId, turns) {
      try {
        // 生成到一半的回答不落盘成 streaming（见 sanitizeTurns）；空的占位回答直接不存。
        const persistable = sanitizeTurns(turns).filter((t) => !(t.role === 'assistant' && !t.text && t.status !== 'error'));
        await gatewayFor(chatFileName(bookId)).write(JSON.stringify(persistable));
      } catch {
        // 忽略：下次保存会再试。
      }
    },
  };
}

/** 进程内的对话存储（测试、以及文件系统不可用时的兜底）。 */
export class InMemoryChatStore implements ChatStore {
  private byBook = new Map<string, ChatTurn[]>();
  async load(bookId: string): Promise<ChatTurn[]> {
    return sanitizeTurns(this.byBook.get(bookId) ?? []);
  }
  async save(bookId: string, turns: ChatTurn[]): Promise<void> {
    this.byBook.set(bookId, sanitizeTurns(turns));
  }
}

/**
 * 从对话线里取「可以带给模型的最近几轮问答」（旧 → 新）。
 * 只取：问书（kind==='ask'）、回答已完成且非空、且提问时的进度 ≤ 当前章 的成对问答；
 * `beforeTurnId` 之前的才算（重试/新提问时排除掉正在生成的那一对）。
 */
export function historyForRequest(
  turns: ChatTurn[],
  currentChapterIndex: number,
  beforeTurnId?: string,
): AskHistoryTurn[] {
  const end = beforeTurnId ? turns.findIndex((t) => t.id === beforeTurnId) : turns.length;
  const scope = end >= 0 ? turns.slice(0, end) : turns;
  const pairs: AskHistoryTurn[] = [];
  for (let i = 0; i + 1 < scope.length; i++) {
    const q = scope[i];
    const a = scope[i + 1];
    if (q.role !== 'user' || q.kind !== 'ask') continue;
    if (a.role !== 'assistant' || a.kind !== 'ask' || a.status !== 'done' || !a.text.trim()) continue;
    if (q.chapterIdx > currentChapterIndex || a.chapterIdx > currentChapterIndex) continue;
    pairs.push({ question: q.text, answer: a.text });
  }
  return pairs.slice(-ASK_HISTORY_TURNS);
}

let turnSeq = 0;
/** 进程内唯一的消息 id。 */
export function newTurnId(now: number = Date.now()): string {
  turnSeq = (turnSeq + 1) % 1_000_000;
  return `t${now.toString(36)}${turnSeq.toString(36)}${Math.random().toString(36).slice(2, 6)}`;
}
