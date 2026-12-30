/**
 * 入戏：数据类型。
 *
 * 两种玩法共用一套存档：
 *  - chat（对话）：读者代入一个人，和书里的另一个人面对面说话；对方每次回一小段
 *    （说的话 + 神情动作）。
 *  - story（番外）：读者给一句由头，写一段书里没写的戏；每段末尾出几张行动卡，
 *    点一张或自己写一句接着往下。
 */

import type { ReadPos } from './position';

export type RoleplayMode = 'chat' | 'story';

/** 文笔档：fast = 秒回（不思考）；fine = 多想一会儿（思考模型，慢、贵、更好）。 */
export type RoleplayQuality = 'fast' | 'fine';

/** 读者代入的人：书里已有的人物，或者自己设定的新人物。 */
export interface Persona {
  kind: 'book' | 'custom';
  name: string;
  /** 书里人物的别名（用来在原文里找他）。 */
  aliases?: string[];
  /** 自己设定的新人物：身份、和书里人的关系、知道什么（读者写的原话）。 */
  note?: string;
}

export type TurnStatus = 'done' | 'streaming' | 'error' | 'stopped';

/**
 * 读者这一方：say = 对话里说的话 / open = 请对方先开口（没有文字）/
 * premise = 番外的由头 / card = 点了一张行动卡 / custom = 自己写的下一步。
 * 模型这一方：reply = 对话里对方的回应 / prose = 番外的一段正文。
 */
export type TurnKind = 'say' | 'open' | 'premise' | 'card' | 'custom' | 'reply' | 'prose';

export interface ActionCard {
  title: string;
  desc: string;
}

export interface RoleplayTurn {
  id: string;
  role: 'user' | 'assistant';
  kind: TurnKind;
  text: string;
  status: TurnStatus;
  /** status==='error' 时给读者看的话（来自 errorText.ts）。 */
  errorText?: string;
  needsSettings?: boolean;
  createdAt: number;
  /** 这一轮产生时读者读到的位置。 */
  pos: ReadPos;
  /** 番外正文：这一段的梗概（后面的段落靠它记得前面写过什么）。 */
  summary?: string;
  /** 番外正文：段末的行动卡。 */
  cards?: ActionCard[];
  /** 行动卡没出成（可以重出）。 */
  cardsFailed?: boolean;
  /** 写到了长度上限，可能没写完。 */
  cutOff?: boolean;
  /** 这一轮没能逐字显示（设备收不到流式，整段返回的）。 */
  whole?: boolean;
  /**
   * 番外正文：写这一段之前替对方算的账（读者看不到）。紧挨着的下一段算账时带进去（weighMaterial），
   * 「先假意应下、再夺回」这类打算才接得到下一段。12-30 修法 B 已上线：算出来就记到这一轮上、跟着存档存
   * （controller.execute）；断了接着写沿用它，换一个写法 / 重写时撤掉重算。旧存档没有这个字段就照原来算。
   */
  weigh?: string;
}

export interface RoleplaySession {
  id: string;
  bookId: string;
  mode: RoleplayMode;
  /** 对方（书里的人物名）。 */
  target: string;
  targetAliases: string[];
  persona: Persona;
  /** 对话：可选的情境（在哪、什么时候）。番外：不用（由头是第一轮）。 */
  scene?: string;
  quality: RoleplayQuality;
  createdAt: number;
  updatedAt: number;
  turns: RoleplayTurn[];
  /**
   * 这场戏的时间点：对方只知道书里到这里为止的事。新开时定下，之后每一轮都按它取材，
   * 不跟着屏幕翻到哪走；只有读者点了「让 TA 知道后来的事」才往后挪。
   * 老版本的存档没有这一项，读回来时取最后一轮的位置。
   */
  at: ReadPos;
  /** 这场戏用的是哪一份小传（编号）。立好 / 取到之后记下，之后一直用这一份。 */
  dossiers?: SessionDossiers;
  /**
   * 读者被问过「要不要让 TA 知道后来的事」、选了不换：那时读到的位置。
   * 之后读得更远（到了更后面的章）才再问，不是每次点开都问。
   */
  keptAt?: ReadPos;
  /**
   * 时间点正好落在这一章的最后一段（新开时挑的「读完这一章的时候」）：这一章算整章读完，
   * 图鉴和读书笔记可以给到这一章。没有这个标记时，时间点所在的那一章按「还没读完」算（给到前一章）。
   * 时间点一挪就去掉。
   */
  atEnd?: true;
  /**
   * 这一档不主动问「要不要让 TA 知道后来的事」：新开时读者故意挑了比眼下早的时间点，或者被问过两次都选了不换。
   * 「更多」里的入口一直在。时间点一挪就去掉（挪过之后读远了可以再问）。
   */
  quiet?: true;
}

export interface SessionDossiers {
  /** 对方的小传。 */
  target?: string;
  /** 读者代入的人的小传（书里的人才有）。 */
  persona?: string;
}

/** 存档列表里的一行（不带正文）。 */
export interface SessionMeta {
  id: string;
  mode: RoleplayMode;
  target: string;
  persona: Persona;
  createdAt: number;
  updatedAt: number;
  /** 模型写了几轮。 */
  rounds: number;
  /** 最后一轮的开头几十个字。 */
  preview: string;
  /** 这场戏的时间点（停在书里哪儿）。 */
  at: ReadPos;
  /** 这一档用着的小传编号（清理小传时靠它知道哪些不能丢）。 */
  dossierIds: string[];
}

export interface RoleplayPrefs {
  chatQuality: RoleplayQuality;
  storyQuality: RoleplayQuality;
  /** 上次代入的是谁（下次默认还是他）。 */
  lastPersona?: Persona;
}

/** 生成过程走到哪一步了（界面据此换提示语）。 */
export type RoleplayStage =
  /** 正在读原文、给人物立传。who = 正在立谁。 */
  | { kind: 'dossier'; who: string; step: 'scan' | 'write' }
  /** 模型在构思（还没出第一个字）。 */
  | { kind: 'thinking' }
  /** 正在出字。 */
  | { kind: 'writing' }
  /** 正文写完了，在出行动卡。 */
  | { kind: 'cards' };

export type RoleplayErrorKind =
  /** 读过的部分里没找到这个人。 */
  | 'not-found'
  /** 还没读到任何正文。 */
  | 'nothing-read'
  /** 模型这一轮没写出东西（空的，或者思考把长度用光了）。再试一次就好，不是配置的问题。 */
  | 'empty'
  /** 人物小传没立成（模型回来的东西不成样子）。 */
  | 'dossier-failed';

export class RoleplayError extends Error {
  kind: RoleplayErrorKind;
  constructor(kind: RoleplayErrorKind, message: string) {
    super(message);
    this.name = 'RoleplayError';
    this.kind = kind;
  }
}
