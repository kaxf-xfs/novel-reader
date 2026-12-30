/**
 * 入戏：记下这本书「读到过的最远的地方」。
 *
 * 新开入戏时可以往前挑时间点，上限就是它——没读过的内容不许进任何请求。阅读进度表里只有
 * 「眼下读到哪」，读者一往回翻，以前读到过哪就不知道了，所以另记一份，只进不退。
 *
 * 它只进不退，所以「看了一眼」不能算读过：从目录 / 搜索 / 书签跳到后面瞄一下就走，不该把上限永久抬高。
 *  - note()：顺着往下读到了这里（阅读页滚动后保存进度时调）。平常直接算数。
 *  - land()：不是读过去的，是落过去的（刚打开书、从目录 / 搜索 / 书签 / 上下章跳过去）。落点先不算，
 *    要在那儿待够一阵（dwellMs，默认 25 秒）才算；这期间 note() 只是更新「眼下在哪」。
 *    没待够就又跳走 / 离开阅读页，这一次就不记。
 *
 * 只在比记着的更靠后时才排一次写盘，几秒内的合并成一次，不给翻页添负担。
 * 写盘失败就算了（下次再记），不能影响看书。
 */
import { comparePos, sanitizePos, type ReadPos } from './position';

export interface FurthestTracker {
  /** 顺着读到了这里。 */
  note(pos: ReadPos): void;
  /** 落到了这里（打开书 / 跳转）：待够一阵才算读到。 */
  land(pos: ReadPos): void;
  /** 把还没写盘的立刻写掉（离开阅读页时）。还没待够的落点不算。 */
  flush(): void;
}

/** 落到一个地方之后，待多久才算「读到过」。 */
export const FURTHEST_DWELL_MS = 25_000;

export function createFurthestTracker(
  store: { noteFurthest(bookId: string, pos: ReadPos): Promise<void> },
  bookId: string,
  delayMs = 4000,
  dwellMs = FURTHEST_DWELL_MS,
): FurthestTracker {
  let best: ReadPos | null = null;
  let pending: ReadPos | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  /** 落过去、还没待够：眼下在哪。待够了才记。 */
  let held: ReadPos | null = null;
  let dwell: ReturnType<typeof setTimeout> | null = null;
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
  const commit = (clean: ReadPos) => {
    if (best && comparePos(clean, best) <= 0) return;
    best = clean;
    pending = clean;
    if (!timer) timer = setTimeout(write, delayMs);
  };
  const drop = () => {
    if (dwell) clearTimeout(dwell);
    dwell = null;
    held = null;
  };
  return {
    note(pos) {
      const clean = sanitizePos(pos);
      if (!clean) return;
      if (held) held = clean;
      else commit(clean);
    },
    land(pos) {
      drop();
      const clean = sanitizePos(pos);
      // 落在已经读过的范围里：从这儿顺着读下去的照常算。
      if (!clean || (best && comparePos(clean, best) <= 0)) return;
      held = clean;
      dwell = setTimeout(() => {
        const at = held;
        dwell = null;
        held = null;
        if (at) commit(at);
      }, dwellMs);
    },
    flush() {
      drop();
      if (timer) clearTimeout(timer);
      write();
    },
  };
}
