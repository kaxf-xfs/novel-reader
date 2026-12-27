/**
 * 入戏：还在写的存档的状态机，住在这里（模块级），不跟着页面走。
 *
 * 为什么：番外精档一段要一两分钟。状态机原来挂在存档页上，退回首页、关掉入戏回去看书，
 * 这一轮就被停掉。现在页面只是「挂上去看」：离开时它还在写，就留在这里接着写完、自己落盘；
 * 再打开这一档，拿到的是同一台状态机，正在出的字接着往下长。写完而且没有页面挂着，就从这里拿掉。
 *
 * 顺带两件和「写的时候别断」有关的事：
 *  - 有任何一档在写，屏幕就不自动锁（和创作区写正文用的同一套 keep-awake）。
 *    手机默认 30 秒没碰就锁屏，一锁屏 iOS 就把连接掐了。
 *  - App 去了后台（按电源键锁屏、切到别的 App）时告诉正在写的状态机：之后断了，
 *    出错那一句说清楚是这个原因，并给「接着写」。
 */
import { AppState, type NativeEventSubscription } from 'react-native';

import { setKeepAwake } from '../../lib/keepAwake';
import type { ControllerEnv, RoleplayController } from '../../lib/roleplay/controller';

export const KEEP_AWAKE_TAG = 'roleplay-writing';

export interface LiveSession {
  id: string;
  bookId: string;
  controller: RoleplayController;
  /** 状态机每次用依赖时从这里现取：重新挂上的页面把最新的环境放进来。 */
  envRef: { current: ControllerEnv };
}

interface Entry {
  live: LiveSession;
  /** 有几个页面挂着。 */
  attached: number;
  off: () => void;
}

const entries = new Map<string, Entry>();
let awake = false;
let appState: NativeEventSubscription | null = null;

function writing(c: RoleplayController): boolean {
  const s = c.getState();
  return s.busy || s.cardsBusy;
}

function refresh(): void {
  const any = [...entries.values()].some((e) => writing(e.live.controller));
  if (any !== awake) {
    awake = any;
    setKeepAwake(KEEP_AWAKE_TAG, any);
  }
  if (entries.size > 0 && !appState) {
    appState = AppState.addEventListener('change', (next) => {
      if (next !== 'background') return;
      for (const e of entries.values()) e.live.controller.noteBackground();
    });
  } else if (entries.size === 0 && appState) {
    appState.remove();
    appState = null;
  }
}

function dropIfDone(id: string): void {
  const e = entries.get(id);
  if (e && e.attached <= 0 && !writing(e.live.controller)) {
    e.off();
    entries.delete(id);
  }
}

/** 这一档还在（在写，或有页面挂着）的状态机。 */
export function getLiveSession(id: string): LiveSession | undefined {
  return entries.get(id)?.live;
}

/** 页面挂上来。同一档换了一台状态机（不该发生）就以新的为准。 */
export function attachLiveSession(live: LiveSession): void {
  let e = entries.get(live.id);
  if (e && e.live !== live) {
    e.off();
    entries.delete(live.id);
    e = undefined;
  }
  if (!e) {
    const id = live.id;
    e = {
      live,
      attached: 0,
      off: live.controller.subscribe(() => {
        dropIfDone(id);
        refresh();
      }),
    };
    entries.set(id, e);
  }
  e.attached += 1;
  refresh();
}

/** 页面离开。还在写就留着接着写，写完自己拿掉。 */
export function detachLiveSession(live: LiveSession): void {
  const e = entries.get(live.id);
  if (!e || e.live !== live) return;
  e.attached = Math.max(0, e.attached - 1);
  dropIfDone(live.id);
  refresh();
}

/** 停下这一档在写的东西，等它收尾（收尾时会存一次档）。删存档之前用：不然刚删掉又被存回来。 */
export async function stopAndSettle(controller: RoleplayController, waitMs = 3000): Promise<void> {
  controller.stop();
  for (let waited = 0; waited < waitMs; waited += 50) {
    if (!writing(controller)) return;
    await new Promise((r) => setTimeout(r, 50));
  }
}

/** 测试用：停掉、清空。 */
export function __resetLiveSessions(): void {
  for (const e of entries.values()) {
    e.live.controller.stop();
    e.off();
  }
  entries.clear();
  refresh();
  awake = false;
}
