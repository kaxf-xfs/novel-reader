/**
 * 数据同步：「手机上的数据变了」的通知。
 *
 * 各处存储（书库、问书对话、入戏存档、设置）写完之后喊一声，同步那边听到就排一次推送。
 * 不改存储本身：给它包一层，指定的写方法成功之后通知。通知出任何错都吞掉——同步只是
 * 顺带的事，不能让它影响存东西。
 */

export type DataChangeListener = (reason: string) => void;

const listeners = new Set<DataChangeListener>();

/** 订阅。返回取消订阅的函数。 */
export function onDataChanged(listener: DataChangeListener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function notifyDataChanged(reason: string): void {
  for (const l of Array.from(listeners)) {
    try {
      l(reason);
    } catch {
      // 听的人出错不关写的人的事
    }
  }
}

/**
 * 包一层：`methods` 里列的方法调用成功（返回的 Promise 成了）之后调 notify。
 * 其余方法、属性原样透传；被包的方法的返回值、抛的错都不变。
 */
export function notifyOnWrite<T extends object>(
  target: T,
  methods: ReadonlyArray<keyof T & string>,
  reason: string,
  notify: (reason: string) => void = notifyDataChanged,
): T {
  const watched = new Set<string>(methods);
  const wrapped = new Map<string, unknown>();
  return new Proxy(target, {
    get(obj, prop) {
      const value = Reflect.get(obj, prop, obj) as unknown;
      if (typeof prop !== 'string' || typeof value !== 'function') return value;
      const cached = wrapped.get(prop);
      if (cached) return cached;
      const fn = value as (...args: unknown[]) => unknown;
      const out = watched.has(prop)
        ? (...args: unknown[]) => {
            const result = fn.apply(obj, args);
            const tell = () => {
              try {
                notify(`${reason}:${prop}`);
              } catch {
                // 同上
              }
            };
            if (result && typeof (result as Promise<unknown>).then === 'function') {
              (result as Promise<unknown>).then(tell, () => undefined);
            } else {
              tell();
            }
            return result;
          }
        : (...args: unknown[]) => fn.apply(obj, args);
      wrapped.set(prop, out);
      return out;
    },
  });
}

/** 书库里会改数据的方法。 */
export const REPO_WRITE_METHODS = [
  'addBook',
  'addChapters',
  'deleteBook',
  'updateBookTitle',
  'saveProgress',
  'addBookmark',
  'deleteBookmark',
  'addSession',
  'putSummary',
  'putCodex',
] as const;

/** 问书对话存储里会改数据的方法。 */
export const CHAT_WRITE_METHODS = ['save'] as const;

/** 入戏存储里会改数据的方法。 */
export const ROLEPLAY_WRITE_METHODS = ['saveSession', 'deleteSession', 'putDossier', 'noteFurthest', 'savePrefs'] as const;

/** 设置文件（阅读设置 / AI 设置）的写。 */
export const GATEWAY_WRITE_METHODS = ['write'] as const;
