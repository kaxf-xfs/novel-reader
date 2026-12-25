/**
 * 长卷 · 记录阅读节奏：读者每自然读完一章，记下这一章的字数和用时。
 *
 * 只认「从章首一路读到下一章，而且下一章是没到过的新章节」：
 *  - 跳章（目录、书签、进度条、地图、「下一章」按钮）不算，哪怕正好跳到下一章；
 *  - 从章节中间开始读的那一章不算（打开书时停在半路、跳到书签、往回翻进来的）；
 *  - 往回翻重读再回来不算；
 *  - 中途切到后台不算（回来后这一章的计时作废）。
 * 剩下的由 recordAdvance 按速度是否合理再筛一遍。
 */

import { useEffect, useRef } from 'react';
import { AppState } from 'react-native';

import { bytesToChars, recordAdvance, type PaceState } from '../../lib/atlas/pace';
import { loadPace, savePace } from '../../lib/atlas/paceStore';
import type { SettingsGateway } from '../../lib/settings/store';

interface PaceChapter {
  byteStart: number;
  byteEnd: number;
}

interface UsePaceTrackerParams {
  gateway: SettingsGateway;
  chapters: readonly PaceChapter[] | null;
  currentChapterIndex: number;
  /** 阅读页还在恢复 / 跳转落位时为 true，这期间的章节变化不是读出来的。 */
  paused: boolean;
  /**
   * 阅读页已加载窗口的第一章。跳转会把窗口重建成「从目标章开始」，一路往下读不会动它，
   * 所以靠它分辨「跳到了下一章」和「读到了下一章」。
   */
  windowStart?: number;
  /** 可注入的时钟（测试用）。 */
  now?: () => number;
}

interface Position {
  index: number;
  enteredAt: number;
  /** 这一章是从章首开始、没被打断地读着的；只有这样读完才算一笔。 */
  clean: boolean;
}

export function usePaceTracker({
  gateway,
  chapters,
  currentChapterIndex,
  paused,
  windowStart,
  now = Date.now,
}: UsePaceTrackerParams): void {
  const stateRef = useRef<PaceState | null>(null);
  const posRef = useRef<Position | null>(null);
  const furthestRef = useRef(-1);
  const wasPausedRef = useRef(false);
  const lastWindowStartRef = useRef<number | undefined>(undefined);
  const nowRef = useRef(now);
  nowRef.current = now;

  useEffect(() => {
    let cancelled = false;
    void loadPace(gateway).then((s) => {
      if (!cancelled) stateRef.current = s;
    });
    return () => {
      cancelled = true;
    };
  }, [gateway]);

  // 切到后台再回来：当前这一章的用时里混进了不在读的时间，作废。
  useEffect(() => {
    const sub = AppState.addEventListener('change', (status) => {
      const pos = posRef.current;
      if (!pos) return;
      if (status === 'active') pos.enteredAt = nowRef.current();
      pos.clean = false;
    });
    return () => sub.remove();
  }, []);

  useEffect(() => {
    if (!chapters || chapters.length === 0) return;
    const t = nowRef.current();
    const prev = posRef.current;

    const settling = paused || wasPausedRef.current;
    wasPausedRef.current = paused;
    const windowRebuilt = windowStart !== undefined && windowStart !== lastWindowStartRef.current;
    lastWindowStartRef.current = windowStart;

    const land = (clean: boolean) => {
      posRef.current = { index: currentChapterIndex, enteredAt: t, clean };
      furthestRef.current = Math.max(furthestRef.current, currentChapterIndex);
    };

    // 刚打开：没在落位，说明是从章首开始的。
    if (!prev) return land(!paused);
    // 正在落位 / 落位刚结束：读者是被放到章节中间的。
    if (settling) return land(false);
    // 窗口重建成从这一章开始：是跳过来的，落在章首。
    if (windowRebuilt && windowStart === currentChapterIndex) return land(true);
    if (currentChapterIndex === prev.index) return;

    const scrolledIntoNext = currentChapterIndex === prev.index + 1;
    const finished = chapters[prev.index];
    if (scrolledIntoNext && currentChapterIndex > furthestRef.current && prev.clean && finished && stateRef.current) {
      const next = recordAdvance(stateRef.current, {
        chars: bytesToChars(finished.byteEnd - finished.byteStart),
        elapsedMs: t - prev.enteredAt,
        now: t,
      });
      if (next !== stateRef.current) {
        stateRef.current = next;
        void savePace(gateway, next);
      }
    }
    // 从上一章滚下来的，是从章首进来的；别的走法（往回翻）都落在半路。
    land(scrolledIntoNext);
  }, [chapters, currentChapterIndex, paused, windowStart, gateway]);
}
