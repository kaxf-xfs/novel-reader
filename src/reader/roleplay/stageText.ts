/**
 * 入戏：生成过程中给读者看的提示语——只有这一个来源，对话页、番外页、新开一档的
 * 「帮我想几个」都引用它，同一个阶段不会出现几种说法。
 *
 * 出错的话不在这里：模型侧和入戏自己的错误都由逻辑层给出人话（turn.errorText /
 * roleplayErrorText），界面原样显示。
 */
import { formatCharCount } from '../../lib/writer/format';
import type { RoleplayStage } from '../../lib/roleplay/types';

export interface StageLine {
  /** 一行说清现在在做什么。 */
  text: string;
  /** 补一句：为什么要等、大概等多久。 */
  detail?: string;
}

/** chat = 对话的一轮；story = 番外的一段；ideas = 帮读者想由头。 */
export type StageFor = 'chat' | 'story' | 'ideas';

/** 立传为什么慢、多久一次。 */
export const DOSSIER_WAIT_DETAIL = '只在第一次，或读了不少新内容之后；大约一分钟';
/** 设备收不到逐字输出、改等整段时的说明。 */
export const WHOLE_WAIT_TEXT = '这台设备暂时收不到逐字输出，写完会整段出现';
/**
 * 生成中离开会怎样：退回去看书不会停（状态机在后台接着写），屏幕也不会自动锁；
 * 但按电源键锁屏、切到别的 App，iOS 会掐断连接——写出来的字留着，回来能接着写。
 */
export const STAY_HINT = '可以先回去看书，写好的会留在这一档。锁屏或切到别的 App 会断开，写出来的留着、能接着写。';

export function stageLine(p: {
  stage: RoleplayStage | null;
  kind: StageFor;
  /** 对方的名字（对话里「XX 在想怎么回你」）。 */
  target: string;
  /** 番外已经写出来多少字。 */
  chars?: number;
  waitingWhole?: boolean;
}): StageLine {
  const { stage, kind, target } = p;
  const whole = p.waitingWhole ? WHOLE_WAIT_TEXT : undefined;
  if (!stage) return { text: '正在准备' };
  switch (stage.kind) {
    case 'dossier':
      return stage.step === 'scan'
        ? { text: `正在翻读过的章节，找写到${stage.who}的地方` }
        : { text: `正在给${stage.who}立小传`, detail: DOSSIER_WAIT_DETAIL };
    case 'thinking':
      if (kind === 'ideas') return { text: '正在想几个由头' };
      return { text: kind === 'chat' ? `${target}在想怎么回你` : '正在构思这一段', detail: whole };
    case 'writing':
      if (kind === 'story') return { text: `正在写 · ${formatCharCount(p.chars ?? 0)}`, detail: whole };
      return { text: `${target}正在回你`, detail: whole };
    case 'cards':
      return { text: '正在想接下来能怎么走' };
  }
}

/** 立传那句完整的话（新开一档页提前告诉读者要等）。 */
export function firstTimeNotice(target: string): string {
  return `第一次和${target}入戏，会先翻一遍读过的章节给 TA 立小传，大约一分钟。`;
}

/** 以前立过，但选的这个时间点还没有：也要等，说清为什么。 */
export function newPointNotice(target: string): string {
  return `${target}在这个时间点还没立过小传，开始后会先按那时读过的章节立一份，大约一分钟。`;
}

/** 章名（给「停在哪」「从哪里起」用）；章号越界时给个不出错的说法。 */
export function chapterTitleAt(chapters: { title: string }[], chapterIdx: number): string {
  return chapters[chapterIdx]?.title?.trim() || `第 ${chapterIdx + 1} 章`;
}
