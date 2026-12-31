/**
 * 内容审核挡章的兜底（2026-12-30，图鉴第二轮）：换哪个模型、最多换几次、花了多少。
 *
 * 新书实跑 213 章里有 15 章小结被挡（空回复，或者正文明明够长却只回「（本章没有正文）」），
 * 原来整本会卡在那一章。用户定的做法：先换 DeepSeek Pro；Pro 也不行就去掉「已知人物」背景再试一次；
 * 还不行记占位、接着做下一章（见 docs/reports/2026-12-30-atlas-round2-1a-review.md §2）。
 */

import { FINE_MODEL, isDeepSeek } from '../roleplay/engine';
import type { AiConfig } from './config';

/** 一次整理最多换 Pro 这么多次（小结、弧小结、抽取合计）。到了就停用 Pro，剩下的记占位。 */
export const PRO_FALLBACK_LIMIT = 60;

/**
 * 换 Pro 一次大约多花多少（美元，非高峰标价；工作日高峰翻倍）。只用来在图鉴里写「多花约 $x」，不是账单。
 * 出处：docs/reports/2026-12-30-atlas-blocked-pro.md（小结每章约 $0.0018）；单章抽取按同一量级估。
 */
export const PRO_SUMMARY_USD = 0.002;
export const PRO_EXTRACT_USD = 0.003;

export interface FallbackPlan {
  /** 换 Pro 用的配置；没有 Pro 可换（不是 DeepSeek、或者用户本来就设的 Pro）时是 null。 */
  proConfig: AiConfig | null;
  /** 没有 Pro 可换时，原模型先原样重试一次（不是 DeepSeek 的才这样；本来就是 Pro 的不原样重发）。 */
  retrySame: boolean;
}

export function fallbackPlan(config: AiConfig): FallbackPlan {
  if (!isDeepSeek(config.baseUrl)) return { proConfig: null, retrySame: true };
  if (config.model === FINE_MODEL) return { proConfig: null, retrySame: false };
  return { proConfig: { ...config, model: FINE_MODEL }, retrySame: false };
}

/** 一次整理里换 Pro 的记账：次数、上限、哪些章是 Pro 做成的。 */
export class FallbackTracker {
  readonly limit: number;
  summaryCalls = 0;
  extractCalls = 0;
  /** 到过上限：有请求想换 Pro 但没换成。 */
  capHit = false;
  /** 小结是换 Pro 做成的章。 */
  readonly proIdx = new Set<number>();

  constructor(limit: number = PRO_FALLBACK_LIMIT) {
    this.limit = limit;
  }

  get calls(): number {
    return this.summaryCalls + this.extractCalls;
  }

  /** 要换 Pro 发一次请求：还有名额就记一次、返回 true；到上限返回 false（调用方记占位）。 */
  take(kind: 'summary' | 'extract'): boolean {
    if (this.calls >= this.limit) {
      this.capHit = true;
      return false;
    }
    if (kind === 'summary') this.summaryCalls += 1;
    else this.extractCalls += 1;
    return true;
  }

  /** 换 Pro 大约多花的钱（美元）。 */
  get usd(): number {
    return this.summaryCalls * PRO_SUMMARY_USD + this.extractCalls * PRO_EXTRACT_USD;
  }
}
