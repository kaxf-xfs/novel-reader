/**
 * 手机本地缓存：上次从电脑取到的小说列表、存档列表、章节和行动卡。
 *
 * 进一本书、进一个存档时先把缓存秒开显示出来，后台再去电脑上取最新的，有变化再换。
 * 电脑一时连不上也照样能读上次的内容。
 *
 * 落盘：一份小索引（哪个键放在哪个槽、什么时候用过）+ 固定数量的槽文件，每个槽一个
 * JSON。槽用满了就覆盖最久没用的那个，所以不需要删文件，占用有上限（章节一档约
 * 100～200 KB，最多 MAX_SLOTS 份）。读不到、读坏了一律当成没有缓存，绝不抛错。
 */

import type { SettingsGateway } from '../settings/store';
import type { ActionOption, ActionPreset, Chapter, Novel, NovelSession } from './types';

export const MAX_SLOTS = 12;

/** 一个存档上次的样子：章节 + 当时停在哪一步（只记稳定的两种：等选卡、开篇）。 */
export interface StorySnapshot {
  chapters: Chapter[];
  phase: { kind: 'choose'; options: ActionOption[] } | { kind: 'opening' } | null;
  savedAt: number;
}

export interface CachedList<T> {
  items: T[];
  savedAt: number;
}

interface IndexEntry {
  slot: number;
  usedAt: number;
}

interface IndexBlob {
  v: 1;
  entries: Record<string, IndexEntry>;
}

interface SlotBlob {
  key: string;
  value: unknown;
}

export type CacheGatewayFactory = (name: string) => SettingsGateway;

const novelsKey = () => 'novels';
const sessionsKey = (novelId: string) => `sessions/${novelId}`;
const presetsKey = (novelId: string) => `presets/${novelId}`;
const storyKey = (novelId: string, sessionId: string) => `story/${novelId}/${sessionId}`;

export class WriterCache {
  private index: IndexBlob = { v: 1, entries: {} };
  private loaded: Promise<void> | null = null;
  /** 内存里的副本：同一次运行里不重复读盘。 */
  private readonly mem = new Map<string, unknown>();
  /** 每个键上次写盘的内容签名（不含 savedAt）：一样就不再写（轮询时每几秒会来存一次同样的章节）。 */
  private readonly lastSig = new Map<string, string>();
  private writing: Promise<void> = Promise.resolve();
  private readonly gateways = new Map<string, SettingsGateway>();

  constructor(private readonly factory: CacheGatewayFactory, private readonly now: () => number = Date.now) {}

  private gw(name: string): SettingsGateway {
    let g = this.gateways.get(name);
    if (!g) {
      g = this.factory(name);
      this.gateways.set(name, g);
    }
    return g;
  }

  private ready(): Promise<void> {
    if (!this.loaded) {
      this.loaded = (async () => {
        try {
          const raw = await this.gw('writer-cache-index.json').read();
          if (raw) this.index = sanitizeIndex(JSON.parse(raw));
        } catch {
          /* 当成没有缓存 */
        }
      })();
    }
    return this.loaded;
  }

  private async get<T>(key: string): Promise<T | null> {
    if (this.mem.has(key)) return this.mem.get(key) as T;
    await this.ready();
    const entry = this.index.entries[key];
    if (!entry) return null;
    try {
      const raw = await this.gw(slotName(entry.slot)).read();
      if (!raw) return null;
      const blob = JSON.parse(raw) as SlotBlob;
      // 索引和槽对不上（比如写到一半被杀）：当成没有
      if (!blob || blob.key !== key) return null;
      // 读盘期间同一个键可能刚被写了新值：以内存里的新值为准，别拿盘上的旧值盖掉它
      if (this.mem.has(key)) return this.mem.get(key) as T;
      this.mem.set(key, blob.value);
      return blob.value as T;
    } catch {
      return null;
    }
  }

