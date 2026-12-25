import { act, renderHook } from '@testing-library/react-native';
import { AppState, type AppStateStatus } from 'react-native';

import { loadPace } from '../../../lib/atlas/paceStore';
import { InMemorySettingsGateway } from '../../../lib/settings/store';
import { usePaceTracker } from '../usePaceTracker';

const MIN = 60_000;
const T0 = new Date(2026, 11, 24, 21, 0, 0).getTime();

/** 20 章，每章 9000 字节（≈3000 字）。 */
const CHAPTERS = Array.from({ length: 20 }, (_, i) => ({ byteStart: i * 9000, byteEnd: (i + 1) * 9000 }));

interface Props {
  index: number;
  paused?: boolean;
  /** 阅读页已加载窗口的第一章；跳转会把它改成目标章。 */
  windowStart?: number;
}

async function mount(initial: Props) {
  const gateway = new InMemorySettingsGateway();
  let clock = T0;
  const hook = renderHook(
    ({ index, paused = false, windowStart }: Props) =>
      usePaceTracker({
        gateway,
        chapters: CHAPTERS,
        currentChapterIndex: index,
        paused,
        windowStart,
        now: () => clock,
      }),
    { initialProps: initial },
  );
  // 等节奏文件读完（读完之前的章节变化不记）。
  await act(async () => {});
  return {
    gateway,
    /** 过 minutes 分钟后，阅读页变成 next 这个状态。 */
    async move(minutes: number, next: Props) {
      clock += minutes * MIN;
      hook.rerender(next);
      await act(async () => {});
    },
    async chars() {
      return (await loadPace(gateway)).chars;
    },
  };
}

describe('usePaceTracker', () => {
  it('records a chapter read from its first line straight into the next', async () => {
    const t = await mount({ index: 3 });
    await t.move(5, { index: 4 });

    const pace = await loadPace(t.gateway);
    expect(pace.chars).toBe(3000);
    expect(pace.ms).toBe(5 * MIN);
  });

  it('keeps adding as the reader goes on', async () => {
    const t = await mount({ index: 3 });
    await t.move(5, { index: 4 });
    await t.move(4, { index: 5 });

    const pace = await loadPace(t.gateway);
    expect(pace.chars).toBe(6000);
    expect(pace.ms).toBe(9 * MIN);
  });

  it('ignores a jump to a far chapter', async () => {
    const t = await mount({ index: 3, windowStart: 3 });
    await t.move(5, { index: 12, windowStart: 12 });
    expect(await t.chars()).toBe(0);
  });

  it('ignores a jump that happens to land on the very next chapter', async () => {
    // 目录 / 地图 /「下一章」按钮：窗口被重建成从目标章开始
    const t = await mount({ index: 3, windowStart: 3 });
    await t.move(5, { index: 4, windowStart: 4 });
    expect(await t.chars()).toBe(0);

    // 跳过去之后从章首读完的这一章，照常算
    await t.move(5, { index: 5, windowStart: 4 });
    expect(await t.chars()).toBe(3000);
  });

  it('restarts the clock when the reader jumps back to the top of the same chapter', async () => {
    const t = await mount({ index: 3, windowStart: 2 });
    await t.move(40, { index: 3, windowStart: 3 }); // 停了很久，然后跳回本章开头重读
    await t.move(5, { index: 4, windowStart: 3 });

    const pace = await loadPace(t.gateway);
    expect(pace.chars).toBe(3000);
    expect(pace.ms).toBe(5 * MIN); // 不是 45 分钟
  });

  it('ignores the chapter that was only skipped through', async () => {
    const t = await mount({ index: 3 });
    await t.move(0.02, { index: 4 }); // 一秒多就到了下一章
    expect(await t.chars()).toBe(0);
  });

  it('does not count re-reading: going back and forward again', async () => {
    const t = await mount({ index: 3 });
    await t.move(5, { index: 4 }); // 记一次
    await t.move(1, { index: 3 }); // 翻回去
    await t.move(4, { index: 4 }); // 再回来：第 4 章已经到过，不算
    expect(await t.chars()).toBe(3000);
  });

  it('does not count the chapter the reader was dropped into the middle of', async () => {
    // 打开书时进度在章节中间：阅读页先遮住、滚到位置，再放开
    const t = await mount({ index: 3, paused: true });
    await t.move(0.01, { index: 3, paused: false });
    await t.move(3, { index: 4 }); // 只读了后半章，却会按整章字数算——不记
    expect(await t.chars()).toBe(0);

    await t.move(5, { index: 5 }); // 下一章是从章首读的，照常算
    expect(await t.chars()).toBe(3000);
  });

  it('does not count chapter changes while the reader is still settling on a position', async () => {
    const t = await mount({ index: 0, paused: true });
    await t.move(5, { index: 1, paused: true });
    await t.move(5, { index: 2, paused: false }); // 落位结束和章号变化落在同一次渲染
    expect(await t.chars()).toBe(0);
  });

  it('does not count a chapter entered from its end by scrolling backwards', async () => {
    const t = await mount({ index: 5 });
    await t.move(4, { index: 4 }); // 往回翻，落在第 4 章的末尾（半路）
    await t.move(4, { index: 5 }); // 滚回第 5 章：第 4 章是从末尾进来的，而且 5 早就到过
    expect(await t.chars()).toBe(0);

    await t.move(5, { index: 6 }); // 第 5 章这次是从章首滚进来、一路读完的，6 是新章节：算
    expect(await t.chars()).toBe(3000);
  });

  it('throws away the current chapter after the app goes to the background', async () => {
    // 只接管这一次订阅（Once）：测试环境里的 AppState 本身就是 mock，不能对它 mockRestore。
    const listeners: Array<(s: AppStateStatus) => void> = [];
    jest.spyOn(AppState, 'addEventListener').mockImplementationOnce((_type, handler) => {
      listeners.push(handler as (s: AppStateStatus) => void);
      return { remove: jest.fn() } as unknown as ReturnType<typeof AppState.addEventListener>;
    });

    const t = await mount({ index: 3 });
    expect(listeners).toHaveLength(1);
    act(() => listeners[0]('background'));
    act(() => listeners[0]('active'));
    await t.move(5, { index: 4 });
    expect(await t.chars()).toBe(0);

    await t.move(5, { index: 5 }); // 之后的一章不受影响
    expect(await t.chars()).toBe(3000);
  });

  it('does nothing without chapters', async () => {
    const gateway = new InMemorySettingsGateway();
    renderHook(() => usePaceTracker({ gateway, chapters: null, currentChapterIndex: 0, paused: false }));
    await act(async () => {});
    expect(await gateway.read()).toBeNull();
  });
});
