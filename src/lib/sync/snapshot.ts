/**
 * 数据同步：把手机上的读书数据装成一份快照（一个 JSON 对象），推给电脑做审计 / 迭代用。
 *
 * 装什么：设置（阅读设置、AI 设置、写作电脑地址）、每本书的进度 / 读到过的最远位置 / 书签 /
 * 读书时长、图鉴、章小结和弧小结、问书对话、入戏存档和人物小传。
 * 不装什么：书的正文（books/*.txt，太大）、任何密钥。
 *
 * 密钥有三道闸：
 *  1. AI 设置按白名单挑字段，apiKey 根本不抄过去（只留一个 hasApiKey）；
 *  2. 全部装好之后，名字像密钥的字段（apiKey / token / secret / password / authorization）整个删掉；
 *  3. 所有字符串里，只要出现了 AI 设置里那串 key 的原文，就换成 ***（防它被带进报错详情之类的地方）。
 *
 * 哪一块读失败了不影响别的：那一块给空，`errors` 里记一句。
 */

import type { AiConfig } from '../ai/config';
import type { ChatStore, ChatTurn } from '../ai/chatThread';
import type { BookRecord, BookRepository, Bookmark, ReadingSession, SummaryRecord } from '../import/repository';
import { getCoverArt } from '../library/coverArt';
import type { Dossier } from '../roleplay/dossier';
import type { ReadPos } from '../roleplay/position';
import type { RoleplayStore } from '../roleplay/store';
import type { RoleplayPrefs, RoleplaySession } from '../roleplay/types';
import type { ReaderSettings } from '../settings/settings';
import type { WriterConfig } from '../writer/config';

export const SNAPSHOT_SCHEMA = 1;

export interface SnapshotAppInfo {
  /** 给人看的一句版本号，例如「1.0.0 · OTA 2026-12-30 03:12」。 */
  version: string;
  platform: string;
  osVersion: string;
  /** 正在跑的 OTA 更新编号（内置包没有）。 */
  updateId: string | null;
  /** 这个 OTA 更新是什么时候发的（Unix ms）。 */
  updateCreatedAt: number | null;
  runtimeVersion: string | null;
}

export interface SnapshotSources {
  repo: Pick<BookRepository, 'listBooks' | 'getChapters' | 'getProgress' | 'listBookmarks' | 'listSessions' | 'listSummaries' | 'getCodex'>;
  chatStore: Pick<ChatStore, 'load'>;
  roleplayStore: Pick<RoleplayStore, 'listSessions' | 'loadSession' | 'loadDossiers' | 'loadFurthest' | 'loadPrefs'>;
  readSettings: () => Promise<ReaderSettings>;
  readAiConfig: () => Promise<AiConfig>;
  readWriterConfig: () => Promise<WriterConfig>;
  app: SnapshotAppInfo;
  /** 每本书有多少章：导入之后不会变，记下来就不用每次把几千行章节目录读一遍。 */
  chapterCountCache?: Map<string, number>;
  /** 手机本地已经下载的封面版本号（书 id → 版本）。不给就都当没有。 */
  localCoverVersions?: () => Promise<ReadonlyMap<string, number>>;
}

export interface SnapshotAiConfig extends Omit<AiConfig, 'apiKey'> {
  /** 手机上填没填 key（key 本身不传）。 */
  hasApiKey: boolean;
}

export interface SnapshotConfig {
  appVersion: string;
  app: SnapshotAppInfo;
  reader: ReaderSettings | null;
  ai: SnapshotAiConfig | null;
  /** AI 模型名（和 ai.model 相同，单拎出来好找）。 */
  aiModel: string | null;
  autoSummarize: boolean | null;
  writer: { servers: Array<{ label: string; url: string }>; lastGoodUrl: string | null } | null;
  roleplayPrefs: RoleplayPrefs | null;
}

export interface SnapshotBookStats {
  totalMs: number;
  sessionCount: number;
  firstAt: number | null;
  lastAt: number | null;
  /** 按本地日期合计，旧 → 新。 */
  byDay: Array<{ day: string; ms: number }>;
}

export interface SnapshotBook {
  id: string;
  title: string;
  /** 书库里没有作者这一栏，一直是 null（不硬猜）。 */
  author: string | null;
  chapterCount: number | null;
  /** 书名对不对得上内置插画（coverArt.ts）。电脑只给明确是 false 的书排队画封面。 */
  hasBuiltinCover: boolean;
  /** 手机本地已下载的封面版本号；没有就是 null。 */
  coverVersion: number | null;
  meta: Omit<BookRecord, 'id' | 'title'>;
  /** 眼下读到哪。blockIndex = 章内段落序号。 */
  progress: { chapterIndex: number; blockIndex: number; updatedAt: number } | null;
  /** 读到过的最远的位置（只进不退）。 */
  furthest: ReadPos | null;
  bookmarks: Array<Omit<Bookmark, 'bookId'>>;
  stats: SnapshotBookStats;
  codex: { coveredUptoIdx: number; model: string; promptVersion: string; updatedAt: number; json: string } | null;
  /** level 0 = 章小结，1 = 弧小结；先章后弧，各自按 idx 升序。 */
  summaries: Array<Omit<SummaryRecord, 'bookId'>>;
  /** 问书对话，旧 → 新。 */
  chats: ChatTurn[];
  roleplay: {
    /** 每个存档的完整内容（含每一轮）。 */
    sessions: RoleplaySession[];
    /** 这本书立过的人物小传（完整，含立传用的原文小段）。 */
    dossiers: Dossier[];
    /** 入戏偏好（全 App 一份，每本书下面都带着同一份，方便单看一本书）。 */
    prefs: RoleplayPrefs | null;
  };
}

