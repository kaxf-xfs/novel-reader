/**
 * 入戏：存档（纯逻辑，可测）。
 *
 * 和问书对话同一套机制：每样东西一个小 JSON 文件，走 SettingsGateway，不动数据库表。
 *  - rp-index-<书>.json     这本书的存档列表（不带正文，打开「入戏」首页只读它）
 *  - rp-s-<书>-<档>.json    一个存档的全部内容
 *  - rp-dx-<书>.json        这本书立过的人物小传的索引（谁、哪个位置、哪版；不带正文）
 *  - rp-d-<书>-<编号>.json  一份小传的全部内容
 *  - rp-far-<书>.json       这本书读到过的最远的位置（新开入戏选时间点的上限）
 *  - rp-prefs.json          偏好（文笔档、上次代入的是谁）
 *
 * 小传以前是整本书挤在一个文件里（rp-dossier-<书>.json），每份带着两万多字的原文摘录，所以只敢留三版。
 * 现在一份一个文件：每一轮只读索引和用到的那两份，留多少份都不拖慢。老文件第一次用到时拆开，
 * 拆完原样留着不动（退回老版本的 App 还能读到它）。
 *
 * 存档钉着自己用的小传（SessionMeta.dossierIds）：清理小传时先看存档列表，被存档用着的不丢。
 *
 * sanitize* 是信任边界，永不抛；读写失败一律吞掉——存档丢了不该让入戏用不了。
 * 文件网关没有「删除」，删存档 = 从列表里拿掉 + 把那个文件写成空。
 */

import type { SettingsGateway } from '../settings/store';
import { metaOfDossier, pruneDossiers, sanitizeDossierIndex, sanitizeDossiers, type Dossier, type DossierMeta } from './dossier';
import { comparePos, sanitizePos, type ReadPos } from './position';
import type {
  ActionCard, Persona, RoleplayMode, RoleplayPrefs, RoleplayQuality, RoleplaySession, RoleplayTurn, SessionDossiers, SessionMeta, TurnKind, TurnStatus,
} from './types';

/** 每本书最多留这么多个存档（超出丢最久没动的）。 */
export const MAX_SESSIONS = 60;
/** 一个存档最多留这么多轮（超出丢最早的；界面会说明）。 */
export const MAX_TURNS = 400;

export const DEFAULT_PREFS: RoleplayPrefs = { chatQuality: 'fine', storyQuality: 'fine' };

const KINDS: ReadonlySet<string> = new Set(['say', 'open', 'premise', 'card', 'custom', 'reply', 'prose']);
const STATUSES: ReadonlySet<string> = new Set(['done', 'streaming', 'error', 'stopped']);

function safeId(id: string): string {
  return id.replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 80) || 'x';
}
export function indexFileName(bookId: string): string {
  return `rp-index-${safeId(bookId)}.json`;
}
export function sessionFileName(bookId: string, sessionId: string): string {
  return `rp-s-${safeId(bookId)}-${safeId(sessionId)}.json`;
}
/** 老版本的小传文件（整本书一个）。现在只在第一次用到时读它、拆开，之后不再写。 */
export function dossierFileName(bookId: string): string {
  return `rp-dossier-${safeId(bookId)}.json`;
}
export function dossierIndexFileName(bookId: string): string {
  return `rp-dx-${safeId(bookId)}.json`;
}
export function dossierItemFileName(bookId: string, dossierId: string): string {
  return `rp-d-${safeId(bookId)}-${safeId(dossierId)}.json`;
}
export function furthestFileName(bookId: string): string {
  return `rp-far-${safeId(bookId)}.json`;
}
export const PREFS_FILE = 'rp-prefs.json';

function quality(v: unknown, fallback: RoleplayQuality): RoleplayQuality {
  return v === 'fast' || v === 'fine' ? v : fallback;
}

