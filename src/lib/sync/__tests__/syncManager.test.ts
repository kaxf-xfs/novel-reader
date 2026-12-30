import { createReaderSync, type ReaderSyncDeps, type SyncStatus } from '../syncManager';

const SEC = 1000;
const MIN = 60 * SEC;

interface Deferred {
  resolve: (via?: 'lan' | 'tunnel') => void;
  reject: (e?: unknown) => void;
}

/** 一个可以手动放行 / 弄失败的 push，外加可切换的「在不在前台」。 */
function harness(over: Partial<ReaderSyncDeps> = {}) {
  const pending: Deferred[] = [];
  const state = { foreground: true, auto: null as null | 'ok' | 'fail' | 'tunnel' };
  const push = jest.fn(() => {
    if (state.auto === 'ok') return Promise.resolve({ bytes: 100, via: 'lan' as const });
    if (state.auto === 'tunnel') return Promise.resolve({ bytes: 100, via: 'tunnel' as const });
    if (state.auto === 'fail') return Promise.reject(new Error('down'));
    return new Promise<{ bytes: number; via: 'lan' | 'tunnel' }>((resolve, reject) => {
      pending.push({ resolve: (via = 'lan') => resolve({ bytes: 100, via }), reject: (e = new Error('down')) => reject(e) });
    });
  });
  const sync = createReaderSync({
    push,
    isForeground: () => state.foreground,
    describeError: () => '电脑没回应',
    ...over,
  });
  return { sync, push, pending, state };
}

/** 让已经 resolve 的 promise 链走完。 */
const settle = async () => {
  for (let i = 0; i < 6; i++) await Promise.resolve();
};

beforeEach(() => {
  jest.useFakeTimers();
  jest.setSystemTime(new Date(2026, 11, 30, 12, 0, 0));
});

afterEach(() => {
  jest.useRealTimers();
});

describe('数据变了', () => {
  it('从第一次变化起等 30 秒推一次；这 30 秒里变多少次都只推一次', async () => {
    const h = harness();
    h.state.auto = 'ok';
    h.sync.notifyChanged('progress');
    jest.advanceTimersByTime(10 * SEC);
    h.sync.notifyChanged('progress');
    h.sync.notifyChanged('chat');
    jest.advanceTimersByTime(19 * SEC);
    expect(h.push).not.toHaveBeenCalled();
    jest.advanceTimersByTime(1 * SEC);
    expect(h.push).toHaveBeenCalledTimes(1);
  });

  it('一直在读书（进度不停地变）：每 30 秒推一次，不会越推越晚', async () => {
    const h = harness();
    h.state.auto = 'ok';
    for (let t = 0; t < 120; t += 5) {
      h.sync.notifyChanged('progress');
      jest.advanceTimersByTime(5 * SEC);
      await settle();
    }
    expect(h.push).toHaveBeenCalledTimes(4);
  });

  it('没有变化就不推', async () => {
    const h = harness();
    jest.advanceTimersByTime(60 * MIN);
    expect(h.push).not.toHaveBeenCalled();
  });

  it('同一时刻只有一个请求在路上；路上又变了，等它回来再推下一次', async () => {
    const h = harness();
    h.sync.notifyChanged();
    jest.advanceTimersByTime(30 * SEC);
    expect(h.push).toHaveBeenCalledTimes(1);

    // 请求很慢，这期间数据一直在变
    h.sync.notifyChanged();
    jest.advanceTimersByTime(5 * MIN);
    h.sync.notifyChanged();
    expect(h.push).toHaveBeenCalledTimes(1);

    h.pending[0].resolve();
    await settle();
    expect(h.push).toHaveBeenCalledTimes(1);
    jest.advanceTimersByTime(30 * SEC);
    expect(h.push).toHaveBeenCalledTimes(2);

    // 第二次回来之后没有新变化：不再推
    h.pending[1].resolve();
    await settle();
    jest.advanceTimersByTime(10 * MIN);
    expect(h.push).toHaveBeenCalledTimes(2);
  });
});

