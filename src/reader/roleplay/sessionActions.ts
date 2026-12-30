/**
 * 存档页的界面能对状态机做的事。RoleplayController 天然满足这个形状；
 * 界面只认这个接口，所以截图预览、组件测试可以塞一个什么都不做的替身进来。
 */
import type { ReadPos } from '../../lib/roleplay/position';
import type { ActionCard, RoleplayQuality } from '../../lib/roleplay/types';

export interface SessionActions {
  send(text: string): boolean;
  open(): boolean;
  pickCard(card: ActionCard, edited?: string): boolean;
  retry(): boolean;
  /** 写到一半断了：带着已经写出来的字接着写。 */
  resume(): boolean;
  regenerate(): boolean;
  remakeCards(): boolean;
  stop(): void;
  setQuality(quality: RoleplayQuality): void;
  dismissNotice(): void;
  /** 按这场戏的时间点重立小传。 */
  rebuildDossier(): boolean;
  /** 把这场戏的时间点往后挪到 pos（让对方知道后来的事）。 */
  advanceTo(pos: ReadPos): boolean;
  /** 被问要不要挪时间点、选了不换：记下那时读到的位置，读得更远了才再问。 */
  declineAdvance(pos: ReadPos): void;
}

/** 什么都不做的替身（截图预览用）。 */
export const NOOP_ACTIONS: SessionActions = {
  send: () => false,
  open: () => false,
  pickCard: () => false,
  retry: () => false,
  resume: () => false,
  regenerate: () => false,
  remakeCards: () => false,
  stop: () => undefined,
  setQuality: () => undefined,
  dismissNotice: () => undefined,
  rebuildDossier: () => false,
  advanceTo: () => false,
  declineAdvance: () => undefined,
};
