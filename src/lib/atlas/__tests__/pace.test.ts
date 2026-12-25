/* @jest-environment node */
import {
  DEFAULT_CPM,
  EMPTY_PACE,
  bytesToChars,
  dailyAverageChars,
  effectiveCpm,
  formatChars,
  formatFinishDate,
  formatReadTime,
  minutesToRead,
  projectFinishDays,
  recordAdvance,
  sanitizePace,
} from '../pace';
import { dayNumber } from '../../stats/aggregate';

const MIN = 60_000;
const NOW = new Date(2026, 11, 24, 21, 0, 0).getTime(); // 2026-12-24 21:00 本地时间

describe('bytesToChars', () => {
  it('estimates Chinese characters as bytes / 3', () => {
    expect(bytesToChars(9000)).toBe(3000);
    expect(bytesToChars(0)).toBe(0);
    expect(bytesToChars(-5)).toBe(0);
  });
});

describe('recordAdvance', () => {
  it('accumulates a plausible chapter read', () => {
    const s = recordAdvance(EMPTY_PACE, { chars: 3000, elapsedMs: 5 * MIN, now: NOW });
    expect(s.chars).toBe(3000);
    expect(s.ms).toBe(5 * MIN);
    expect(s.days[String(dayNumber(NOW))]).toBe(3000);
  });

  it('ignores a chapter that was skipped through (implausibly fast)', () => {
    expect(recordAdvance(EMPTY_PACE, { chars: 3000, elapsedMs: 2000, now: NOW })).toBe(EMPTY_PACE);
  });

  it('ignores a chapter left open for ages (phone put down)', () => {
    expect(recordAdvance(EMPTY_PACE, { chars: 3000, elapsedMs: 50 * MIN, now: NOW })).toBe(EMPTY_PACE);
    // 没超过时长上限，但慢得不像在读
    expect(recordAdvance(EMPTY_PACE, { chars: 600, elapsedMs: 30 * MIN, now: NOW })).toBe(EMPTY_PACE);
  });

  it('ignores empty or negative input', () => {
    expect(recordAdvance(EMPTY_PACE, { chars: 0, elapsedMs: 5 * MIN, now: NOW })).toBe(EMPTY_PACE);
    expect(recordAdvance(EMPTY_PACE, { chars: 3000, elapsedMs: 0, now: NOW })).toBe(EMPTY_PACE);
  });

  it('adds same-day reads together and keeps days apart', () => {
    let s = recordAdvance(EMPTY_PACE, { chars: 3000, elapsedMs: 5 * MIN, now: NOW });
    s = recordAdvance(s, { chars: 2000, elapsedMs: 4 * MIN, now: NOW + 10 * MIN });
    s = recordAdvance(s, { chars: 4000, elapsedMs: 6 * MIN, now: NOW + 86_400_000 });
    expect(s.days[String(dayNumber(NOW))]).toBe(5000);
    expect(s.days[String(dayNumber(NOW) + 1)]).toBe(4000);
    expect(s.chars).toBe(9000);
  });

  it('drops day buckets older than the retention window', () => {
    let s = recordAdvance(EMPTY_PACE, { chars: 3000, elapsedMs: 5 * MIN, now: NOW - 120 * 86_400_000 });
    s = recordAdvance(s, { chars: 3000, elapsedMs: 5 * MIN, now: NOW });
    expect(Object.keys(s.days)).toEqual([String(dayNumber(NOW))]);
    // 累计速度样本不受影响
    expect(s.chars).toBe(6000);
  });
});

describe('effectiveCpm', () => {
  it('falls back to the default until there is enough of the reader’s own data', () => {
    expect(effectiveCpm(EMPTY_PACE)).toEqual({ cpm: DEFAULT_CPM, measured: false });
    const thin = recordAdvance(EMPTY_PACE, { chars: 3000, elapsedMs: 5 * MIN, now: NOW });
    expect(effectiveCpm(thin)).toEqual({ cpm: DEFAULT_CPM, measured: false });
  });

  it('uses the measured speed once enough has been read', () => {
    let s = EMPTY_PACE;
    for (let i = 0; i < 6; i++) s = recordAdvance(s, { chars: 3200, elapsedMs: 4 * MIN, now: NOW + i * MIN });
    expect(effectiveCpm(s)).toEqual({ cpm: 800, measured: true });
  });
});