describe('只有在前台才自动推', () => {
  it('在后台时数据变了：不推，回到前台马上补上', async () => {
    const h = harness();
    h.state.auto = 'ok';
    h.state.foreground = false;
    h.sync.notifyChanged();
    jest.advanceTimersByTime(10 * MIN);
    expect(h.push).not.toHaveBeenCalled();

    h.state.foreground = true;
    h.sync.onForeground();
    expect(h.push).toHaveBeenCalledTimes(1);
  });

  it('排好了 30 秒后推，到点时已经切到后台：不推，回前台再推', async () => {
    const h = harness();
    h.state.auto = 'ok';
    h.sync.notifyChanged();
    jest.advanceTimersByTime(10 * SEC);
    h.state.foreground = false;
    jest.advanceTimersByTime(5 * MIN);
    expect(h.push).not.toHaveBeenCalled();

    h.state.foreground = true;
    h.sync.onForeground();
    expect(h.push).toHaveBeenCalledTimes(1);
  });
});

describe('回到前台', () => {
  it('从没同步过：马上推', () => {
    const h = harness();
    h.state.auto = 'ok';
    h.sync.onForeground();
    expect(h.push).toHaveBeenCalledTimes(1);
  });

  it('距上次同步不到 2 分钟、也没有新变化：不推；超过 2 分钟才推', async () => {
    const h = harness();
    h.state.auto = 'ok';
    h.sync.onForeground();
    await settle();
    expect(h.push).toHaveBeenCalledTimes(1);

    jest.advanceTimersByTime(119 * SEC);
    h.sync.onForeground();
    expect(h.push).toHaveBeenCalledTimes(1);

    jest.advanceTimersByTime(1 * SEC);
    h.sync.onForeground();
    expect(h.push).toHaveBeenCalledTimes(2);
  });

  it('上次的同步时间是从磁盘读回来的：刚同步过就不重复推', () => {
    const h = harness();
    h.state.auto = 'ok';
    h.sync.hydrate({ lastSuccessAt: Date.now() - 30 * SEC, lastBytes: 5 });
    h.sync.onForeground();
    expect(h.push).not.toHaveBeenCalled();
    expect(h.sync.getStatus().lastBytes).toBe(5);
  });

  it('已经有一个在路上：不重复发', () => {
    const h = harness();
    h.sync.onForeground();
    h.sync.onForeground();
    h.sync.onForeground();
    expect(h.push).toHaveBeenCalledTimes(1);
  });
});

describe('失败', () => {
  it('静默失败、按 1 → 2 → 5 → 15 分钟退避再试，不会疯狂重试', async () => {
    const h = harness();
    h.state.auto = 'fail';
    h.sync.onForeground();
    await settle();
    expect(h.push).toHaveBeenCalledTimes(1);
    expect(h.sync.getStatus()).toMatchObject({ syncing: false, lastError: '电脑没回应', lastSuccessAt: null });

    // 退避期间数据一直在变、也反复回前台：都不提前
    const calls: number[] = [];
    const startedAt = Date.now();
    h.push.mockImplementation(() => {
      calls.push(Math.round((Date.now() - startedAt) / SEC));
      return Promise.reject(new Error('down'));
    });
    for (let t = 0; t < 40 * 60; t += 10) {
      h.sync.notifyChanged();
      h.sync.onForeground();
      jest.advanceTimersByTime(10 * SEC);
      await settle();
    }
    // 第 1 次失败后隔 1、2、5、15、15 分钟……
    expect(calls).toEqual([60, 180, 480, 1380, 2280]);
  });

  it('失败之后没人碰手机也会自己再试（在前台时）；在后台就不试', async () => {
    const h = harness();
    h.state.auto = 'fail';
    h.sync.onForeground();
    await settle();
    jest.advanceTimersByTime(60 * SEC);
    await settle();
    expect(h.push).toHaveBeenCalledTimes(2);

    h.state.foreground = false;
    jest.advanceTimersByTime(60 * MIN);
    await settle();
    expect(h.push).toHaveBeenCalledTimes(2);
  });

  it('再试成功：退避清零，状态里的错也清掉', async () => {
    const h = harness();
    h.state.auto = 'fail';
    h.sync.onForeground();
    await settle();
    h.state.auto = 'ok';
    jest.advanceTimersByTime(60 * SEC);
    await settle();
    expect(h.push).toHaveBeenCalledTimes(2);
    expect(h.sync.getStatus()).toMatchObject({ lastError: null, lastBytes: 100, lastVia: 'lan' });
    expect(h.sync.getStatus().lastSuccessAt).toBe(Date.now());

    // 之后恢复平常的 30 秒节奏
    h.sync.notifyChanged();
    jest.advanceTimersByTime(30 * SEC);
    expect(h.push).toHaveBeenCalledTimes(3);
  });
});

