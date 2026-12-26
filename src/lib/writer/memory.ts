/**
 * 手机本地记的东西（每个存档一条）：最近打开时间、读到哪、上一轮选了什么。
 *
 * 后端的存档列表不带章数、不带最后活动时间（见报告「给 ai-writer 的接口建议」），
 * 所以「最近在写」「共几章」这些只能靠手机自己记：在手机上打开过的存档才有。
 * 整份数据是一个小 JSON，经 SettingsGateway 落盘（和排版设置同一套机制）。
 */

import type { SettingsGateway } from '../settings/store';
import type { ChapterIntent } from './options';
import type { RunMemo } from './story';
import type { DataContext } from './types';

export type SaveStatusHint = 'writing' | 'review' | 'choose' | 'opening' | 'failed' | null;

export interface ReadingSpot {
  /** 读到的那一章的章号。 */
  chapterNumber: number;
  /** 这一章开头到当前位置的滚动距离（px）。 */
  offset: number;
  /** 当时屏幕顶上那一段是这一章起的第几块（恢复时要先把它之前的块都排出来）。 */
  index: number;
  /** 记录时的排版特征；排版变了旧的 offset 就不准，直接回到章首。 */
  layoutSig: string;
}

export interface SaveMemory {
  novelId: string;
  sessionId: string;
  novelName: string;
  sessionName: string;
  openedAt: number;
  /** 最近一次在这个存档里发起写章 / 写完一章的时间（「创作」首页按它和 openedAt 给书排序）。 */
  activeAt: number;
  chapterCount: number;
  lastTitle: string;
  status: SaveStatusHint;
  intent: ChapterIntent | null;
  memo: RunMemo | null;
  reading: ReadingSpot | null;
}

export interface DirectMemory {
  id: string;
  openedAt: number;
  /** 上次读到的滚动位置。 */
  offset: number;
  layoutSig: string;
}

interface Blob {
  v: 1;
  saves: Record<string, SaveMemory>;
  direct: Record<string, DirectMemory>;
}

const MAX_SAVES = 80;
const MAX_DIRECT = 40;
const SAVE_DEBOUNCE_MS = 400;

export function saveKey(ctx: DataContext): string {
  return `${ctx.novelId}/${ctx.sessionId}`;
}

function emptySave(ctx: DataContext): SaveMemory {
  return {
    novelId: ctx.novelId,
    sessionId: ctx.sessionId,
    novelName: '',
    sessionName: '',
    openedAt: 0,
    activeAt: 0,
    chapterCount: 0,
    lastTitle: '',
    status: null,
    intent: null,
    memo: null,
    reading: null,
  };
}

function sanitizeBlob(raw: unknown): Blob {
  const out: Blob = { v: 1, saves: {}, direct: {} };
  if (!raw || typeof raw !== 'object') return out;
  const b = raw as Partial<Blob>;
  if (b.saves && typeof b.saves === 'object') {
    for (const [k, v] of Object.entries(b.saves)) {
      if (!v || typeof v !== 'object' || typeof v.novelId !== 'string' || typeof v.sessionId !== 'string') continue;
      out.saves[k] = { ...emptySave(v), ...v };
    }
  }
  if (b.direct && typeof b.direct === 'object') {
    for (const [k, v] of Object.entries(b.direct)) {
      if (!v || typeof v !== 'object' || typeof v.id !== 'string') continue;
      out.direct[k] = { id: v.id, openedAt: Number(v.openedAt) || 0, offset: Number(v.offset) || 0, layoutSig: String(v.layoutSig ?? '') };
    }
  }
  return out;
}

function prune<T extends { openedAt: number }>(map: Record<string, T>, max: number): void {
  const keys = Object.keys(map);
  if (keys.length <= max) return;
  keys.sort((a, b) => map[b].openedAt - map[a].openedAt);
  for (const k of keys.slice(max)) delete map[k];
}

export class WriterMemory {
  private blob: Blob = { v: 1, saves: {}, direct: {} };
  private loaded: Promise<void> | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private writing: Promise<void> = Promise.resolve();
  private listeners = new Set<() => void>();

  constructor(private readonly gateway: SettingsGateway) {}

  /** 读盘（只读一次）。读不到、读坏了都当成空的，绝不抛错。 */
  ready(): Promise<void> {
    if (!this.loaded) {
      this.loaded = (async () => {
        try {
          const raw = await this.gateway.read();
          if (raw) this.blob = sanitizeBlob(JSON.parse(raw));
        } catch {
          /* 用空的 */
        }
        this.emit();
      })();
    }
    return this.loaded;
  }

  subscribe(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => {
      this.listeners.delete(fn);
    };
  }

  private emit(): void {
    for (const fn of this.listeners) fn();
  }

  getSave(ctx: DataContext): SaveMemory | null {
    return this.blob.saves[saveKey(ctx)] ?? null;
  }

  patchSave(ctx: DataContext, patch: Partial<SaveMemory>): SaveMemory {
    const key = saveKey(ctx);
    const prev = this.blob.saves[key];
    // 轮询时每几秒会来记一次同样的东西：没变化就不通知、不落盘
    if (prev && (Object.keys(patch) as Array<keyof SaveMemory>).every((k) => prev[k] === patch[k])) return prev;
    const next = { ...(prev ?? emptySave(ctx)), ...patch, novelId: ctx.novelId, sessionId: ctx.sessionId };
    this.blob.saves[key] = next;
    prune(this.blob.saves, MAX_SAVES);
    this.schedule();
    this.emit();
    return next;
  }

  forgetSave(ctx: DataContext): void {
    delete this.blob.saves[saveKey(ctx)];
    this.schedule();
    this.emit();
  }

  /** 在手机上打开过的存档，最近的在前。 */
  recentSaves(): SaveMemory[] {
    return Object.values(this.blob.saves)
      .filter((s) => s.openedAt > 0)
      .sort((a, b) => b.openedAt - a.openedAt);
  }

  getDirect(id: string): DirectMemory | null {
    return this.blob.direct[id] ?? null;
  }

  patchDirect(id: string, patch: Partial<DirectMemory>): void {
    const prev: DirectMemory = this.blob.direct[id] ?? { id, openedAt: 0, offset: 0, layoutSig: '' };
    this.blob.direct[id] = { ...prev, ...patch, id };
    prune(this.blob.direct, MAX_DIRECT);
    this.schedule();
  }

  private schedule(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.flush();
    }, SAVE_DEBOUNCE_MS);
  }

  /** 立刻落盘（切后台前调）。失败不影响使用。 */
  async flush(): Promise<void> {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    // 串行写：前一次没写完就排在它后面，避免旧内容后到、把新内容盖掉
    const json = JSON.stringify(this.blob);
    this.writing = this.writing.then(() => this.gateway.write(json)).catch(() => {
      /* 落盘失败只是下次冷启动不记得，不打扰用户 */
    });
    await this.writing;
  }
}
