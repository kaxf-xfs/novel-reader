/**
 * 入戏：记下这本书「读到过的最远的地方」。
 *
 * 新开入戏时可以往前挑时间点，上限就是它——没读过的内容不许进任何请求。阅读进度表里只有
 * 「眼下读到哪」，读者一往回翻，以前读到过哪就不知道了，所以另记一份，只进不退。
 *
 * 阅读页每次保存进度时调 note()：只在比记着的更靠后时才排一次写盘，几秒内的合并成一次，
 * 不给翻页添负担。写盘失败就算了（下次再记），不能影响看书。
 */
import { comparePos, sanitizePos, type ReadPos } from './position';

export interface FurthestTracker {
  /** 读到了这里。 */
  note(pos: ReadPos): void;
  /** 把还没写盘的立刻写掉（离开阅读页时）。 */
  flush(): void;
}

export function createFurthestTracker(
  store: { noteFurthest(bookId: string, pos: ReadPos): Promise<void> },
  bookId: string,
  delayMs = 4000,
): FurthestTracker {
  let best: ReadPos | null = null;
  let pending: ReadPos | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  const write = () => {
    timer = null;
    const pos = pending;
    pending = null;
    if (!pos) return;
    try {
      void store.noteFurthest(bookId, pos).catch(() => undefined);
    } catch {
      // 记不下不挡路。
    }
  };
  return {
    note(pos) {
      const clean = sanitizePos(pos);
      if (!clean || (best && comparePos(clean, best) <= 0)) return;
      best = clean;
      pending = clean;
      if (!timer) timer = setTimeout(write, delayMs);
    },
    flush() {
      if (timer) clearTimeout(timer);
      write();
    },
  };
}
