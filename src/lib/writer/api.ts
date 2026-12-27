/**
 * AI 写作功能区：后端接口一览（薄封装，只管路径和形状）。
 *
 * 全部是 ai-writer 现成的接口。唯一要电脑端配合的是 live 接口的 textFrom（续接正在写的正文，
 * 2026-12-26 加的），旧版电脑端不认也不影响别的功能。
 */

import type { WriterClient } from './client';
import type { SseEvent } from './sse';
import type {
  ActionOption,
  ActionPreset,
  ArcUpdate,
  Chapter,
  ChapterPlan,
  DataContext,
  DirectCard,
  DirectJob,
  DirectSave,
  DirectSaveInfo,
  DirectUserKind,
  LiveRun,
  Novel,
  NovelSession,
  PendingSnapshot,
  StartChapterBody,
  WorkflowRun,
} from './types';

const q = encodeURIComponent;
const ctxQuery = (ctx: DataContext) => `novelId=${q(ctx.novelId)}&sessionId=${q(ctx.sessionId)}`;

/** 写正文时流里一直有字；审读、出卡这些步骤可能安静一两分钟。 */
const PHASE1_IDLE_MS = 150_000;
/** 出卡（尤其是 Opus 出卡）整批可能安静好几分钟，后台有 10 秒一次的心跳但不是每条路都有。 */
const PHASE2_IDLE_MS = 6 * 60_000;

export interface StreamHandlers {
  onEvent: (ev: SseEvent) => void;
  signal?: AbortSignal;
}

export class WriterApi {
  constructor(readonly client: WriterClient) {}

  /** 电脑端当前的隧道地址（没开隧道为 null）。可有可无的请求：不重试、短超时。 */
  async getMobileEndpoints(signal?: AbortSignal): Promise<{ tunnelUrl: string | null }> {
    const d = await this.client.request<{ tunnelUrl?: unknown }>('/api/mobile/endpoints', {
      signal,
      retry: false,
      timeoutMs: 8_000,
    });
    return { tunnelUrl: typeof d?.tunnelUrl === 'string' ? d.tunnelUrl : null };
  }

  // ── 小说 / 存档 / 章节 ──────────────────────────────────────────────────
  async listNovels(signal?: AbortSignal): Promise<Novel[]> {
    const d = await this.client.request<{ novels?: Novel[] }>('/api/novels', { signal });
    return Array.isArray(d.novels) ? d.novels : [];
  }

  async listSessions(novelId: string, signal?: AbortSignal): Promise<NovelSession[]> {
    const d = await this.client.request<{ sessions?: NovelSession[] }>(`/api/novels/${q(novelId)}/sessions`, { signal });
    return Array.isArray(d.sessions) ? d.sessions : [];
  }

  async createSession(novelId: string, name?: string): Promise<NovelSession> {
    const d = await this.client.request<{ session: NovelSession }>(`/api/novels/${q(novelId)}/sessions`, {
      method: 'POST',
      body: name ? { name } : {},
    });
    return d.session;
  }

  async renameSession(novelId: string, sessionId: string, name: string): Promise<NovelSession> {
    const d = await this.client.request<{ session: NovelSession }>(
      `/api/novels/${q(novelId)}/sessions/${q(sessionId)}`,
      { method: 'PATCH', body: { name } },
    );
    return d.session;
  }

  async listChapters(ctx: DataContext, signal?: AbortSignal): Promise<Chapter[]> {
    const d = await this.client.request<{ chapters?: Chapter[] }>(`/api/chapters?${ctxQuery(ctx)}`, {
      signal,
      timeoutMs: 45_000,
    });
    return Array.isArray(d.chapters) ? d.chapters : [];
  }

  async listPresets(novelId: string, signal?: AbortSignal): Promise<ActionPreset[]> {
    const d = await this.client.request<{ presets?: ActionPreset[] }>(`/api/novels/${q(novelId)}/presets`, { signal });
    return Array.isArray(d.presets) ? d.presets : [];
  }

  // ── 生成状态（断线恢复靠这三个） ────────────────────────────────────────
  getPending(ctx: DataContext, signal?: AbortSignal): Promise<PendingSnapshot> {
    return this.client.request<PendingSnapshot>(`/api/workflow/pending?${ctxQuery(ctx)}`, { signal });
  }

  /**
   * 进行中的步骤。带 text 时顺带要正在写的正文：手上已经有前 from 个字、末尾是 tail，
   * 电脑端对得上就只回后面新写的（新版 ai-writer 才认，旧版忽略这两个参数）。
   */
  getLive(ctx: DataContext, text?: { from: number; tail: string }, signal?: AbortSignal): Promise<LiveRun | null> {
    const extra = text ? `&textFrom=${text.from}${text.tail ? `&textTail=${q(text.tail)}` : ''}` : '';
    return this.client.request<LiveRun | null>(`/api/workflow-logs/live?${ctxQuery(ctx)}${extra}`, { signal });
  }

  getLatestRun(ctx: DataContext, signal?: AbortSignal): Promise<WorkflowRun | null> {
    return this.client.request<WorkflowRun | null>(`/api/workflow-logs?${ctxQuery(ctx)}&latest=1`, {
      signal,
      timeoutMs: 45_000,
    });
  }

  /** 运行记录列表（不带步骤，很轻）。新的在前。 */
  async listRuns(ctx: DataContext, signal?: AbortSignal): Promise<WorkflowRun[]> {
    const d = await this.client.request<WorkflowRun[] | null>(`/api/workflow-logs?${ctxQuery(ctx)}`, { signal });
    return Array.isArray(d) ? d : [];
  }