export function sanitizePersona(raw: unknown): Persona | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  if (typeof r.name !== 'string' || !r.name.trim()) return null;
  const p: Persona = { kind: r.kind === 'custom' ? 'custom' : 'book', name: r.name.trim().slice(0, 40) };
  if (Array.isArray(r.aliases)) {
    const aliases = r.aliases.filter((a): a is string => typeof a === 'string' && a.trim().length > 0).map((a) => a.trim());
    if (aliases.length) p.aliases = aliases.slice(0, 12);
  }
  if (typeof r.note === 'string' && r.note.trim()) p.note = r.note.trim().slice(0, 2000);
  return p;
}

function sanitizeCards(raw: unknown): ActionCard[] {
  if (!Array.isArray(raw)) return [];
  const out: ActionCard[] = [];
  for (const c of raw) {
    if (!c || typeof c !== 'object') continue;
    const r = c as Record<string, unknown>;
    if (typeof r.title !== 'string' || !r.title.trim()) continue;
    out.push({ title: r.title.trim(), desc: typeof r.desc === 'string' ? r.desc.trim() : '' });
  }
  return out.slice(0, 6);
}

export function sanitizeTurns(raw: unknown): RoleplayTurn[] {
  if (!Array.isArray(raw)) return [];
  const out: RoleplayTurn[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const t = item as Record<string, unknown>;
    if (typeof t.id !== 'string' || !t.id || seen.has(t.id)) continue;
    if (t.role !== 'user' && t.role !== 'assistant') continue;
    if (typeof t.text !== 'string') continue;
    const fallbackKind: TurnKind = t.role === 'user' ? 'say' : 'reply';
    const kind = typeof t.kind === 'string' && KINDS.has(t.kind) ? (t.kind as TurnKind) : fallbackKind;
    let status = typeof t.status === 'string' && STATUSES.has(t.status) ? (t.status as TurnStatus) : 'done';
    // 上次退出时还在写的那一轮：进程已经没了，按「停下了」算。
    if (status === 'streaming') status = 'stopped';
    const turn: RoleplayTurn = {
      id: t.id,
      role: t.role,
      kind,
      text: t.text,
      status,
      createdAt: typeof t.createdAt === 'number' && Number.isFinite(t.createdAt) ? t.createdAt : 0,
      pos: sanitizePos(t.pos) ?? { chapterIdx: 0, blockIdx: 0 },
    };
    if (typeof t.errorText === 'string' && t.errorText) turn.errorText = t.errorText;
    if (t.needsSettings === true) turn.needsSettings = true;
    if (typeof t.summary === 'string' && t.summary.trim()) turn.summary = t.summary.trim();
    // 番外正文前替对方算的账：下一段算账、断了接着写都靠它。旧存档没有，照旧。
    if (typeof t.weigh === 'string' && t.weigh.trim()) turn.weigh = t.weigh.trim();
    const cards = sanitizeCards(t.cards);
    if (cards.length) turn.cards = cards;
    if (t.cardsFailed === true) turn.cardsFailed = true;
    if (t.cutOff === true) turn.cutOff = true;
    if (t.whole === true) turn.whole = true;
    seen.add(turn.id);
    out.push(turn);
  }
  return out.slice(-MAX_TURNS);
}

const DOSSIER_ID_RE = /^[A-Za-z0-9_-]{1,80}$/;

function dossierRef(v: unknown): string | undefined {
  return typeof v === 'string' && DOSSIER_ID_RE.test(v) ? v : undefined;
}

export function sanitizeSessionDossiers(raw: unknown): SessionDossiers | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const r = raw as Record<string, unknown>;
  const out: SessionDossiers = {};
  const target = dossierRef(r.target);
  const persona = dossierRef(r.persona);
  if (target) out.target = target;
  if (persona) out.persona = persona;
  return target || persona ? out : undefined;
}

/** 这一档用着的小传编号。 */
export function sessionDossierIds(d: SessionDossiers | undefined): string[] {
  return [...new Set([d?.target, d?.persona].filter((x): x is string => !!x))];
}

