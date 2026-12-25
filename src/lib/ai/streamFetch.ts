/**
 * 取一个「响应体可以边到边读」的 fetch。
 *
 * React Native 自带的 fetch 拿不到 `response.body`，流式回答要用 expo 自带的 `expo/fetch`
 *（原生模块在 expo 核心包里，纯 JS 更新即可用）。惰性 require + 兜底：任何环境下拿不到
 * 就返回 null，调用方退回全局 fetch——chatStream 会改用一次性读全文，功能不受影响，只是不逐字显示。
 */
export function getStreamingFetch(): typeof fetch | null {
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const mod = require('expo/fetch') as { fetch?: unknown };
    return typeof mod.fetch === 'function' ? (mod.fetch as typeof fetch) : null;
  } catch {
    return null;
  }
}
