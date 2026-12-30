/**
 * 番外「先替对方算账」的几种做法（2026-12-29 只跑算账的对照实验）。
 *
 * **线上没接**：runTurn 照旧走 run.ts 的 runWeigh（一份、Pro 不思考）。这里的东西只给
 * scripts/roleplay-eval 的 `--weigh-only` 和单测用；哪种赢了，下一步再接进 runTurn。
 *
 *  - base：和线上一样，一份。
 *  - think：同一份提示词，Pro + 低强度思考。
 *  - single：算一份 → 把关 → 退回就带着缘故从头重算一次 → 重算的直接用（不再审）。
 *  - pair：同时算两份 → 把关对照着挑（先后随机排）→ 两份都退回才带着缘故重算一次 → 直接用。
 *  - tweak：一份，换 tweak 那份提示词（见 prompts.ts 的 WeighPromptOptions）。
 *  - knows：一份，现状提示词 + 半句知情边界（12-29「软在哪一步」，见 WeighPromptOptions.knows）。
 *
 * 出错的规矩照线上「算账出错就当没有、不挡正文」：算账全错是空串；把关出错当过（挑第一份）；
 * 重算出错退回去用审之前的那份。每一步记下用时和出错原因，给实验报告用。
 */

import type { AiConfig } from '../ai/config';
import { complete, isDeepSeek, resolveModel, FINE_MODEL, type GenModel } from './engine';
import { parseWeighReview, weighMessages, weighReviewMessages, type PromptContext } from './prompts';
import { stripWeighLines } from './run';
import type { RoleplayTurn } from './types';

export type WeighVariant = 'base' | 'think' | 'single' | 'pair' | 'tweak' | 'knows';
export const WEIGH_VARIANTS: readonly WeighVariant[] = ['base', 'think', 'single', 'pair', 'tweak', 'knows'];

/** 把关：短 JSON，温度低一点，判得稳。 */
const REVIEW_MAX_TOKENS = 600;
const REVIEW_TEMPERATURE = 0.3;
/** 开思考的算账：思考的字数算在 max_tokens 里，给足。 */
const THINK_MAX_TOKENS = 8000;

/** 各步用的模型。draft 和线上算账完全一样；别家服务一律照读者配置的模型、不加参数。 */
export function weighVariantModel(config: AiConfig, kind: 'draft' | 'draft-think' | 'review'): GenModel {
  const base = resolveModel(config, 'fast', 'weigh');
  if (kind === 'draft') return base;
  if (!isDeepSeek(config.baseUrl)) return kind === 'review' ? { ...base, maxTokens: REVIEW_MAX_TOKENS, temperature: REVIEW_TEMPERATURE } : base;
  const pro = { ...config, model: FINE_MODEL };
  if (kind === 'draft-think') return { config: pro, extraBody: { thinking: { type: 'enabled' }, reasoning_effort: 'low' }, maxTokens: THINK_MAX_TOKENS, thinking: true };
  return { config: pro, extraBody: { thinking: { type: 'disabled' } }, maxTokens: REVIEW_MAX_TOKENS, temperature: REVIEW_TEMPERATURE, thinking: false };
}

export interface WeighStep {
  kind: 'draft' | 'review' | 'redo';
  /** 算账：删过引号台词的账；把关：原样的回答。 */
  text: string;
  ms: number;
  error?: string;
}

export interface WeighVariantResult {
  variant: WeighVariant;
  /** 最后交给写正文的那份（空串 = 算账全错，当没有）。 */
  text: string;
  steps: WeighStep[];
  /** 被退回、重算过一次。 */
  redone: boolean;
  /** single：1 过 / 0 退回；pair：挑中原来的第几份（1 / 2）/ 0 都退回。没审过就没有。 */
  pick?: 0 | 1 | 2;
  /** 把关说的缘故。 */
  why?: string;
  /** 把关的回答解得出来。 */
  reviewOk?: boolean;
}

interface Deps {
  config: AiConfig;
  fetchPlain?: typeof fetch;
}

async function timed(kind: WeighStep['kind'], fn: () => Promise<string>): Promise<WeighStep> {
  const t0 = Date.now();
  try {
    return { kind, text: await fn(), ms: Date.now() - t0 };
  } catch (e) {
    return { kind, text: '', ms: Date.now() - t0, error: e instanceof Error ? e.message || e.name : String(e) };
  }
}

export async function runWeighVariant(
  deps: Deps,
  ctx: PromptContext,
  turns: RoleplayTurn[],
  variant: WeighVariant,
  opts: { signal?: AbortSignal; random?: () => number } = {},
): Promise<WeighVariantResult> {
  const { signal } = opts;
  const random = opts.random ?? Math.random;
  const ask = async (model: GenModel, messages: ReturnType<typeof weighMessages>) =>
    (await complete({ model, messages, signal, fetchPlain: deps.fetchPlain })).content;
  const draft = (kind: 'draft' | 'redo', redo?: string) =>
    timed(kind, async () =>
      stripWeighLines(
        await ask(
          weighVariantModel(deps.config, variant === 'think' ? 'draft-think' : 'draft'),
          weighMessages(ctx, turns, { tweak: variant === 'tweak', knows: variant === 'knows', ...(redo ? { redo } : {}) }),
        ),
      ),
    );

  if (variant === 'base' || variant === 'think' || variant === 'tweak' || variant === 'knows') {
    const s = await draft('draft');
    return { variant, text: s.error ? '' : s.text, steps: [s], redone: false };
  }

  const drafts = variant === 'pair' ? await Promise.all([draft('draft'), draft('draft')]) : [await draft('draft')];
  const steps: WeighStep[] = [...drafts];
  const good = drafts.filter((d) => !d.error && d.text.trim());
  if (good.length === 0) return { variant, text: '', steps, redone: false };

  // 两份时先后随机排，防把关的偏爱排在前面的；shown[i] 是原来的第几份。
  const pairUp = good.length === 2;
  const swap = pairUp && random() < 0.5;
  const shown = pairUp ? (swap ? [good[1], good[0]] : [good[0], good[1]]) : [good[0]];
  const review = await timed('review', () => ask(weighVariantModel(deps.config, 'review'), weighReviewMessages(ctx, turns, shown.map((d) => d.text))));
  steps.push(review);
  if (review.error) return { variant, text: good[0].text, steps, redone: false, reviewOk: false };

  const verdict = parseWeighReview(review.text, pairUp ? 2 : 1);
  const original = (d: WeighStep) => (drafts.indexOf(d) + 1) as 1 | 2;
  if (verdict.pick !== 0) {
    const chosen = pairUp ? shown[verdict.pick - 1] : good[0];
    const pick = pairUp ? original(chosen) : 1;
    return { variant, text: chosen.text, steps, redone: false, pick, why: verdict.why, reviewOk: verdict.ok };
  }
  const redo = await draft('redo', verdict.why || '账没算周全。');
  steps.push(redo);
  const text = !redo.error && redo.text.trim() ? redo.text : good[0].text;
  return { variant, text, steps, redone: true, pick: 0, why: verdict.why, reviewOk: verdict.ok };
}