export function sanitizeSession(raw: unknown): RoleplaySession | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  if (typeof r.id !== 'string' || !r.id) return null;
  if (typeof r.target !== 'string' || !r.target.trim()) return null;
  const persona = sanitizePersona(r.persona);
  if (!persona) return null;
  const mode: RoleplayMode = r.mode === 'story' ? 'story' : 'chat';
  const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
  const turns = sanitizeTurns(r.turns);
  const session: RoleplaySession = {
    id: r.id,
    bookId: typeof r.bookId === 'string' ? r.bookId : '',
    mode,
    target: r.target.trim(),
    targetAliases: Array.isArray(r.targetAliases)
      ? r.targetAliases.filter((a): a is string => typeof a === 'string' && a.trim().length > 0).slice(0, 12)
      : [],
    persona,
    quality: quality(r.quality, mode === 'story' ? DEFAULT_PREFS.storyQuality : DEFAULT_PREFS.chatQuality),
    createdAt: num(r.createdAt),
    updatedAt: num(r.updatedAt),
    turns,
    // 老版本的存档不记时间点：每一轮本来就记了当时的位置，取最后一轮的。
    at: sanitizePos(r.at) ?? turns[turns.length - 1]?.pos ?? { chapterIdx: 0, blockIdx: 0 },
  };
  if (typeof r.scene === 'string' && r.scene.trim()) session.scene = r.scene.trim().slice(0, 2000);
  const dossiers = sanitizeSessionDossiers(r.dossiers);
  if (dossiers) session.dossiers = dossiers;
  const keptAt = sanitizePos(r.keptAt);
  if (keptAt) session.keptAt = keptAt;
  if (r.atEnd === true) session.atEnd = true;
  if (r.quiet === true) session.quiet = true;
  return session;
}

/** 存档 → 列表里的一行。 */
export function metaOf(session: RoleplaySession): SessionMeta {
  const written = session.turns.filter((t) => t.role === 'assistant' && t.text.trim());
  const last = written[written.length - 1];
  const lastAny = session.turns[session.turns.length - 1];
  const previewSource = last?.text ?? lastAny?.text ?? session.scene ?? '';
  return {
    id: session.id,
    mode: session.mode,
    target: session.target,
    persona: session.persona,
    createdAt: session.createdAt,
    updatedAt: session.updatedAt,
    rounds: written.length,
    preview: previewSource.replace(/\s+/g, ' ').trim().slice(0, 60),
    at: { ...session.at },
    dossierIds: sessionDossierIds(session.dossiers),
  };
}

export function sanitizeIndex(raw: unknown): SessionMeta[] {
  if (!Array.isArray(raw)) return [];
  const out: SessionMeta[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const r = item as Record<string, unknown>;
    if (typeof r.id !== 'string' || !r.id || seen.has(r.id)) continue;
    if (typeof r.target !== 'string' || !r.target.trim()) continue;
    const persona = sanitizePersona(r.persona);
    if (!persona) continue;
    const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
    seen.add(r.id);
    out.push({
      id: r.id,
      mode: r.mode === 'story' ? 'story' : 'chat',
      target: r.target.trim(),
      persona,
      createdAt: num(r.createdAt),
      updatedAt: num(r.updatedAt),
      rounds: Math.max(0, Math.floor(num(r.rounds))),
      preview: typeof r.preview === 'string' ? r.preview.slice(0, 80) : '',
      at: sanitizePos(r.at) ?? { chapterIdx: 0, blockIdx: 0 },
      dossierIds: Array.isArray(r.dossierIds) ? [...new Set(r.dossierIds.map(dossierRef).filter((x): x is string => !!x))].slice(0, 4) : [],
    });
  }
  return out.sort((a, b) => b.updatedAt - a.updatedAt);
}

