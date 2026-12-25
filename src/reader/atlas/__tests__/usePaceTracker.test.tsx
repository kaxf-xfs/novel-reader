import { act, renderHook } from '@testing-library/react-native';

import { loadPace } from '../../../lib/atlas/paceStore';
import { InMemorySettingsGateway } from '../../../lib/settings/store';
import { usePaceTracker } from '../usePaceTracker';

const MIN = 60_000;
const T0 = new Date(2026, 11, 24, 21, 0, 0).getTime();

/** 20 章，每章 9000 字节（≈3000 字）。 */
const CHAPTERS = Array.from({ length: 20 }, (_, i) => ({ byteStart: i * 9000, byteEnd: (i + 1) * 9000 }));

interface Props {
  index: number;
  paused: boolean;
}

async function mount(initial: Props) {
  const gateway = new InMemorySettingsGateway();
  let clock = T0;
  const hook = renderHook(
    ({ index, paused }: Props) =>
      usePaceTracker({ gateway, chapters: CHAPTERS, currentChapterIndex: index, paused, now: () => clock }),
    { initialProps: initial },
  );
  // 等节奏文件读完（读完之前的章节变化不记）。
  await act(async () => {});
  return {
    gateway,
    /** 过 minutes 分钟后，阅读位置变成 index。 */
    async move(minutes: number, index: number, paused = false) {
      clock += minutes * MIN;
      hook.rerender({ index, paused });
      await act(async () => {});
    },
  };
}

describe('usePaceTracker', () => {
  it('records a chapter the reader read straight through', async () => {
    const t = await mount({ index: 3, paused: false });
    await t.move(5, 4);

    const pace = await loadPace(t.gateway);
    expect(pace.chars).toBe(3000);
    expect(pace.ms).toBe(5 * MIN);
  });

  it('keeps adding as the reader goes on', async () => {
    const t = await mount({ index: 3, paused: false });
    await t.move(5, 4);
    await t.move(4, 5);

    const pace = await loadPace(t.gateway);
    expect(pace.chars).toBe(6000);
    expect(pace.ms).toBe(9 * MIN);
  });

  it('ignores a jump to a far chapter', async () => {
    const t = await mount({ index: 3, paused: false });
    await t.move(5, 12);
    expect((await loadPace(t.gateway)).chars).toBe(0);
  });

  it('ignores the chapter that was only skipped through', async () => {
    const t = await mount({ index: 3, paused: false });
    await t.move(0.02, 4); // 一秒多就到了下一章
    expect((await loadPace(t.gateway)).chars).toBe(0);
  });

  it('does not count re-reading: going back and forward again', async () => {
    const t = await mount({ index: 3, paused: false });
    await t.move(5, 4); // 记一次
    await t.move(1, 3); // 翻回去
    await t.move(4, 4); // 再回来：第 4 章已经到过，不算
    expect((await loadPace(t.gateway)).chars).toBe(3000);
  });

  it('does not count chapter changes while the reader is still settling on a position', async () => {
    const t = await mount({ index: 0, paused: true });
    await t.move(5, 1, true);
    await t.move(5, 2, false); // 落位完成：从这里重新计时
    expect((await loadPace(t.gateway)).chars).toBe(0);

    await t.move(5, 3); // 之后正常读完的一章才算
    expect((await loadPace(t.gateway)).chars).toBe(3000);
  });

  it('does nothing without chapters', async () => {
    const gateway = new InMemorySettingsGateway();
    renderHook(() => usePaceTracker({ gateway, chapters: null, currentChapterIndex: 0, paused: false }));
    await act(async () => {});
    expect(await gateway.read()).toBeNull();
  });
});
