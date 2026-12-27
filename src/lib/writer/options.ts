/**
 * 行动卡：从运行记录里取回、整理成发给后端的请求。
 *
 * 这里的拼法必须和网页端（ai-writer `src/app/page.tsx` 的 onSelect、
 * `lib/direct-continuation.ts`、`lib/workflow-run-options.ts`）一致，
 * 写正文的模型收到的才是同一份东西。
 */

import type {
  ActionOption,
  SceneContinuity,
  SceneType,
  StartChapterBody,
  DataContext,
  WorkflowRun,
  WorkflowStep,
} from './types';
import { SCENE_TYPES } from './types';

export const SCENE_TYPE_LABELS: Record<SceneType, string> = {
  intimate: '情色',
  plot: '剧情',
  daily: '日常',
  perspective_switch: '换视角',
};

export function isSceneType(v: unknown): v is SceneType {
  return typeof v === 'string' && (SCENE_TYPES as readonly string[]).includes(v);
}

// ── 从运行记录取回行动卡 ───────────────────────────────────────────────────

/** 从一段可能带围栏、带前后废话的文本里抠出 JSON 对象。 */
export function extractJson<T = unknown>(raw: string): T | null {
  const trimmed = (raw ?? '').trim();
  if (!trimmed) return null;
  try {
    return JSON.parse(trimmed) as T;
  } catch {
    /* 往下试 */
  }
  const fence = /```(?:json)?\s*([\s\S]*?)```/.exec(raw);
  if (fence?.[1]) {
    try {
      return JSON.parse(fence[1].trim()) as T;
    } catch {
      /* 往下试 */
    }
  }
  const balanced = sliceBalancedObject(raw);
  if (balanced) {
    try {
      return JSON.parse(balanced) as T;
    } catch {
      /* 放弃 */
    }
  }
  return null;
}

function sliceBalancedObject(raw: string): string | null {
  const start = raw.indexOf('{');
  if (start < 0) return null;
  let depth = 0;
  let inStr = false;
  let esc = false;
  for (let i = start; i < raw.length; i += 1) {
    const ch = raw[i];
    if (inStr) {
      if (esc) esc = false;
      else if (ch === '\\') esc = true;
      else if (ch === '"') inStr = false;
      continue;
    }
    if (ch === '"') inStr = true;
    else if (ch === '{') depth += 1;
    else if (ch === '}') {
      depth -= 1;
      if (depth === 0) return raw.slice(start, i + 1);
    }
  }
  return null;
}

/** 一个 run 里可能有多条 director_actions（失败后重试），取最后一条成功的。 */
function findUsableActionsStep(steps: WorkflowStep[] | undefined): WorkflowStep | undefined {
  if (!steps) return undefined;
  for (let i = steps.length - 1; i >= 0; i -= 1) {
    const s = steps[i];
    if (s.stepId !== 'director_actions') continue;
    if (s.status && s.status !== 'done') continue;
    if (!s.fullOutput) continue;
    return s;
  }
  return undefined;
}

export function normalizeOptions(list: unknown): ActionOption[] {
  if (!Array.isArray(list)) return [];
  const out: ActionOption[] = [];
  for (const o of list) {
    if (!o || typeof o !== 'object') continue;
    const opt = o as ActionOption;
    const title = typeof opt.title === 'string' ? opt.title.trim() : '';
    const description = typeof opt.description === 'string' ? opt.description.trim() : '';
    if (!title && !description) continue;
    out.push({
      ...opt,
      id: typeof opt.id === 'number' ? opt.id : out.length + 1,
      type: typeof opt.type === 'string' ? opt.type : 'plot',
      tag: typeof opt.tag === 'string' ? opt.tag : '',
      title: title || description.slice(0, 12),
      description,
    });
  }
  return out;
}

export function extractOptionsFromRun(run: Pick<WorkflowRun, 'steps'> | null | undefined): ActionOption[] {
  const step = findUsableActionsStep(run?.steps);
  if (!step?.fullOutput) return [];
  const parsed = extractJson<{ options?: unknown }>(step.fullOutput);
  return normalizeOptions(parsed?.options);
}

export function stepsHaveCompletedActions(steps: WorkflowStep[] | undefined): boolean {
  return !!steps?.some((s) => s.stepId === 'director_actions' && s.status === 'done');
}

// ── 读者这一章想怎么走 ─────────────────────────────────────────────────────

/** 「允许收尾」开关关掉时回到哪种延续：换场卡保留换场，其余是继续推进。 */
export function continuityFromToggle(allowed: boolean, cardDefault?: SceneContinuity): SceneContinuity {
  if (allowed) return 'complete';
  return cardDefault === 'transition' ? 'transition' : 'continue';
}

/** 读者发起一章的意图：本地记下来，失败时「再试一次」要原样重发。 */
export interface ChapterIntent {
  /** 界面上「你选了」那一行显示的短标题。 */
  label: string;
  /** 界面上显示的说明（卡片描述 / 自己写的话）。 */
  detail: string;
  body: Omit<StartChapterBody, 'novelId' | 'sessionId'>;
}

