/**
 * 本地封面：电脑画好的封面下载到手机 `<documentDirectory>/covers/`，离线也能看。
 *
 * 文件名 `<bookId>-v<version>.jpg`——重新生成会换版本号，也就换了文件名：RN 的 Image 在
 * iOS 上按地址缓存，覆盖同一个路径会一直显示旧图。
 *
 * 保存：先下到临时文件（`<bookId>-v<version>.part.jpg`）→ 校验（不到 1 MB、能解码）→ 改名成
 * 正式文件 → 删掉这本书的旧版本。哪一步不过都把临时文件删掉，旧图原样留着继续用。
 *
 * 这里是纯逻辑：碰文件的事都走 `CoverFiles`（设备上的实现在 expoCoverFiles.ts，测试里换假的）。
 */

/** 落盘前的大小上限（电脑出的图约 200 KB；超过 1 MB 的肯定不对）。 */
export const MAX_COVER_BYTES = 1024 * 1024;

/** 书 id 会拼进文件名：只认这些字符（清单是从网络来的，不能让它带着路径进来）。 */
const BOOK_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
const COVER_FILE_RE = /^([A-Za-z0-9_-]{1,64})-v(\d{1,9})\.jpg$/;
const PART_SUFFIX = '.part.jpg';

export interface CoverFiles {
  /** covers 目录里的文件名（目录还没有就给空）。 */
  list(): Promise<string[]>;
  /** 文件名 → 能交给 Image 的地址。 */
  uri(name: string): string;
  /** 下载到 covers/<name>（已有同名文件就盖掉），返回落盘的字节数。下不下来就抛。 */
  download(url: string, headers: Record<string, string>, name: string): Promise<number>;
  /** 这个文件是不是一张解得开的图。 */
  canDecode(name: string): Promise<boolean>;
  /** 改名（目标已有就盖掉）。 */
  rename(from: string, to: string): Promise<void>;
  /** 删掉；本来就没有不算错。 */
  remove(name: string): Promise<void>;
}

export interface LocalCover {
  version: number;
  uri: string;
}

export type SaveCoverResult =
  | { ok: true; cover: LocalCover }
  | { ok: false; reason: 'bad-id' | 'download' | 'too-large' | 'undecodable' | 'io' };

export interface LocalCoverStore {
  /** 扫一遍目录（只扫一次，之后直接回）。 */
  ready(): Promise<void>;
  /** 这本书本地最新的封面；没有就是 null。扫完目录之前一律 null。 */
  get(bookId: string): LocalCover | null;
  /** 每本书本地的版本号（等扫完目录再回）。 */
  versions(): Promise<Map<string, number>>;
  save(bookId: string, version: number, url: string, headers: Record<string, string>): Promise<SaveCoverResult>;
  /** 删书时调：这本书的封面文件全删。 */
  remove(bookId: string): Promise<void>;
  /** 封面有变化（新下了一张 / 删了一张 / 目录扫完了）时喊一声。 */
  subscribe(listener: () => void): () => void;
}

export function isValidCoverBookId(bookId: string): boolean {
  return BOOK_ID_RE.test(bookId);
}

export function coverFileName(bookId: string, version: number): string {
  return `${bookId}-v${version}.jpg`;
}

export function parseCoverFileName(name: string): { bookId: string; version: number } | null {
  const m = COVER_FILE_RE.exec(name);
  return m ? { bookId: m[1], version: Number(m[2]) } : null;
}

function isValidVersion(version: number): boolean {
  return Number.isInteger(version) && version >= 0 && version < 1e9;
}

