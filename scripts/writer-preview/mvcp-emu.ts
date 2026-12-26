/**
 * 在网页预览里模拟 iOS（新架构 Fabric）的 `maintainVisibleContentPosition`。
 *
 * react-native-web 不实现这个属性，所以网页里看不到真机上「列表自己跳」的现象。这里照
 * `react-native/React/Fabric/Mounting/ComponentViews/ScrollView/RCTScrollViewComponentView.mm`
 * 的 `_prepareForMaintainVisibleScrollPosition` / `_adjustForMaintainVisibleContentPosition`
 * 写一份：
 *   - 准备：从第 minIndexForVisible 个子视图起，找第一个「下边缘在可视区顶上之下」的子视图，记下它的位置；
 *   - 每次界面提交之后：它的位置变了多少，就把滚动位置挪多少。
 * 真机上每一次 React 提交（不管是不是这个列表的）都会走一遍；这里用 MutationObserver /
 * ResizeObserver 近似「每次提交之后」。另外把所有「程序发起的滚动」（scrollTo / scrollTop 赋值）也记下来。
 *
 * 只用于复现和回归（`jump-repro.mjs`），不进 App。地址参数 `mvcp=1` 打开。
 */

export interface MvcpLogEntry {
  t: number;
  kind: 'adjust' | 'anchor-removed' | 'programmatic';
  delta?: number;
  from: number;
  to?: number;
  anchor?: string;
}

declare global {
  interface Window {
    __mvcp?: { log: MvcpLogEntry[]; enabled: boolean; attached: boolean };
    __userScroll?: boolean;
  }
}

const t0 = Date.now();

function describe(el: Element): string {
  const id = el.querySelector('[data-testid]')?.getAttribute('data-testid');
  const text = (el.textContent ?? '').replace(/\s+/g, '').slice(0, 14);
  return id ? `${id}|${text}` : text || '(空)';
}

export function installMvcpEmu(listTestId = 'story-list', enabled = true): void {
  const state = { log: [] as MvcpLogEntry[], enabled, attached: false };
  window.__mvcp = state;
  let scroller: HTMLElement | null = null;
  let anchor: { el: Element; top: number; desc: string } | null = null;
  let adjusting = false;

  const content = () => scroller?.firstElementChild as HTMLElement | null;
  const topOf = (el: Element) => el.getBoundingClientRect().top - (content()?.getBoundingClientRect().top ?? 0);
  // RN 原生里纯布局的 View（虚拟列表的占位、单元格外壳）会被拍平，不算子视图；网页里每个都是 div。
  // 占位块（没有内容的 div）跳过，和原生一致。
  const isSpacer = (el: Element) => el.childElementCount === 0 && !(el.textContent ?? '').trim();

  const pick = () => {
    const c = content();
    if (!scroller || !c) return;
    const y = scroller.scrollTop;
    const kids = Array.from(c.children).filter((k) => !isSpacer(k));
    // 有列表头时，VirtualizedList 传给原生的 minIndexForVisible 会 +1（跳过列表头）
    const minIdx = kids[0]?.querySelector('[data-testid="prev-chapter"]') ? 1 : 0;
    anchor = null;
    for (let i = minIdx; i < kids.length; i += 1) {
      const k = kids[i];
      const top = topOf(k);
      if (top + k.getBoundingClientRect().height > y || i === kids.length - 1) {
        anchor = { el: k, top, desc: describe(k) };
        return;
      }
    }
  };

  const adjust = () => {
    if (!scroller || adjusting) return;
    if (!state.enabled) {
      pick();
      return;
    }
    if (anchor && !anchor.el.isConnected) {
      // 真机上：被卸载的视图进了回收池，常常在同一次提交里被别的单元格复用，位置变成新单元格的——
      // 这时挪动的距离是随机的。网页里没有回收池，只记一笔。
      state.log.push({ t: Date.now() - t0, kind: 'anchor-removed', from: Math.round(scroller.scrollTop), anchor: anchor.desc });
    } else if (anchor) {
      const d = topOf(anchor.el) - anchor.top;
      if (Math.abs(d) > 0.5) {
        const from = scroller.scrollTop;
        adjusting = true;
        scroller.scrollTop = from + d;
        adjusting = false;
        state.log.push({ t: Date.now() - t0, kind: 'adjust', delta: Math.round(d), from: Math.round(from), to: Math.round(scroller.scrollTop), anchor: anchor.desc });
      }
    }
    pick();
  };

  // 列表组件到底有没有传 maintainVisibleContentPosition：顺着 React 内部的 fiber 往上找
  const hasMvcp = (el: HTMLElement): boolean => {
    const key = Object.keys(el).find((k) => k.startsWith('__reactFiber'));
    let f = key ? (el as unknown as Record<string, { return?: unknown; memoizedProps?: Record<string, unknown> }>)[key] : undefined;
    for (let i = 0; f && i < 40; i += 1) {
      if (f.memoizedProps && f.memoizedProps.maintainVisibleContentPosition) return true;
      f = f.return as typeof f;
    }
    return false;
  };

  const attach = (el: HTMLElement) => {
    scroller = el;
    state.attached = true;
    state.enabled = enabled && hasMvcp(el);
    // 程序发起的滚动：记下来（真机上 scrollToEnd / scrollToOffset 也是这样把读者拉走的）
    const proto = Object.getPrototypeOf(el) as HTMLElement;
    const desc = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollTop')!;
    Object.defineProperty(el, 'scrollTop', {
      configurable: true,
      get() {
        return desc.get!.call(this);
      },
      set(v: number) {
        if (!adjusting && !(window as unknown as { __userScroll?: boolean }).__userScroll) {
          state.log.push({ t: Date.now() - t0, kind: 'programmatic', from: Math.round(desc.get!.call(this)), to: Math.round(v) });
        }
        desc.set!.call(this, v);
      },
    });
    // react-native-web 会把自己的 scrollTo({x, y}) 挂在节点上：包住现成的那个，不能换成浏览器原生的
    const origScrollTo = (el.scrollTo ?? proto.scrollTo).bind(el) as (...a: unknown[]) => void;
    el.scrollTo = ((...a: unknown[]) => {
      const arg = a[0] as ScrollToOptions | number | undefined;
      const to = typeof arg === 'number' ? (a[1] as number) : (arg?.top ?? (arg as { y?: number } | undefined)?.y);
      if (!(window as unknown as { __userScroll?: boolean }).__userScroll) {
        state.log.push({ t: Date.now() - t0, kind: 'programmatic', from: Math.round(el.scrollTop), to: to === undefined ? undefined : Math.round(to) });
      }
      origScrollTo(...a);
    }) as typeof el.scrollTo;
    el.addEventListener('scroll', () => {
      if (!adjusting) pick();
    });
    const c = content();
    if (c) {
      new MutationObserver(adjust).observe(c, { childList: true, subtree: true, characterData: true, attributes: true });
      const ro = new ResizeObserver(adjust);
      ro.observe(c);
    }
    pick();
  };

  // 列表可能晚挂载、也可能被换掉（key 变了）：一直盯着
  new MutationObserver(() => {
    const el = document.querySelector<HTMLElement>(`[data-testid="${listTestId}"]`);
    if (el && el !== scroller) attach(el);
  }).observe(document.body, { childList: true, subtree: true });
}
