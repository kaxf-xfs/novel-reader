/**
 * 入戏：把一个存档的状态机（RoleplayController）接到 React 上。
 *
 * 状态机住在 hook 里而不是界面里：切到小传页、收起键盘、列表重渲染都不会打断正在写的一轮；
 * 换了存档或离开入戏（卸载）才停掉在途的请求。
 */
import { useEffect, useMemo, useRef, useState } from 'react';

import { RoleplayController, type ControllerEnv, type ControllerState } from '../../lib/roleplay/controller';
import type { RoleplaySession } from '../../lib/roleplay/types';

export interface RoleplaySessionHandle extends ControllerState {
  controller: RoleplayController;
}

/**
 * @param session 要打开的存档（新开的或从磁盘读回来的）。换一个 id 就换一台状态机。
 * @param env     书、读到的位置、依赖。每次渲染都可以是新对象，内部用 ref 取最新的。
 */
export function useRoleplaySession(session: RoleplaySession, env: ControllerEnv): RoleplaySessionHandle {
  const envRef = useRef(env);
  envRef.current = env;

  const controller = useMemo(
    () =>
      new RoleplayController(
        {
          getDeps: () => envRef.current.getDeps(),
          book: env.book,
          chapters: env.chapters,
          getPos: () => envRef.current.getPos(),
          codexNotesFor: (name) => envRef.current.codexNotesFor?.(name),
          now: env.now,
          flushMs: env.flushMs,
        },
        session,
      ),
    // 只在换存档 / 换书时重建；env 的其余部分走 ref。
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [session.id, env.book.id],
  );

  const [state, setState] = useState<ControllerState>(() => controller.getState());

  useEffect(() => {
    setState(controller.getState());
    const off = controller.subscribe(setState);
    return () => {
      off();
      // 只停在途的请求，不把状态机作废：开发模式下 effect 会被多跑一遍，作废了就再也发不出去。
      controller.stop();
    };
  }, [controller]);

  return { ...state, controller };
}
