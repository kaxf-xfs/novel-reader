/**
 * 入戏：把一个存档的状态机（RoleplayController）接到 React 上。
 *
 * 状态机不住在页面里，住在 liveSessions（模块级）：切到小传页、收起键盘、退回首页、
 * 关掉入戏回去看书，都不会打断正在写的一轮；再打开这一档拿到的是同一台状态机。
 * 页面卸载时只是「不看了」，不停请求——要停由读者点「停下」。
 */
import { useEffect, useMemo, useState } from 'react';

import { RoleplayController, type ControllerEnv, type ControllerState } from '../../lib/roleplay/controller';
import type { RoleplaySession } from '../../lib/roleplay/types';
import { attachLiveSession, detachLiveSession, getLiveSession, type LiveSession } from './liveSessions';

export interface RoleplaySessionHandle extends ControllerState {
  controller: RoleplayController;
}

/**
 * @param session 要打开的存档（新开的或从磁盘读回来的）。这一档还有状态机在（还在写）就用那一台。
 * @param env     书、依赖。每次渲染都可以是新对象，状态机用的时候现取最新的。
 *                （位置不在这里：每个存档钉着自己的时间点，不跟着屏幕走。）
 */
export function useRoleplaySession(session: RoleplaySession, env: ControllerEnv): RoleplaySessionHandle {
  const live = useMemo((): LiveSession => {
    const existing = getLiveSession(session.id);
    if (existing && existing.bookId === env.book.id) return existing;
    const envRef = { current: env };
    const controller = new RoleplayController(
      {
        getDeps: () => envRef.current.getDeps(),
        book: env.book,
        chapters: env.chapters,
        getLimit: () => envRef.current.getLimit?.(),
        codexNotesFor: (name, pos, wholeChapter) => envRef.current.codexNotesFor?.(name, pos, wholeChapter),
        now: env.now,
        flushMs: env.flushMs,
      },
      session,
    );
    return { id: session.id, bookId: env.book.id, controller, envRef };
    // 只在换存档 / 换书时重建；env 的其余部分走 envRef。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [session.id, env.book.id]);
  // 重新挂上来的页面：之后发出的每一轮都按这一页的 AI 配置算
  live.envRef.current = env;
  const { controller } = live;

  const [state, setState] = useState<ControllerState>(() => controller.getState());

  useEffect(() => {
    attachLiveSession(live);
    setState(controller.getState());
    const off = controller.subscribe(setState);
    return () => {
      off();
      detachLiveSession(live);
    };
  }, [live, controller]);

  return { ...state, controller };
}
