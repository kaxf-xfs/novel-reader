/**
 * 入戏弹层里的「层」：
 *
 * 1. 返回栈（useBackLayer）：左边缘右滑、安卓返回键都先退最上面那一层（浮层 → 小传 → 存档页 → 首页），
 *    最外层才关掉入戏。和图鉴「人物卡先回列表、列表上才关」是同一个规矩。
 *    哪一层开着，就在开着的时候登记一个「退一层」；后开的在上面。
 *
 * 2. 浮层出口（OverlayHost / InOverlay）：入戏本身是全屏原生 Modal，里面再开原生 Modal
 *    （Sheet、排版面板）在 iOS 上出过关不掉、整个卡死的问题。所以里面的浮层都画在同一层：
 *    InOverlay 把内容交给弹层最外面的 OverlayHost 去画，盖住整个弹层（包括导航栏），
 *    不受它在页面里嵌得多深的影响。
 */
import { createContext, Fragment, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { StyleSheet, View } from 'react-native';

// ── 返回栈 ───────────────────────────────────────────────────────────────

export interface BackStack {
  /** 登记一层，返回撤销函数。 */
  push(onBack: () => void): () => void;
  /** 退最上面那一层；没有登记的层就返回 false（交给外面关弹层）。 */
  back(): boolean;
}

export function createBackStack(): BackStack {
  const stack: { onBack: () => void }[] = [];
  return {
    push(onBack) {
      const entry = { onBack };
      stack.push(entry);
      return () => {
        const i = stack.indexOf(entry);
        if (i >= 0) stack.splice(i, 1);
      };
    },
    back() {
      const top = stack[stack.length - 1];
      if (!top) return false;
      top.onBack();
      return true;
    },
  };
}

const BackCtx = createContext<BackStack | null>(null);
export const BackStackProvider = BackCtx.Provider;

/**
 * active 为真的这段时间里登记一层，退这一层时调 onBack。
 * onBack 每次渲染都可以是新函数（内部取最新的），不会因此重新登记、改变层的先后。
 */
export function useBackLayer(active: boolean, onBack: () => void): void {
  const stack = useContext(BackCtx);
  const latest = useRef(onBack);
  latest.current = onBack;
  useEffect(() => {
    if (!active || !stack) return;
    return stack.push(() => latest.current());
  }, [active, stack]);
}

// ── 浮层出口 ─────────────────────────────────────────────────────────────

type SetOverlay = (key: string, node: ReactNode | null) => void;
const OverlayCtx = createContext<SetOverlay | null>(null);

/** 放在弹层最外面：children 照常画，InOverlay 交过来的浮层画在它们上面、盖满这一层。 */
export function OverlayHost({ children }: { children: ReactNode }) {
  const [nodes, setNodes] = useState<Record<string, ReactNode>>({});
  const set = useCallback<SetOverlay>((key, node) => {
    setNodes((cur) => {
      if (node == null) {
        if (!(key in cur)) return cur;
        const next = { ...cur };
        delete next[key];
        return next;
      }
      return { ...cur, [key]: node };
    });
  }, []);
  const entries = Object.entries(nodes);
  return (
    <OverlayCtx.Provider value={set}>
      <View style={styles.flex}>
        {children}
        {entries.length > 0 && (
          <View style={StyleSheet.absoluteFill} pointerEvents="box-none">
            {entries.map(([k, n]) => (
              <Fragment key={k}>{n}</Fragment>
            ))}
          </View>
        )}
      </View>
    </OverlayCtx.Provider>
  );
}

let seq = 0;

/**
 * 把 children 交给最近的 OverlayHost 去画（盖满整个弹层）；外面没有 OverlayHost 就原地画。
 * 只在自己重新渲染时把最新的内容交过去：OverlayHost 自己的更新不会让页面重渲染，不会来回打转。
 *
 * 注意内容是晚一拍才到的（提交后的 layout effect 里才交过去）。所以 children 里**不要放
 * 状态在外面的受控输入框**（value 由 InOverlay 外面的 state 给）：输入框会先拿着旧 value 重渲染一次，
 * RN 把旧文字写回原生，iOS 中文拼音组字被打断。输入框的状态放进 children 自己的组件里，
 * 或者用不受控的（StoryCards.tsx 的 StepForm）。见 docs/reports/2026-12-31-roleplay-input-ime.md。
 */
export function InOverlay({ children }: { children: ReactNode }) {
  const set = useContext(OverlayCtx);
  const key = useMemo(() => `overlay-${(seq += 1)}`, []);
  useLayoutEffect(() => {
    set?.(key, children);
  });
  useLayoutEffect(() => () => set?.(key, null), [set, key]);
  return set ? null : <>{children}</>;
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
});