describe('minutesToRead', () => {
  it('divides characters by speed', () => {
    expect(minutesToRead(3000, 500)).toBe(6);
    expect(minutesToRead(0, 500)).toBe(0);
    expect(minutesToRead(3000, 0)).toBe(0);
  });
});

describe('dailyAverageChars / projectFinishDays', () => {
  it('averages the last 7 days including days with no reading', () => {
    let s = recordAdvance(EMPTY_PACE, { chars: 30_000, elapsedMs: 40 * MIN, now: NOW });
    s = recordAdvance(s, { chars: 40_000, elapsedMs: 44 * MIN, now: NOW - 2 * 86_400_000 });
    expect(dailyAverageChars(s, NOW)).toBe(10_000);
  });

  it('ignores reading older than the window and returns null when there is none', () => {
    const old = recordAdvance(EMPTY_PACE, { chars: 30_000, elapsedMs: 40 * MIN, now: NOW - 9 * 86_400_000 });
    expect(dailyAverageChars(old, NOW)).toBeNull();
    expect(dailyAverageChars(EMPTY_PACE, NOW)).toBeNull();
  });

  it('projects whole days, rounding up, and null without a pace', () => {
    expect(projectFinishDays(95_000, 10_000)).toBe(10);
    expect(projectFinishDays(0, 10_000)).toBe(0);
    expect(projectFinishDays(95_000, null)).toBeNull();
    expect(projectFinishDays(95_000, 0)).toBeNull();
  });
});

describe('formatting', () => {
  it('formats reading time in the unit a person would say', () => {
    expect(formatReadTime(0)).toBe('不到 1 分钟');
    expect(formatReadTime(0.4)).toBe('不到 1 分钟');
    expect(formatReadTime(6.2)).toBe('6 分钟');
    expect(formatReadTime(59.6)).toBe('1 小时');
    expect(formatReadTime(90)).toBe('1.5 小时');
    expect(formatReadTime(120)).toBe('2 小时');
    expect(formatReadTime(86 * 60 + 20)).toBe('86 小时');
  });

  it('formats character counts with 万 and thousands separators', () => {
    expect(formatChars(0)).toBe('0 字');
    expect(formatChars(3420)).toBe('3,420 字');
    expect(formatChars(9999)).toBe('9,999 字');
    expect(formatChars(68_000)).toBe('6.8 万字');
    expect(formatChars(100_000)).toBe('10 万字');
    expect(formatChars(364_000)).toBe('36.4 万字');
    expect(formatChars(1_234_000)).toBe('123 万字');
    expect(formatChars(7_754_000)).toBe('775 万字');
  });

  it('formats the projected finish date relative to today', () => {
    expect(formatFinishDate(NOW, 0)).toBe('今天');
    expect(formatFinishDate(NOW, 1)).toBe('明天');
    expect(formatFinishDate(NOW, 5)).toBe('12 月 29 日');
    expect(formatFinishDate(NOW, 27)).toBe('明年 1 月 20 日');
    expect(formatFinishDate(NOW, 500)).toBe('2028 年 5 月');
  });
});

describe('sanitizePace', () => {
  it('returns the empty state for junk', () => {
    expect(sanitizePace(null)).toEqual(EMPTY_PACE);
    expect(sanitizePace('x')).toEqual(EMPTY_PACE);
    expect(sanitizePace({ chars: -1, ms: 'a', days: [] })).toEqual(EMPTY_PACE);
  });

  it('keeps valid numbers and drops malformed day entries', () => {
    expect(sanitizePace({ v: 1, chars: 9000, ms: 600000, days: { '20000': 3000, bad: 5, '20001': -2 } })).toEqual({
      v: 1,
      chars: 9000,
      ms: 600000,
      days: { '20000': 3000 },
    });
  });
});
