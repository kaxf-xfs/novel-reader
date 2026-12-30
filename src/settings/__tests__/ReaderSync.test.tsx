import { act, fireEvent, render } from '@testing-library/react-native';
import { AppState, type AppStateStatus } from 'react-native';

import { InMemorySettingsGateway } from '../../lib/settings/store';
import { resolveTheme } from '../../lib/settings/styles';
import { notifyDataChanged } from '../../lib/sync/dataChanged';
import { INITIAL_SYNC_STATUS, type ReaderSync, type SyncOutcome, type SyncStatus } from '../../lib/sync/syncManager';
import { AiConfigProvider } from '../AiConfigContext';
import { AiSettingsModal } from '../AiSettingsModal';
import { ReaderSyncProvider } from '../ReaderSyncContext';
import { SettingsProvider } from '../SettingsContext';
import { SyncToComputerSection, formatBytes, syncStatusText } from '../SyncToComputerSection';

/** 假的同步管理器：记下被调了什么，状态可以从外面改。 */
function fakeSync(initial: Partial<SyncStatus> = {}) {
  let status: SyncStatus = { ...INITIAL_SYNC_STATUS, ...initial };
  const listeners = new Set<(s: SyncStatus) => void>();
  const calls = { foreground: 0, changed: [] as string[], now: 0 };
  let finish: ((o: SyncOutcome) => void) | null = null;
  const set = (patch: Partial<SyncStatus>) => {
    status = { ...status, ...patch };
    listeners.forEach((l) => l(status));
  };
  const sync: ReaderSync = {
    notifyChanged: (reason) => {
      calls.changed.push(reason ?? '');
    },
    onForeground: () => {
      calls.foreground += 1;
    },
    syncNow: () => {
      calls.now += 1;
      set({ syncing: true });
      return new Promise<SyncOutcome>((resolve) => {
        finish = resolve;
      });
    },
    getStatus: () => status,
    subscribe: (l) => {
      listeners.add(l);
      return () => {
        listeners.delete(l);
      };
    },
    hydrate: () => undefined,
    dispose: () => undefined,
  };
  return { sync, calls, set, finish: (o: SyncOutcome) => finish?.(o) };
}

/** 接管 AppState：能设当前状态、能发「切前后台」事件。 */
function mockAppState(current: AppStateStatus) {
  const handlers = new Set<(s: AppStateStatus) => void>();
  const original = AppState.currentState;
  Object.defineProperty(AppState, 'currentState', { configurable: true, get: () => current });
  const spy = jest.spyOn(AppState, 'addEventListener').mockImplementation(((_type: string, handler: (s: AppStateStatus) => void) => {
    handlers.add(handler);
    return { remove: () => handlers.delete(handler) };
  }) as never);
  return {
    emit(next: AppStateStatus) {
      current = next;
      handlers.forEach((h) => h(next));
    },
    handlers,
    restore() {
      spy.mockRestore();
      Object.defineProperty(AppState, 'currentState', { configurable: true, writable: true, value: original });
    },
  };
}

const theme = resolveTheme('dark');

describe('ReaderSyncProvider', () => {
  it('App 在前台启动：过 3 秒算一次「回到前台」；之后每次切回前台再算一次，切去后台不算', () => {
    jest.useFakeTimers();
    const app = mockAppState('active');
    const f = fakeSync();
    const view = render(<ReaderSyncProvider sync={f.sync}>{null}</ReaderSyncProvider>);
    expect(f.calls.foreground).toBe(0);
    jest.advanceTimersByTime(2999);
    expect(f.calls.foreground).toBe(0);
    jest.advanceTimersByTime(1);
    expect(f.calls.foreground).toBe(1);

    app.emit('inactive');
    app.emit('background');
    expect(f.calls.foreground).toBe(1);
    app.emit('active');
    expect(f.calls.foreground).toBe(2);

    view.unmount();
    expect(app.handlers.size).toBe(0);
    app.restore();
    jest.useRealTimers();
  });

  it('启动时不在前台、或者 3 秒没到就退出了：不算', () => {
    jest.useFakeTimers();
    const app = mockAppState('background');
    const f = fakeSync();
    render(<ReaderSyncProvider sync={f.sync}>{null}</ReaderSyncProvider>);
    jest.advanceTimersByTime(10_000);
    expect(f.calls.foreground).toBe(0);

    app.emit('active');
    expect(f.calls.foreground).toBe(1);
    const g = fakeSync();
    const second = render(<ReaderSyncProvider sync={g.sync}>{null}</ReaderSyncProvider>);
    second.unmount();
    jest.advanceTimersByTime(10_000);
    expect(g.calls.foreground).toBe(0);
    app.restore();
    jest.useRealTimers();
  });

  it('哪里的数据变了都转给同步；卸载后不再转', () => {
    const app = mockAppState('active');
    const f = fakeSync();
    const view = render(<ReaderSyncProvider sync={f.sync}>{null}</ReaderSyncProvider>);
    notifyDataChanged('repo:putCodex');
    notifyDataChanged('roleplay:saveSession');
    expect(f.calls.changed).toEqual(['repo:putCodex', 'roleplay:saveSession']);
    view.unmount();
    notifyDataChanged('chat:save');
    expect(f.calls.changed).toHaveLength(2);
    app.restore();
  });
});