  getRun(ctx: DataContext, runId: string, signal?: AbortSignal): Promise<WorkflowRun> {
    return this.client.request<WorkflowRun>(`/api/workflow-logs/${q(runId)}?${ctxQuery(ctx)}`, { signal, timeoutMs: 45_000 });
  }

  // ── 生成 ────────────────────────────────────────────────────────────────
  /** 写一章（第一段：到审读结束）。 */
  startChapter(body: StartChapterBody, h: StreamHandlers): Promise<void> {
    return this.client.stream('/api/workflow', { body, onEvent: h.onEvent, signal: h.signal, idleTimeoutMs: PHASE1_IDLE_MS });
  }

  /** 通过审读，接着更新人物卡、记忆并出行动卡（第二段）。 */
  approve(runId: string, h: StreamHandlers): Promise<void> {
    return this.client.stream('/api/workflow/continue', {
      body: { runId, action: 'approve', next_mode: 'actions' },
      onEvent: h.onEvent,
      signal: h.signal,
      idleTimeoutMs: PHASE2_IDLE_MS,
    });
  }

  /** 不满意：按意见润色重写，写完再回到审读。 */
  revise(runId: string, instructions: string, h: StreamHandlers): Promise<void> {
    return this.client.stream('/api/workflow/continue', {
      body: { runId, action: 'reject', revision_instructions: instructions },
      onEvent: h.onEvent,
      signal: h.signal,
      idleTimeoutMs: PHASE1_IDLE_MS,
    });
  }

  /** 导演规划待批（少数开了人工审批的书才有）：按计划写。 */
  approvePlan(runId: string, plan: ChapterPlan, h: StreamHandlers): Promise<void> {
    return this.client.stream('/api/workflow/director-approve', {
      body: { runId, plan },
      onEvent: h.onEvent,
      signal: h.signal,
      idleTimeoutMs: PHASE1_IDLE_MS,
    });
  }

  /** 剧情线待确认（少数开了剧情线的书才有）：按后端建议全部接受，接着出卡。 */
  confirmArcs(runId: string, arcUpdates: ArcUpdate[] | undefined, h: StreamHandlers): Promise<void> {
    return this.client.stream('/api/workflow/continue-arc', {
      body: { runId, confirmed_arcs: [], ...(arcUpdates ? { arc_updates: arcUpdates } : {}) },
      onEvent: h.onEvent,
      signal: h.signal,
      idleTimeoutMs: PHASE2_IDLE_MS,
    });
  }

  async discardPending(runId: string, type: 'critic' | 'director' = 'critic'): Promise<void> {
    await this.client.request('/api/workflow/pending', { method: 'DELETE', body: { runId, type } });
  }

  /** 清掉这一档所有进行中 / 待审的状态，拿回上一批行动卡。 */
  async resetSession(ctx: DataContext): Promise<{ recoveredOptions: ActionOption[]; suggestedTrigger: string | null }> {
    const d = await this.client.request<{ recoveredOptions?: ActionOption[]; suggestedTrigger?: string | null }>(
      '/api/workflow/reset-session',
      { method: 'POST', body: { novelId: ctx.novelId, sessionId: ctx.sessionId } },
    );
    return { recoveredOptions: d.recoveredOptions ?? [], suggestedTrigger: d.suggestedTrigger ?? null };
  }

  /** 换一批行动卡。可能要等一两分钟。 */
  async regenerateOptions(
    ctx: DataContext,
    current: ActionOption[],
    hint: string,
    pov: string,
    signal?: AbortSignal,
  ): Promise<ActionOption[]> {
    const d = await this.client.request<{ options?: ActionOption[] }>('/api/actions/regenerate', {
      method: 'POST',
      body: {
        novelId: ctx.novelId,
        sessionId: ctx.sessionId,
        pov_override: pov,
        user_hint: hint,
        current_options: current.slice(0, 12),
      },
      timeoutMs: 6 * 60_000,
      signal,
    });
    return Array.isArray(d.options) ? d.options : [];
  }

  // ── 旧版直写 ────────────────────────────────────────────────────────────
  async directHome(signal?: AbortSignal): Promise<{ saves: DirectSaveInfo[]; cards: DirectCard[] }> {
    const d = await this.client.request<{ saves?: DirectSaveInfo[]; cards?: DirectCard[] }>('/api/direct-play', { signal });
    return { saves: d.saves ?? [], cards: d.cards ?? [] };
  }

  async directCreate(cardKey: string, provider: 'deepseek' | 'gemini-sub'): Promise<DirectSave> {
    const d = await this.client.request<{ save: DirectSave }>('/api/direct-play', {
      method: 'POST',
      body: { cardKey, provider },
    });
    return d.save;
  }

  directGet(id: string, signal?: AbortSignal): Promise<{ save: DirectSave; spentUsd: number; job: DirectJob | null }> {
    return this.client.request(`/api/direct-play/${q(id)}`, { signal, timeoutMs: 45_000 });
  }

  directTurn(
    id: string,
    payload: { text?: string; kind?: DirectUserKind; regenerate?: boolean },
    h: StreamHandlers,
  ): Promise<void> {
    return this.client.stream(`/api/direct-play/${q(id)}/turn`, {
      body: payload,
      onEvent: h.onEvent,
      signal: h.signal,
      idleTimeoutMs: 60_000, // 后端 15 秒一次心跳
    });
  }
}