export interface ReaderSnapshot {
  schema: number;
  builtAt: number;
  config: SnapshotConfig;
  totals: { books: number; readingMs: number; summaries: number; chatTurns: number; roleplaySessions: number };
  books: SnapshotBook[];
  /** 哪几块没读出来（正常是空的）。 */
  errors: string[];
}

const SECRET_KEY_RE = /api[-_]?key|secret|password|passwd|authorization|token/i;
/** 比这短的串不当密钥去全文替换（太短会误伤正文）。 */
const MIN_SECRET_LENGTH = 6;
const MASK = '***';

/**
 * 最后一道闸：删掉名字像密钥的字段，并把字符串里出现的密钥原文换成 ***。
 * 返回新对象，不改传进来的。
 */
export function scrubSecrets<T>(value: T, secrets: ReadonlyArray<string> = []): T {
  const needles = secrets.map((s) => s.trim()).filter((s) => s.length >= MIN_SECRET_LENGTH);
  const walk = (v: unknown): unknown => {
    if (typeof v === 'string') {
      let out = v;
      for (const n of needles) if (out.includes(n)) out = out.split(n).join(MASK);
      return out;
    }
    if (Array.isArray(v)) return v.map(walk);
    if (v && typeof v === 'object') {
      const out: Record<string, unknown> = {};
      for (const [k, child] of Object.entries(v as Record<string, unknown>)) {
        // hasApiKey 这种「有没有」的布尔值留着
        if (SECRET_KEY_RE.test(k) && typeof child !== 'boolean') continue;
        out[k] = walk(child);
      }
      return out;
    }
    return v;
  };
  return walk(value) as T;
}