  private async put(key: string, value: unknown): Promise<void> {
    this.mem.set(key, value);
    await this.ready();
    const json = JSON.stringify({ key, value } satisfies SlotBlob);
    const sig = signature(value);
    const entries = this.index.entries;
    let entry = entries[key];
    if (entry && this.lastSig.get(key) === sig) {
      entry.usedAt = this.now();
      return;
    }
    if (!entry) {
      const used = new Set(Object.values(entries).map((e) => e.slot));
      let slot = -1;
      for (let i = 0; i < MAX_SLOTS; i++) {
        if (!used.has(i)) {
          slot = i;
          break;
        }
      }
      if (slot < 0) {
        // 槽满了：覆盖最久没用的那个
        const [oldKey, oldEntry] = Object.entries(entries).sort((a, b) => a[1].usedAt - b[1].usedAt)[0];
        delete entries[oldKey];
        this.mem.delete(oldKey);
        this.lastSig.delete(oldKey);
        slot = oldEntry.slot;
      }
      entry = { slot, usedAt: this.now() };
    } else {
      entry.usedAt = this.now();
    }
    // 内存里的索引马上占住这个槽（并发的另一次写不会挑到它）；盘上先写槽、再写索引。
    // 中途被杀也读不到别人的内容：槽文件里记着自己的键，和索引对不上就当没有。
    entries[key] = entry;
    const file = slotName(entry.slot);
    this.writing = this.writing
      .then(async () => {
        await this.gw(file).write(json);
        this.lastSig.set(key, sig);
        await this.gw('writer-cache-index.json').write(JSON.stringify(this.index));
      })
      .catch(() => {
        /* 写不进去只是下次没有缓存，不打扰用户 */
      });
    await this.writing;
  }

  // ── 具体的几样东西 ──────────────────────────────────────────────────────
  getNovels(): Promise<CachedList<Novel> | null> {
    return this.get(novelsKey());
  }
  setNovels(items: Novel[]): Promise<void> {
    return this.put(novelsKey(), { items, savedAt: this.now() });
  }

  getSessions(novelId: string): Promise<CachedList<NovelSession> | null> {
    return this.get(sessionsKey(novelId));
  }
  setSessions(novelId: string, items: NovelSession[]): Promise<void> {
    return this.put(sessionsKey(novelId), { items, savedAt: this.now() });
  }

  getPresets(novelId: string): Promise<CachedList<ActionPreset> | null> {
    return this.get(presetsKey(novelId));
  }
  setPresets(novelId: string, items: ActionPreset[]): Promise<void> {
    return this.put(presetsKey(novelId), { items, savedAt: this.now() });
  }

  getStory(novelId: string, sessionId: string): Promise<StorySnapshot | null> {
    return this.get(storyKey(novelId, sessionId));
  }
  setStory(novelId: string, sessionId: string, snap: Omit<StorySnapshot, 'savedAt'>): Promise<void> {
    return this.put(storyKey(novelId, sessionId), { ...snap, savedAt: this.now() });
  }

  /** 等所有排队的写盘做完（测试用）。 */
  settle(): Promise<void> {
    return this.writing;
  }
}

/** 比较「内容变没变」用：去掉每次都不同的 savedAt。 */
function signature(value: unknown): string {
  if (value && typeof value === 'object' && 'savedAt' in value) {
    const { savedAt: _ignored, ...rest } = value as Record<string, unknown>;
    return JSON.stringify(rest);
  }
  return JSON.stringify(value);
}

function slotName(slot: number): string {
  return `writer-cache-${slot}.json`;
}

function sanitizeIndex(raw: unknown): IndexBlob {
  const out: IndexBlob = { v: 1, entries: {} };
  if (!raw || typeof raw !== 'object') return out;
  const entries = (raw as Partial<IndexBlob>).entries;
  if (!entries || typeof entries !== 'object') return out;
  const usedSlots = new Set<number>();
  for (const [k, v] of Object.entries(entries)) {
    if (!v || typeof v !== 'object') continue;
    const slot = Number((v as IndexEntry).slot);
    if (!Number.isInteger(slot) || slot < 0 || slot >= MAX_SLOTS || usedSlots.has(slot)) continue;
    usedSlots.add(slot);
    out.entries[k] = { slot, usedAt: Number((v as IndexEntry).usedAt) || 0 };
  }
  return out;
}

/** 内存版（测试、预览，以及没给落盘时的默认）。 */
export function memoryCacheFactory(): CacheGatewayFactory {
  const files = new Map<string, string>();
  return (name) => ({
    read: async () => files.get(name) ?? null,
    write: async (json) => {
      files.set(name, json);
    },
  });
}