describe('走隧道', () => {
  it('自动推的间隔拉长到 10 分钟（整份快照，省流量）', async () => {
    const h = harness();
    h.state.auto = 'tunnel';
    h.sync.onForeground();
    await settle();
    expect(h.push).toHaveBeenCalledTimes(1);

    for (let t = 0; t < 9 * 60 + 50; t += 10) {
      h.sync.notifyChanged();
      h.sync.onForeground();
      jest.advanceTimersByTime(10 * SEC);
      await settle();
    }
    expect(h.push).toHaveBeenCalledTimes(1);
    jest.advanceTimersByTime(10 * SEC);
    await settle();
    expect(h.push).toHaveBeenCalledTimes(2);
  });
});

describe('手动同步', () => {
  it('马上推，不管节流、退避、在不在前台；结果告诉调用方', async () => {
    const h = harness();
    h.state.auto = 'fail';
    h.sync.onForeground();
    await settle();

    h.state.foreground = false;
    await expect(h.sync.syncNow()).resolves.toEqual({ ok: false, error: '电脑没回应' });
    h.state.auto = 'ok';
    await expect(h.sync.syncNow()).resolves.toEqual({ ok: true });
    expect(h.push).toHaveBeenCalledTimes(3);
  });

  it('正好有一个在路上：等那一个，不另发', async () => {
    const h = harness();
    h.sync.onForeground();
    const manual = h.sync.syncNow();
    expect(h.push).toHaveBeenCalledTimes(1);
    h.pending[0].resolve();
    await expect(manual).resolves.toEqual({ ok: true });
  });
});

describe('状态', () => {
  it('订阅的人能看到：开始 → 成功（时间、大小、走的哪条路）', async () => {
    const h = harness();
    const seen: SyncStatus[] = [];
    const off = h.sync.subscribe((s) => seen.push(s));
    h.sync.onForeground();
    expect(seen[0]).toMatchObject({ syncing: true, lastAttemptAt: Date.now() });
    h.pending[0].resolve('tunnel');
    await settle();
    expect(seen[seen.length - 1]).toMatchObject({ syncing: false, lastSuccessAt: Date.now(), lastBytes: 100, lastVia: 'tunnel', lastError: null });

    off();
    const count = seen.length;
    void h.sync.syncNow();
    expect(seen).toHaveLength(count);
  });

  it('已经推过之后才读到的旧状态不覆盖新的', async () => {
    const h = harness();
    h.state.auto = 'ok';
    await h.sync.syncNow();
    const at = h.sync.getStatus().lastSuccessAt;
    h.sync.hydrate({ lastSuccessAt: 1, lastError: '旧的错' });
    expect(h.sync.getStatus()).toMatchObject({ lastSuccessAt: at, lastError: null });
  });

  it('dispose 之后什么都不再发', async () => {
    const h = harness();
    h.state.auto = 'ok';
    h.sync.notifyChanged();
    h.sync.dispose();
    jest.advanceTimersByTime(10 * MIN);
    h.sync.notifyChanged();
    h.sync.onForeground();
    jest.advanceTimersByTime(10 * MIN);
    expect(h.push).not.toHaveBeenCalled();
  });
});