export function sanitizePrefs(raw: unknown): RoleplayPrefs {
  if (!raw || typeof raw !== 'object') return { ...DEFAULT_PREFS };
  const r = raw as Record<string, unknown>;
  const prefs: RoleplayPrefs = {
    chatQuality: quality(r.chatQuality, DEFAULT_PREFS.chatQuality),
    storyQuality: quality(r.storyQuality, DEFAULT_PREFS.storyQuality),
  };
  const last = sanitizePersona(r.lastPersona);
  if (last) prefs.lastPersona = last;
  return prefs;
}

export interface RoleplayStore {
  listSessions(bookId: string): Promise<SessionMeta[]>;
  loadSession(bookId: string, sessionId: string): Promise<RoleplaySession | null>;
  /** 存一个存档，同时更新列表。 */
  saveSession(session: RoleplaySession): Promise<void>;
  deleteSession(bookId: string, sessionId: string): Promise<void>;
  /** 这本书立过的小传的索引（不带正文）。挑哪一份只看它。 */
  listDossiers(bookId: string): Promise<DossierMeta[]>;
  /** 按编号取一份小传；没有、坏了返回 null。 */
  loadDossier(bookId: string, dossierId: string): Promise<Dossier | null>;
  /** 这本书全部小传的全文（测试、离线工具用；App 里每一轮不走这个）。 */
  loadDossiers(bookId: string): Promise<Dossier[]>;
  /**
   * 放进一份新立的小传（读-并-写排队做：两个人的小传并着立时不会互相盖掉），顺带清理没用的旧档——
   * 存档用着的不丢（规则见 pruneDossiers）。
   */
  putDossier(bookId: string, dossier: Dossier): Promise<void>;
  /** 这本书读到过的最远的位置；没记过返回 null。 */
  loadFurthest(bookId: string): Promise<ReadPos | null>;
  /** 读到了这里：比记着的更靠后才写，只进不退。 */
  noteFurthest(bookId: string, pos: ReadPos): Promise<void>;
  loadPrefs(): Promise<RoleplayPrefs>;
  savePrefs(prefs: RoleplayPrefs): Promise<void>;
}

/** 这次没读成（磁盘出错）。和「文件不存在 / 内容坏了」不是一回事：没读成就不能拿空的去覆盖。 */
const READ_FAILED = Symbol('read-failed');

async function readJsonStrict(gateway: SettingsGateway): Promise<unknown> {
  let raw: string | null;
  try {
    raw = await gateway.read();
  } catch {
    return READ_FAILED;
  }
  if (!raw) return null;
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    return null; // 内容坏了：救不回来，当作没有。
  }
}

async function readJson(gateway: SettingsGateway): Promise<unknown> {
  const v = await readJsonStrict(gateway);
  return v === READ_FAILED ? null : v;
}

async function writeJson(gateway: SettingsGateway, value: unknown): Promise<void> {
  try {
    await gateway.write(JSON.stringify(value));
  } catch {
    // 忽略：下次保存会再试。
  }
}