function localDay(ms: number): string {
  const d = new Date(ms);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

export function bookStats(sessions: ReadingSession[]): SnapshotBookStats {
  const byDay = new Map<string, number>();
  let totalMs = 0;
  let firstAt: number | null = null;
  let lastAt: number | null = null;
  for (const s of sessions) {
    totalMs += s.durationMs;
    if (firstAt === null || s.startedAt < firstAt) firstAt = s.startedAt;
    if (lastAt === null || s.startedAt > lastAt) lastAt = s.startedAt;
    const day = localDay(s.startedAt);
    byDay.set(day, (byDay.get(day) ?? 0) + s.durationMs);
  }
  return {
    totalMs,
    sessionCount: sessions.length,
    firstAt,
    lastAt,
    byDay: Array.from(byDay, ([day, ms]) => ({ day, ms })).sort((a, b) => (a.day < b.day ? -1 : a.day > b.day ? 1 : 0)),
  };
}

function withoutBookId<T extends { bookId: string }>(record: T): Omit<T, 'bookId'> {
  const { bookId: _bookId, ...rest } = record;
  return rest;
}

/** 章 / 弧小结没有「全部」的查法，给一个够大的上限。 */
const ALL_IDX = Number.MAX_SAFE_INTEGER;

export async function buildSnapshot(sources: SnapshotSources, now: number = Date.now()): Promise<ReaderSnapshot> {
  const errors: string[] = [];
  const safe = async <T>(label: string, fallback: T, read: () => Promise<T>): Promise<T> => {
    try {
      return await read();
    } catch (e) {
      errors.push(`${label}: ${e instanceof Error ? e.message : String(e)}`.slice(0, 200));
      return fallback;
    }
  };

  const [reader, aiFull, writer, prefs] = await Promise.all([
    safe<ReaderSettings | null>('config.reader', null, sources.readSettings),
    safe<AiConfig | null>('config.ai', null, sources.readAiConfig),
    safe<WriterConfig | null>('config.writer', null, sources.readWriterConfig),
    safe<RoleplayPrefs | null>('config.roleplayPrefs', null, () => sources.roleplayStore.loadPrefs()),
  ]);

  let ai: SnapshotAiConfig | null = null;
  if (aiFull) {
    ai = {
      baseUrl: aiFull.baseUrl,
      model: aiFull.model,
      enabled: aiFull.enabled,
      consentAt: aiFull.consentAt,
      recapEnabled: aiFull.recapEnabled,
      recapGapDays: aiFull.recapGapDays,
      autoSummarize: aiFull.autoSummarize,
      hasApiKey: aiFull.apiKey.length > 0,
    };
  }

  const config: SnapshotConfig = {
    appVersion: sources.app.version,
    app: sources.app,
    reader,
    ai,
    aiModel: ai?.model ?? null,
    autoSummarize: ai?.autoSummarize ?? null,
    writer: writer
      ? {
          servers: writer.servers.map((s) => ({ label: s.label, url: s.url })),
          lastGoodUrl: writer.servers.find((s) => s.id === writer.lastGoodId)?.url ?? null,
        }
      : null,
    roleplayPrefs: prefs,
  };

  // 书库这一块读不出来就整份不推（抛出去）：books 给空数组会把电脑上最新那份盖成空的。
  // 别的块读失败只是少一块，照常推。
  let bookRecords: BookRecord[];
  try {
    bookRecords = await sources.repo.listBooks();
  } catch (e) {
    throw new Error(`书库没读出来：${e instanceof Error ? e.message : String(e)}`);
  }
  const allSessions = await safe<ReadingSession[]>('stats', [], () => sources.repo.listSessions());
  const sessionsByBook = new Map<string, ReadingSession[]>();
  for (const s of allSessions) {
    const list = sessionsByBook.get(s.bookId);
    if (list) list.push(s);
    else sessionsByBook.set(s.bookId, [s]);
  }

  const coverVersions = await safe<ReadonlyMap<string, number>>('covers', new Map(), async () =>
    sources.localCoverVersions ? sources.localCoverVersions() : new Map<string, number>(),
  );

  const books: SnapshotBook[] = [];
  // 一本一本来：书不多，逐本读不会一下子把几十个文件同时打开
  for (const b of bookRecords) {
    const at = (part: string) => `books[${b.id}].${part}`;
    const { id, title, ...meta } = b;

    const cache = sources.chapterCountCache;
    let chapterCount: number | null = cache?.get(id) ?? null;
    if (chapterCount === null) {
      chapterCount = await safe<number | null>(at('chapterCount'), null, async () => (await sources.repo.getChapters(id)).length);
      if (chapterCount !== null && chapterCount > 0) cache?.set(id, chapterCount);
    }

    const progress = await safe(at('progress'), null, () => sources.repo.getProgress(id));
    const furthest = await safe<ReadPos | null>(at('furthest'), null, () => sources.roleplayStore.loadFurthest(id));
    const bookmarks = await safe<Bookmark[]>(at('bookmarks'), [], () => sources.repo.listBookmarks(id));
    const codex = await safe(at('codex'), null, () => sources.repo.getCodex(id));
    const chapterSummaries = await safe<SummaryRecord[]>(at('summaries.0'), [], () => sources.repo.listSummaries(id, 0, ALL_IDX));
    const arcSummaries = await safe<SummaryRecord[]>(at('summaries.1'), [], () => sources.repo.listSummaries(id, 1, ALL_IDX));
    const chats = await safe<ChatTurn[]>(at('chats'), [], () => sources.chatStore.load(id));

    const metas = await safe(at('roleplay.index'), [], () => sources.roleplayStore.listSessions(id));
    const sessions: RoleplaySession[] = [];
    for (const m of metas) {
      const s = await safe<RoleplaySession | null>(at(`roleplay.sessions[${m.id}]`), null, () => sources.roleplayStore.loadSession(id, m.id));
      if (s) sessions.push(s);
    }
    const dossiers = await safe<Dossier[]>(at('roleplay.dossiers'), [], () => sources.roleplayStore.loadDossiers(id));

    books.push({
      id,
      title,
      author: null,
      chapterCount,
      hasBuiltinCover: getCoverArt(title) !== null,
      coverVersion: coverVersions.get(id) ?? null,
      meta,
      progress: progress
        ? { chapterIndex: progress.chapterIndex, blockIndex: progress.charOffset, updatedAt: progress.updatedAt }
        : null,
      furthest,
      bookmarks: bookmarks.map(withoutBookId),
      stats: bookStats(sessionsByBook.get(id) ?? []),
      codex: codex
        ? {
            coveredUptoIdx: codex.coveredUptoIdx,
            model: codex.model,
            promptVersion: codex.promptVersion,
            updatedAt: codex.updatedAt,
            json: codex.json,
          }
        : null,
      summaries: [...chapterSummaries, ...arcSummaries].map(withoutBookId),
      chats,
      roleplay: { sessions, dossiers, prefs },
    });
  }

  const snapshot: ReaderSnapshot = {
    schema: SNAPSHOT_SCHEMA,
    builtAt: now,
    config,
    totals: {
      books: books.length,
      readingMs: allSessions.reduce((sum, s) => sum + s.durationMs, 0),
      summaries: books.reduce((sum, b) => sum + b.summaries.length, 0),
      chatTurns: books.reduce((sum, b) => sum + b.chats.length, 0),
      roleplaySessions: books.reduce((sum, b) => sum + b.roleplay.sessions.length, 0),
    },
    books,
    errors,
  };
  return scrubSecrets(snapshot, aiFull ? [aiFull.apiKey] : []);
}
