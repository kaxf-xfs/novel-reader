/**
 * 长卷 · 阅读节奏：读得多快、这一章还要多久、整本书哪天读完。
 *
 * 阅读统计（lib/stats）只记了「读了多久」，没有「读了多少字」，算不出速度。
 * 这里另记一份很小的样本：每自然读完一章，记下这一章的字数和用时。
 * 跳章、把手机放下半天、往回翻重读，都不算数（见 recordAdvance 的过滤）。
 *
 * 纯函数，不依赖 react / react-native；落盘在 paceStore.ts。
 */

import { dayNumber } from '../stats/aggregate';

/** 还没测出读者自己的速度时用的估计值（字/分钟），偏保守。 */
export const DEFAULT_CPM = 500;
/** 低于或高于这个范围的样本不像是在认真读，丢掉。 */
const CPM_MIN = 150;
const CPM_MAX = 2500;
/** 一章读了这么久，多半是中途放下了手机。 */
const MAX_CHAPTER_MS = 45 * 60_000;
/** 攒够这么多样本才用读者自己的速度。 */
const MIN_SAMPLE_MS = 10 * 60_000;
const MIN_SAMPLE_CHARS = 5000;
/** 每日字数只留最近这么多天。 */
const DAY_RETENTION = 60;

export interface PaceState {
  v: 1;
  /** 累计的有效样本：读过的字数和花的时间。 */
  chars: number;
  ms: number;
  /** 本地日序号（dayNumber）→ 当天读的字数。 */
  days: Record<string, number>;
}

export const EMPTY_PACE: PaceState = Object.freeze({ v: 1, chars: 0, ms: 0, days: Object.freeze({}) }) as PaceState;

function finitePositive(v: unknown): number | null {
  return typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : null;
}

/** 从磁盘读回来的东西一律过这里；坏数据退回空状态，绝不抛错。 */
export function sanitizePace(raw: unknown): PaceState {
  if (typeof raw !== 'object' || raw === null) return EMPTY_PACE;
  const r = raw as Record<string, unknown>;
  const chars = finitePositive(r.chars);
  const ms = finitePositive(r.ms);
  if (chars === null || ms === null) return EMPTY_PACE;
  const days: Record<string, number> = {};
  if (typeof r.days === 'object' && r.days !== null && !Array.isArray(r.days)) {
    for (const [k, v] of Object.entries(r.days as Record<string, unknown>)) {
      const n = finitePositive(v);
      if (/^\d+$/.test(k) && n !== null) days[k] = n;
    }
  }
  return { v: 1, chars, ms, days };
}

/** UTF-8 里一个汉字、一个中文标点都是 3 字节。 */
export function bytesToChars(bytes: number): number {
  return bytes > 0 ? Math.round(bytes / 3) : 0;
}

/** 记一次「读完一章」。不像正常阅读的样本原样返回旧状态（同一个引用）。 */
export function recordAdvance(
  state: PaceState,
  sample: { chars: number; elapsedMs: number; now: number },
): PaceState {
  const { chars, elapsedMs, now } = sample;
  if (!(chars > 0) || !(elapsedMs > 0) || elapsedMs > MAX_CHAPTER_MS) return state;
  const cpm = chars / (elapsedMs / 60_000);
  if (cpm < CPM_MIN || cpm > CPM_MAX) return state;

  const today = dayNumber(now);
  const days: Record<string, number> = {};
  for (const [k, v] of Object.entries(state.days)) {
    if (today - Number(k) < DAY_RETENTION) days[k] = v;
  }
  days[String(today)] = (days[String(today)] ?? 0) + chars;
  return { v: 1, chars: state.chars + chars, ms: state.ms + elapsedMs, days };
}

/** 估算用的速度：样本够了用读者自己的，否则用默认值并标明是估的。 */
export function effectiveCpm(state: PaceState): { cpm: number; measured: boolean } {
  if (state.ms < MIN_SAMPLE_MS || state.chars < MIN_SAMPLE_CHARS) return { cpm: DEFAULT_CPM, measured: false };
  return { cpm: Math.round(state.chars / (state.ms / 60_000)), measured: true };
}

export function minutesToRead(chars: number, cpm: number): number {
  return chars > 0 && cpm > 0 ? chars / cpm : 0;
}

/** 最近 windowDays 天（含今天）平均每天读多少字；这几天一个字没读返回 null。 */
export function dailyAverageChars(state: PaceState, now: number, windowDays = 7): number | null {
  const today = dayNumber(now);
  let sum = 0;
  for (const [k, v] of Object.entries(state.days)) {
    const age = today - Number(k);
    if (age >= 0 && age < windowDays) sum += v;
  }
  return sum > 0 ? Math.round(sum / windowDays) : null;
}

/** 照这个日均还要几天读完（向上取整）；没有日均就是 null，不硬猜。 */
export function projectFinishDays(remainingChars: number, dailyChars: number | null): number | null {
  if (dailyChars === null || !(dailyChars > 0)) return null;
  return remainingChars > 0 ? Math.ceil(remainingChars / dailyChars) : 0;
}

export function formatReadTime(minutes: number): string {
  if (minutes < 1) return '不到 1 分钟';
  const rounded = Math.round(minutes);
  if (rounded < 60) return `${rounded} 分钟`;
  const hours = minutes / 60;
  if (hours < 10) return `${hours.toFixed(1).replace(/\.0$/, '')} 小时`;
  return `${Math.round(hours)} 小时`;
}

function withThousands(n: number): string {
  return String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}

export function formatChars(chars: number): string {
  if (chars < 10_000) return `${withThousands(Math.max(0, Math.round(chars)))} 字`;
  const wan = chars / 10_000;
  // 一百万字以内留一位小数（18.2 万字），再大就取整（775 万字）。
  if (wan < 100) return `${wan.toFixed(1).replace(/\.0$/, '')} 万字`;
  return `${withThousands(Math.round(wan))} 万字`;
}

/** 预计读完的日子：今天 / 明天 / 12 月 29 日 / 明年 1 月 20 日 / 2028 年 5 月。 */
export function formatFinishDate(now: number, days: number): string {
  if (days <= 0) return '今天';
  if (days === 1) return '明天';
  const base = new Date(now);
  const d = new Date(base.getFullYear(), base.getMonth(), base.getDate() + days);
  const yearGap = d.getFullYear() - base.getFullYear();
  if (yearGap >= 2 || days > 365) return `${d.getFullYear()} 年 ${d.getMonth() + 1} 月`;
  const md = `${d.getMonth() + 1} 月 ${d.getDate()} 日`;
  return yearGap === 1 ? `明年 ${md}` : md;
}
