/**
 * AI 写作功能区：后端（ai-writer，Next.js）接口用到的数据形状。
 *
 * 只描述手机端实际读写的字段；后端多给的字段原样保留在对象上（比如行动卡
 * 的 candidate_id / fingerprint，换一批时要原样带回去）。
 */

export type SceneType = 'daily' | 'plot' | 'intimate' | 'perspective_switch';
export const SCENE_TYPES: readonly SceneType[] = ['intimate', 'plot', 'daily', 'perspective_switch'];
export type SceneContinuity = 'continue' | 'complete' | 'transition';

export interface DataContext {
  novelId: string;
  sessionId: string;
}

export interface Novel {
  id: string;
  name: string;
  description?: string;
  createdAt?: string;
}

export interface NovelSession {
  id: string;
  novelId: string;
  name: string;
  createdAt: string;
  /** 后端这个字段目前恒为 0（建档后不更新），不能拿来显示。 */
  chapterCount?: number;
}

export interface Chapter {
  number: number;
  title: string;
  body: string;
}

/** 一张行动卡。未知字段原样保留。 */
export interface ActionOption {
  id: number;
  type: string;
  tag: string;
  title: string;
  description: string;
  predicted_reaction?: string;
  may_fail?: boolean;
  narrative_value?: string;
  foreshadowing_hint?: string;
  arc_character?: string;
  pov_character?: string;
  scene_continuity?: SceneContinuity;
  mini_plan?: unknown;
  [extra: string]: unknown;
}

export interface CriticIssue {
  severity: 'critical' | 'major' | 'minor' | string;
  check?: string;
  description: string;
  suggestion?: string;
}

export interface CriticResult {
  passed: boolean;
  score?: {
    plot?: number;
    character?: number;
    erotic?: number;
    writing?: number;
    consistency?: number;
  };
  issues?: CriticIssue[];
  revision_instructions?: string;
}

export interface WriterBilling {
  model?: string;
  costUsd?: number;
  [extra: string]: unknown;
}

/** 写完正文、等读者点头的那一章（后端叫 pending run）。 */
export interface AwaitingApproval {
  runId: string;
  critic_result?: CriticResult;
  chapter_text: string;
  chapter_number?: number;
  chapter_title?: string;
  action_type?: SceneType;
  pov_character?: string;
  /** 人物卡和记忆已经落盘，只差行动卡没出成。 */
  phase2Applied?: boolean;
  chapter_truncated?: boolean;
  writer_billing?: WriterBilling;
  _pendingCtx?: DataContext;
}

export interface ChapterPlan {
  chapter_number?: number;
  chapter_title?: string;
  action_type?: SceneType;
  pov_character?: string;
  focus_action?: string;
  core_event?: string;
  看点?: string;
  chapter_endpoint?: string;
  [extra: string]: unknown;
}

export interface AwaitingDirectorApproval {
  runId: string;
  plan: ChapterPlan;
  userActionChoice?: string;
  _pendingCtx?: DataContext;
}

export interface ArcUpdate {
  id: string;
  name?: string;
  update_reason?: string;
  [extra: string]: unknown;
}

export interface AwaitingArcReview {
  runId: string;
  chapter_text?: string;
  suggestions?: Array<{ name?: string; core_question?: string; [extra: string]: unknown }>;
  arc_updates?: ArcUpdate[];
  next_mode?: 'actions' | 'direct_continue';
  _pendingCtx?: DataContext;
}

export interface PendingSnapshot {
  awaitingApproval: AwaitingApproval | null;
  awaitingDirectorApproval: AwaitingDirectorApproval | null;
  awaitingArcReview: AwaitingArcReview | null;
}

export interface WorkflowStep {
  stepId: string;
  label?: string;
  status?: 'running' | 'done' | 'failed' | string;
  startedAt?: string;
  finishedAt?: string;
  fullOutput?: string;
  error?: string;
  payload?: unknown;
}

/** live_run.json：后端每完成一步写一次。 */
export interface LiveRun {
  runId: string;
  startedAt?: string;
  trigger?: string;
  steps?: WorkflowStep[];
  /**
   * 正在写的正文（问的时候带了 textFrom 才有）。键存在（哪怕是 null）= 电脑端支持续接正文；
   * 旧版电脑端没有这个键。见 ai-writer `src/lib/live-text.ts`。
   */
  liveText?: LiveText | null;
}

/** 电脑端回的「正在写的正文」：从 from 开始的那一段（from = 0 是整段，要整段替换）。 */
export interface LiveText {
  runId: string;
  from: number;
  text: string;
  total: number;
  thinkingChars?: number;
  /** 写正文这一步已经结束（text 是清理过的终稿，后台在审读）。 */
  writerDone?: boolean;
}

export interface WorkflowRun {
  id: string;
  startedAt?: string;
  finishedAt?: string;
  trigger?: string;
  status?: 'completed' | 'failed' | 'interrupted' | string;
  steps?: WorkflowStep[];
  result?: { chapter_number?: number; options_count?: number };
  error?: string;
}

export interface ActionPreset {
  id: string;
  label: string;
  content: string;
  sceneType?: SceneType;
  group?: string;
}

/** POST /api/workflow 的请求体。 */
export interface StartChapterBody {
  user_action_choice: string;
  selected_option?: {
    type: SceneType;
    tag: string;
    title: string;
    foreshadowing_hint?: string;
    arc_character?: string;
    scene_continuity?: SceneContinuity;
    /** 普通点卡恒为 null；改过再提交的卡原样带上卡里的 mini_plan（和网页端一致）。 */
    mini_plan?: unknown;
  } | null;
  novelId: string;
  sessionId: string;
  initialSceneType?: SceneType;
  pov_character?: string;
  scene_continuity?: SceneContinuity;
}

/** 后端 SSE 的一条 progress 事件。 */
export interface ProgressEvent {
  step?: string;
  status?: string;
  label?: string;
  delta?: string;
  detail?: string;
  fullOutput?: string;
  error?: string;
  runId?: string;
  payload?: unknown;
}

// ── 旧版直写 ───────────────────────────────────────────────────────────────

export type DirectUserKind = 'opening' | 'option' | 'custom';

export interface DirectCard {
  key: string;
  name: string;
  openings: string[];
  /** 1 起的序号。 */
  defaultOpening: number;
}

export interface DirectSaveInfo {
  id: string;
  title: string;
  cardKey?: string;
  cardName: string;
  provider: string;
  model: string;
  createdAt?: string;
  updatedAt: string;
  turnCount: number;
  lastHeading?: string;
  spentUsd?: number;
}

export interface DirectTurn {
  id: string;
  user: string;
  userKind: DirectUserKind;
  assistant: string;
  model?: string;
  provider?: string;
  costUsd?: number;
  elapsedMs?: number;
  finishReason?: string;
  at?: string;
}

export interface DirectSave {
  id: string;
  title?: string;
  cardName: string;
  provider: string;
  model: string;
  turns: DirectTurn[];
}

export interface DirectJob {
  phase: 'thinking' | 'writing' | 'error';
  userText: string;
  userKind?: DirectUserKind;
  regenerate?: boolean;
  thinkingChars?: number;
  content?: string;
  error?: string;
  startedAt?: number;
}