function optionIntent(opt: ActionOption, continuity: SceneContinuity | undefined, miniPlan: unknown): ChapterIntent {
  const arcMeta = [
    opt.foreshadowing_hint ? `[伏笔提示：${opt.foreshadowing_hint}]` : '',
    opt.arc_character ? `[弧线角色：${opt.arc_character}]` : '',
  ]
    .filter(Boolean)
    .join(' ');
  // 空 tag 不带「【】」（Opus 出的卡没有 tag）
  const choice = `${opt.id} ${opt.tag ? `【${opt.tag}】 ` : ''}${opt.title}\n${opt.description}${arcMeta ? `\n${arcMeta}` : ''}`;
  const sc = continuity ?? opt.scene_continuity;
  const type = isSceneType(opt.type) ? opt.type : undefined;
  return {
    label: opt.title,
    detail: opt.description,
    body: {
      user_action_choice: choice,
      selected_option: type
        ? {
            type,
            tag: opt.tag,
            title: opt.title,
            foreshadowing_hint: opt.foreshadowing_hint,
            arc_character: opt.arc_character,
            scene_continuity: sc,
            mini_plan: miniPlan,
          }
        : null,
      pov_character: opt.pov_character,
      scene_continuity: sc,
    },
  };
}

/** 点一张行动卡。 */
export function intentFromOption(opt: ActionOption, continuity?: SceneContinuity): ChapterIntent {
  // 普通点卡只传方向，不传逐章细化计划（和网页端 softenGeneratedActionSelection 一致）
  return optionIntent(opt, continuity, null);
}

/**
 * 读者改过再提交的卡（和网页端 ActionOptions.submitEdited 一致）：
 * 请求和点卡是同一套，只是不走 softenGeneratedActionSelection——卡上带 mini_plan 就原样带上，没有就 null。
 */
export function intentFromEditedOption(opt: ActionOption, continuity?: SceneContinuity): ChapterIntent {
  return optionIntent(opt, continuity, opt.mini_plan ?? null);
}

/** 打开「修改」时预填的文字：标题 + 空行 + 描述（和网页端 ActionOptions.openEdit 一致）。 */
export function editTextFromOption(opt: Pick<ActionOption, 'title' | 'description'>): string {
  return `${opt.title}\n\n${opt.description}`;
}

/**
 * 把读者改过的文字合回原卡（和网页端 ActionOptions.submitEdited 一致）：
 * 第一行是新标题，其余是新描述；只写了一行时整段当标题，描述也用整段。
 * 全是空白就不提交（返回 null）。其余字段（场景类型、视角、伏笔、mini_plan 等）原样保留。
 */
export function applyOptionEdit(opt: ActionOption, text: string): ActionOption | null {
  const raw = text.trim();
  if (!raw) return null;
  const nl = raw.indexOf('\n');
  const newTitle = nl >= 0 ? raw.slice(0, nl).trim() : raw;
  const newDesc = nl >= 0 ? raw.slice(nl + 1).trimStart() : '';
  return { ...opt, title: newTitle || opt.title, description: newDesc || raw };
}

/** 自己写一句接下来做什么。 */
export function intentFromCustom(text: string, sceneType: SceneType | undefined, continuity: SceneContinuity): ChapterIntent {
  const t = text.trim();
  return {
    label: '自己写的',
    detail: t,
    body: {
      user_action_choice: `0 【自定义】 自定义行动\n${t}`,
      selected_option: null,
      initialSceneType: sceneType,
      scene_continuity: continuity,
    },
  };
}

/** 新存档的第一章：开篇。 */
export function intentFromOpening(text: string, sceneType: SceneType | undefined, continuity: 'continue' | 'complete'): ChapterIntent {
  const t = text.trim() || '开篇';
  return {
    label: '开篇',
    detail: t,
    body: {
      user_action_choice: t,
      selected_option: null,
      initialSceneType: sceneType,
      scene_continuity: continuity,
    },
  };
}

const DIRECT_INTENT = '从上一章结尾自然续写，由人物、关系和当前现场状态推动最精彩的发展。';
const DIRECT_CONTINUE_INTENT = '从上一章结尾自然续写，让当前的主体互动继续推进并深化，章末保留仍在延续的动势。';
const DIRECT_COMPLETE_INTENT = '从上一章结尾自然续写，允许当前主体事件走向完整收尾，并在收束后留下新的关系余韵。';

/** 不用行动卡，让它顺着写。 */
export function intentFromDirectContinue(
  last: { sceneType?: SceneType; pov?: string },
  continuity: 'continue' | 'complete' | undefined,
  guidance: string,
): ChapterIntent {
  const base = continuity === 'complete' ? DIRECT_COMPLETE_INTENT : continuity === 'continue' ? DIRECT_CONTINUE_INTENT : DIRECT_INTENT;
  const g = guidance.trim();
  return {
    label: '顺着写',
    detail: g || '不选卡，让故事自己往下走',
    body: {
      user_action_choice: g ? `${base}\n\n读者补充想法与剧情建议：\n${g}` : base,
      selected_option: null,
      initialSceneType: last.sceneType,
      pov_character: last.pov,
      scene_continuity: continuity,
    },
  };
}

export function buildStartBody(ctx: DataContext, intent: ChapterIntent): StartChapterBody {
  return { ...intent.body, novelId: ctx.novelId, sessionId: ctx.sessionId };
}