export function createGatewayRoleplayStore(gatewayFor: (fileName: string) => SettingsGateway): RoleplayStore {
  // 同一本书的列表读改写要排队，不然连着存两次会互相盖掉。
  const queues = new Map<string, Promise<unknown>>();
  const enqueue = <T>(key: string, job: () => Promise<T>): Promise<T> => {
    const next = (queues.get(key) ?? Promise.resolve()).then(job, job);
    queues.set(key, next.catch(() => undefined));
    return next;
  };
  const readIndex = async (bookId: string) => sanitizeIndex(await readJson(gatewayFor(indexFileName(bookId))));

  const dossierQueue = (bookId: string) => `dossier:${bookId}`;
  /**
   * 小传索引。只在小传的队列里调。索引还没有（老版本）：把老的整本文件拆成一份一个文件，再建索引；
   * 老文件不动。没读成返回 READ_FAILED——调用方不能拿空的去覆盖。
   */
  const dossierIndex = async (bookId: string): Promise<DossierMeta[] | typeof READ_FAILED> => {
    const raw = await readJsonStrict(gatewayFor(dossierIndexFileName(bookId)));
    if (raw === READ_FAILED) return READ_FAILED;
    if (Array.isArray(raw)) return sanitizeDossierIndex(raw);
    const legacy = await readJsonStrict(gatewayFor(dossierFileName(bookId)));
    if (legacy === READ_FAILED) return READ_FAILED;
    const seen = new Set<string>();
    const list = sanitizeDossiers(legacy).filter((d) => !seen.has(d.id) && !!seen.add(d.id));
    // 有一份没写成就先不建索引（建了以后就不再拆了，那一份会找不回来）：这次当没读成，下次再拆。
    for (const d of list) {
      try {
        await gatewayFor(dossierItemFileName(bookId, d.id)).write(JSON.stringify(d));
      } catch {
        return READ_FAILED;
      }
    }
    const metas = list.map(metaOfDossier);
    await writeJson(gatewayFor(dossierIndexFileName(bookId)), metas);
    return metas;
  };
  const listDossiers = async (bookId: string): Promise<DossierMeta[]> => {
    const index = await enqueue(dossierQueue(bookId), () => dossierIndex(bookId));
    return index === READ_FAILED ? [] : index;
  };
  const loadDossier = async (bookId: string, dossierId: string): Promise<Dossier | null> => {
    if (!DOSSIER_ID_RE.test(dossierId)) return null;
    const index = await listDossiers(bookId); // 顺带保证老文件已经拆开
    const gateway = gatewayFor(dossierItemFileName(bookId, dossierId));
    let raw = await readJsonStrict(gateway);
    // 存档钉着的就是这一份：偶尔一次没读成就当它没了、去换一份，代价太大，再读一次。
    if (raw === READ_FAILED) raw = await readJsonStrict(gateway);
    if (raw === READ_FAILED) return null;
    const d = sanitizeDossiers([raw])[0];
    if (!d) {
      // 文件没了 / 坏了，索引里还挂着：摘掉，不然每次挑都挑到这份打不开的。
      if (index.some((m) => m.id === dossierId)) {
        await enqueue(dossierQueue(bookId), async () => {
          const now = await dossierIndex(bookId);
          if (now === READ_FAILED || !now.some((m) => m.id === dossierId)) return;
          await writeJson(gatewayFor(dossierIndexFileName(bookId)), now.filter((m) => m.id !== dossierId));
        });
      }
      return null;
    }
    return { ...d, id: dossierId };
  };
  /**
   * 存档列表里记着的、正在用的小传编号。不知道谁在用就返回 null（调用方只加不丢）：
   * 列表没读成、或者内容坏了（写到一半被杀，解析不了 / 不是数组）都算——坏了的列表读出来像是
   * 「一个存档都没有」，照着它清会把存档钉着的小传清掉。列表文件根本不在（这本书还没有存档）才算没人用。
   */
  const referencedDossiers = async (bookId: string): Promise<Set<string> | null> => {
    let text: string | null;
    try {
      text = await gatewayFor(indexFileName(bookId)).read();
    } catch {
      return null;
    }
    if (!text) return new Set();
    let raw: unknown;
    try {
      raw = JSON.parse(text) as unknown;
    } catch {
      return null;
    }
    if (!Array.isArray(raw)) return null;
    return new Set(sanitizeIndex(raw).flatMap((m) => m.dossierIds));
  };

  return {
    listSessions: readIndex,
    async loadSession(bookId, sessionId) {
      const s = sanitizeSession(await readJson(gatewayFor(sessionFileName(bookId, sessionId))));
      return s ? { ...s, bookId } : null;
    },
    saveSession(session) {
      return enqueue(session.bookId, async () => {
        // 写到一半的那一轮不落成 streaming；空的占位不存。
        const turns = sanitizeTurns(session.turns).filter((t) => !(t.role === 'assistant' && !t.text && t.status !== 'error'));
        const clean: RoleplaySession = { ...session, turns };
        await writeJson(gatewayFor(sessionFileName(session.bookId, session.id)), clean);
        // 列表这次没读成：不动它（拿空列表覆盖会让别的存档再也列不出来），下次保存再补。
        const rawIndex = await readJsonStrict(gatewayFor(indexFileName(session.bookId)));
        if (rawIndex === READ_FAILED) return;
        const index = sanitizeIndex(rawIndex).filter((m) => m.id !== session.id);
        const next = [metaOf(clean), ...index].sort((a, b) => b.updatedAt - a.updatedAt);
        for (const dropped of next.slice(MAX_SESSIONS)) {
          await writeJson(gatewayFor(sessionFileName(session.bookId, dropped.id)), null);
        }
        await writeJson(gatewayFor(indexFileName(session.bookId)), next.slice(0, MAX_SESSIONS));
      });
    },
    deleteSession(bookId, sessionId) {
      return enqueue(bookId, async () => {
        await writeJson(gatewayFor(sessionFileName(bookId, sessionId)), null);
        const rawIndex = await readJsonStrict(gatewayFor(indexFileName(bookId)));
        if (rawIndex === READ_FAILED) return;
        await writeJson(gatewayFor(indexFileName(bookId)), sanitizeIndex(rawIndex).filter((m) => m.id !== sessionId));
      });
    },
    listDossiers,
    loadDossier,
    async loadDossiers(bookId) {
      const metas = await listDossiers(bookId);
      const all = await Promise.all(metas.map((m) => loadDossier(bookId, m.id)));
      return all.filter((d): d is Dossier => !!d);
    },
    putDossier(bookId, dossier) {
      return enqueue(dossierQueue(bookId), async () => {
        if (!DOSSIER_ID_RE.test(dossier.id)) return;
        // 索引没读成就不写：宁可这一份下次重立，也不把这本书别的小传的索引盖掉。
        const index = await dossierIndex(bookId);
        if (index === READ_FAILED) return;
        await writeJson(gatewayFor(dossierItemFileName(bookId, dossier.id)), dossier);
        const { keep, drop } = pruneDossiers(index, metaOfDossier(dossier), await referencedDossiers(bookId));
        // 先改索引再清文件：清到一半被打断，索引里也已经没有它们了。
        await writeJson(gatewayFor(dossierIndexFileName(bookId)), keep);
        for (const gone of drop) await writeJson(gatewayFor(dossierItemFileName(bookId, gone.id)), null);
      });
    },
    async loadFurthest(bookId) {
      return sanitizePos(await readJson(gatewayFor(furthestFileName(bookId))));
    },
    noteFurthest(bookId, pos) {
      return enqueue(`far:${bookId}`, async () => {
        const next = sanitizePos(pos);
        if (!next) return;
        // 没读成就不写：不知道原来记到哪，写了可能把它改小。
        const raw = await readJsonStrict(gatewayFor(furthestFileName(bookId)));
        if (raw === READ_FAILED) return;
        const old = sanitizePos(raw);
        if (old && comparePos(next, old) <= 0) return;
        await writeJson(gatewayFor(furthestFileName(bookId)), next);
      });
    },
    async loadPrefs() {
      return sanitizePrefs(await readJson(gatewayFor(PREFS_FILE)));
    },
    async savePrefs(prefs) {
      await writeJson(gatewayFor(PREFS_FILE), sanitizePrefs(prefs));
    },
  };
}

/** 进程内的存档（测试、以及文件系统不可用时的兜底）。 */
export function createMemoryRoleplayStore(): RoleplayStore {
  const files = new Map<string, string>();
  return createGatewayRoleplayStore((fileName) => ({
    async read() {
      return files.get(fileName) ?? null;
    },
    async write(json: string) {
      files.set(fileName, json);
    },
  }));
}

let seq = 0;
/** 进程内唯一的 id（存档、每一轮都用它）。 */
export function newRoleplayId(prefix: string, now: number = Date.now()): string {
  seq = (seq + 1) % 1_000_000;
  return `${prefix}${now.toString(36)}${seq.toString(36)}${Math.random().toString(36).slice(2, 6)}`;
}

export type { ReadPos };
