/**
 * 长卷 · 记录阅读节奏：读者每自然读完一章，记下这一章的字数和用时。
 *
 * 只认「往前读到一个没到过的新章节」：
 *  - 跳章（目录、书签、进度条）不算；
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
  /** 可注入的时钟（测试用）。 */
  now?: () => number;
}

export function usePaceTracker({
  gateway,
  chapters,
  currentChapterIndex,
  paused,
  now = Date.now,
}: UsePaceTrackerParams): void {
  const stateRef = useRef<PaceState | null>(null);
  /** 正在读的章、进入它的时刻、这一章的计时是否还可信。 */
  const posRef = useRef<{ index: number; enteredAt: number; clean: boolean } | null>(null);
  const furthestRef = useRef(-1);
  /** 上一次看到的 paused：落位刚结束的那一次渲染，章号变化同样不是读出来的。 */
  const wasPausedRef = useRef(true);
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
    if (settling || !prev) {
      // 刚打开 / 正在跳转：只记位置，不算样本；从落位这一刻重新计时。
      posRef.current = { index: currentChapterIndex, enteredAt: t, clean: true };
      furthestRef.current = Math.max(furthestRef.current, currentChapterIndex);
      return;
    }
    if (currentChapterIndex === prev.index) return;

    const naturalAdvance = currentChapterIndex === prev.index + 1 && currentChapterIndex > furthestRef.current;
    const finished = chapters[prev.index];
    if (naturalAdvance && prev.clean && finished && stateRef.current) {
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
    posRef.current = { index: currentChapterIndex, enteredAt: t, clean: true };
    furthestRef.current = Math.max(furthestRef.current, currentChapterIndex);
  }, [chapters, currentChapterIndex, paused, gateway]);
}