export function createLocalCoverStore(files: CoverFiles): LocalCoverStore {
  const covers = new Map<string, LocalCover>();
  const listeners = new Set<() => void>();
  const saving = new Map<string, Promise<SaveCoverResult>>();
  let loading: Promise<void> | null = null;

  const emit = () => {
    for (const l of Array.from(listeners)) {
      try {
        l();
      } catch {
        // 界面那边出错不影响存图
      }
    }
  };

  const quietRemove = async (name: string) => {
    try {
      await files.remove(name);
    } catch {
      // 删不掉就留着，下次扫目录再清
    }
  };

  const scan = async () => {
    let names: string[] = [];
    try {
      names = await files.list();
    } catch {
      names = [];
    }
    const stale: string[] = [];
    const best = new Map<string, { version: number; name: string }>();
    for (const name of names) {
      if (name.endsWith(PART_SUFFIX)) {
        stale.push(name); // 上次下到一半留下的
        continue;
      }
      const parsed = parseCoverFileName(name);
      if (!parsed) continue; // 不认识的文件不碰
      const seen = best.get(parsed.bookId);
      if (!seen) {
        best.set(parsed.bookId, { version: parsed.version, name });
      } else if (parsed.version > seen.version) {
        stale.push(seen.name);
        best.set(parsed.bookId, { version: parsed.version, name });
      } else {
        stale.push(name);
      }
    }
    for (const [bookId, b] of best) {
      // 扫目录期间已经存进来的（更新的）不覆盖
      if (!covers.has(bookId)) covers.set(bookId, { version: b.version, uri: files.uri(b.name) });
    }
    for (const name of stale) await quietRemove(name);
    emit();
  };

  const ready = () => {
    if (!loading) loading = scan();
    return loading;
  };

  const doSave = async (bookId: string, version: number, url: string, headers: Record<string, string>): Promise<SaveCoverResult> => {
    await ready();
    const finalName = coverFileName(bookId, version);
    const partName = `${bookId}-v${version}${PART_SUFFIX}`;
    let bytes: number;
    try {
      bytes = await files.download(url, headers, partName);
    } catch {
      await quietRemove(partName);
      return { ok: false, reason: 'download' };
    }
    if (!(bytes > 0) || bytes >= MAX_COVER_BYTES) {
      await quietRemove(partName);
      return { ok: false, reason: 'too-large' };
    }
    let decodable = false;
    try {
      decodable = await files.canDecode(partName);
    } catch {
      decodable = false;
    }
    if (!decodable) {
      await quietRemove(partName);
      return { ok: false, reason: 'undecodable' };
    }
    try {
      await files.rename(partName, finalName);
    } catch {
      await quietRemove(partName);
      return { ok: false, reason: 'io' };
    }
    const old = covers.get(bookId);
    const cover: LocalCover = { version, uri: files.uri(finalName) };
    covers.set(bookId, cover);
    emit(); // 先让界面换上新图，再删旧文件
    if (old && old.version !== version) await quietRemove(coverFileName(bookId, old.version));
    return { ok: true, cover };
  };

  return {
    ready,
    get: (bookId) => covers.get(bookId) ?? null,
    async versions() {
      await ready();
      return new Map(Array.from(covers, ([bookId, c]) => [bookId, c.version]));
    },
    save(bookId, version, url, headers) {
      if (!isValidCoverBookId(bookId) || !isValidVersion(version)) return Promise.resolve({ ok: false, reason: 'bad-id' });
      // 同一本书同时只下一张
      const running = saving.get(bookId);
      if (running) return running;
      const job = doSave(bookId, version, url, headers).finally(() => {
        saving.delete(bookId);
      });
      saving.set(bookId, job);
      return job;
    },
    async remove(bookId) {
      if (!isValidCoverBookId(bookId)) return;
      await ready();
      const inFlight = saving.get(bookId);
      if (inFlight) await inFlight.catch(() => undefined);
      const had = covers.delete(bookId);
      if (had) emit();
      let names: string[] = [];
      try {
        names = await files.list();
      } catch {
        names = [];
      }
      for (const name of names) {
        if (parseCoverFileName(name)?.bookId === bookId || (name.endsWith(PART_SUFFIX) && name.startsWith(`${bookId}-v`))) {
          await quietRemove(name);
        }
      }
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

// ── 全 App 共用的那一个（BookCover 从这里读）──────────────────────────────────
// 没装（测试、预览、创作区单独渲染）时 BookCover 就当没有本地封面，走原来的两档。

let installed: LocalCoverStore | null = null;
let uninstall: (() => void) | null = null;
const globalListeners = new Set<() => void>();

function emitGlobal(): void {
  for (const l of Array.from(globalListeners)) {
    try {
      l();
    } catch {
      // 同上
    }
  }
}

export function installLocalCovers(store: LocalCoverStore | null): void {
  uninstall?.();
  uninstall = null;
  installed = store;
  if (store) {
    uninstall = store.subscribe(emitGlobal);
    void store.ready(); // 装上就开始扫目录，扫完会喊一声
  }
  emitGlobal();
}

export function getLocalCovers(): LocalCoverStore | null {
  return installed;
}

/** 给 useSyncExternalStore 用：换了一个 store、或者 store 里的封面变了都会喊。 */
export function subscribeLocalCovers(listener: () => void): () => void {
  globalListeners.add(listener);
  return () => {
    globalListeners.delete(listener);
  };
}

/** 这本书本地封面的地址（没有就是 null）。 */
export function localCoverUri(bookId: string | undefined): string | null {
  if (!bookId || !installed) return null;
  return installed.get(bookId)?.uri ?? null;
}