describe('SyncToComputerSection', () => {
  it('没接同步：整节不画', () => {
    const { queryByTestId } = render(<SyncToComputerSection theme={theme} />);
    expect(queryByTestId('sync-section')).toBeNull();
  });

  it('点「同步到电脑」：马上推一次，推的时候按钮变成「正在同步…」且点不了，回来后显示结果', async () => {
    const app = mockAppState('active');
    const f = fakeSync();
    const { getByTestId } = render(
      <ReaderSyncProvider sync={f.sync}>
        <SyncToComputerSection theme={theme} />
      </ReaderSyncProvider>,
    );
    expect(getByTestId('sync-status')).toHaveTextContent('还没同步过', { exact: false });
    expect(getByTestId('sync-now')).toHaveTextContent('同步到电脑');

    fireEvent.press(getByTestId('sync-now'));
    expect(f.calls.now).toBe(1);
    expect(getByTestId('sync-now')).toHaveTextContent('正在同步…');
    expect(getByTestId('sync-now')).toBeDisabled();
    fireEvent.press(getByTestId('sync-now'));
    expect(f.calls.now).toBe(1);

    await act(async () => {
      f.set({ syncing: false, lastSuccessAt: Date.now(), lastAttemptAt: Date.now(), lastBytes: 1_300_000, lastVia: 'lan' });
      f.finish({ ok: true });
    });
    expect(getByTestId('sync-now')).toHaveTextContent('同步到电脑');
    expect(getByTestId('sync-status')).toHaveTextContent('刚刚同步成功 · 1.2 MB · 走家里局域网');
    app.restore();
  });

  it('没同步上：说原因、说会自动再试、带上次成功的时间', () => {
    const app = mockAppState('active');
    const now = Date.now();
    const f = fakeSync({ lastError: '电脑没回应', lastAttemptAt: now - 3 * 60_000, lastSuccessAt: now - 2 * 3_600_000 });
    const { getByTestId } = render(
      <ReaderSyncProvider sync={f.sync}>
        <SyncToComputerSection theme={theme} />
      </ReaderSyncProvider>,
    );
    expect(getByTestId('sync-status')).toHaveTextContent('没同步上：电脑没回应（3分钟前）。稍后会自动再试。上次成功：2小时前。');
    app.restore();
  });

  it('AI 设置面板里有这一节（在「保存」下面）；没接同步时面板照旧', async () => {
    const app = mockAppState('active');
    const f = fakeSync();
    const wrap = (withSync: boolean) => {
      const modal = (
        <SettingsProvider gateway={new InMemorySettingsGateway()}>
          <AiConfigProvider gateway={new InMemorySettingsGateway()}>
            <AiSettingsModal visible onClose={() => undefined} />
          </AiConfigProvider>
        </SettingsProvider>
      );
      return render(withSync ? <ReaderSyncProvider sync={f.sync}>{modal}</ReaderSyncProvider> : modal);
    };
    const withSync = wrap(true);
    expect(await withSync.findByTestId('sync-now')).toBeTruthy();
    withSync.unmount();

    const without = wrap(false);
    expect(await without.findByTestId('ai-save')).toBeTruthy();
    expect(without.queryByTestId('sync-section')).toBeNull();
    app.restore();
  });
});

describe('syncStatusText', () => {
  const now = new Date(2026, 11, 30, 12, 0, 0).getTime();
  it('各种状态各一句', () => {
    expect(syncStatusText({ ...INITIAL_SYNC_STATUS, syncing: true }, now).line).toBe('正在把数据推到电脑，数据多的话要等一会儿。');
    expect(syncStatusText({ ...INITIAL_SYNC_STATUS, syncing: true, lastError: '电脑没回应', lastSuccessAt: now - 3_600_000 }, now)).toEqual({ line: '上一次：1小时前同步成功', failed: false });
    expect(syncStatusText(INITIAL_SYNC_STATUS, now).line).toBe('还没同步过。连得上电脑时会自动同步。');
    expect(syncStatusText({ ...INITIAL_SYNC_STATUS, lastSuccessAt: now - 5 * 60_000, lastBytes: 20_000, lastVia: 'tunnel' }, now).line).toBe('5分钟前同步成功 · 20 KB · 走隧道');
    expect(syncStatusText({ ...INITIAL_SYNC_STATUS, lastError: '手机没连上网', lastAttemptAt: now - 1000 }, now)).toEqual({
      line: '没同步上：手机没连上网（刚刚）。稍后会自动再试。',
      failed: true,
    });
  });

  it('大小：不到 1 MB 用 KB，至少显示 1 KB', () => {
    expect(formatBytes(300)).toBe('1 KB');
    expect(formatBytes(512_000)).toBe('500 KB');
    expect(formatBytes(3 * 1024 * 1024 + 500_000)).toBe('3.5 MB');
  });
});
