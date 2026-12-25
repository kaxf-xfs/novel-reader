/** AI 写作功能区：界面上数字、时间的统一写法。 */

/** 字数：不到一万直接写，过万用「万」。 */
export function formatCharCount(n: number): string {
  if (!Number.isFinite(n) || n <= 0) return '0 字';
  if (n < 10_000) return `${Math.round(n).toLocaleString('en-US')} 字`;
  const wan = n / 10_000;
  return `${wan >= 100 ? Math.round(wan) : wan.toFixed(1).replace(/\.0$/, '')} 万字`;
}

/** 用时：1 分 05 秒 / 42 秒。 */
export function formatElapsed(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  if (s < 60) return `${s} 秒`;
  return `${Math.floor(s / 60)} 分 ${String(s % 60).padStart(2, '0')} 秒`;
}

/** 相对时间：刚刚 / 12 分钟前 / 3 小时前 / 昨天 / 5 天前 / 12月3日 / 2025年12月3日。 */
export function formatWhen(ts: number | string | undefined, now: number = Date.now()): string {
  const t = typeof ts === 'string' ? Date.parse(ts) : ts;
  if (!t || Number.isNaN(t)) return '';
  const diff = now - t;
  if (diff < 60_000) return '刚刚';
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)} 分钟前`;
  if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)} 小时前`;
  const days = Math.floor(diff / 86_400_000);
  if (days === 1) return '昨天';
  if (days < 7) return `${days} 天前`;
  const d = new Date(t);
  const sameYear = d.getFullYear() === new Date(now).getFullYear();
  return sameYear ? `${d.getMonth() + 1}月${d.getDate()}日` : `${d.getFullYear()}年${d.getMonth() + 1}月${d.getDate()}日`;
}

/** 花费：不到一美分写 4 位小数。 */
export function formatUsd(n: number | undefined): string {
  if (typeof n !== 'number' || !Number.isFinite(n) || n <= 0) return '$0';
  return `$${n < 0.01 ? n.toFixed(4) : n.toFixed(2)}`;
}

/** 存档名里常见的「存档 #12」→ 序号 12（用来排头像上的数字）；不是这个格式返回 null。 */
export function saveOrdinal(name: string): number | null {
  const m = /^存档\s*#(\d+)$/.exec(name.trim());
  return m ? Number(m[1]) : null;
}
