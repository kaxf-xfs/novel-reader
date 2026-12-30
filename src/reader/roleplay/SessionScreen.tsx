/**
 * 入戏 · 存档页：导航栏 +「更多」+ 对话页 / 番外页的正文区 + 人物小传（盖在上面的二级页）。
 *
 * SessionScreen 把状态机（useRoleplaySession）接进来；SessionView 是纯视图，只认
 * 「状态 + 能做的事」——截图预览直接给它一份摆好的状态。
 * 小传页盖在正文区上面而不是换页：正文区一直挂着，看小传不会打断正在写的一轮。
 * 离开这一页也不打断：状态机住在 liveSessions 里，回来接着看（见 useRoleplaySession）。
 * 「更多」和排版面板画在同一层里（inline），不在入戏这个全屏 Modal 里再开原生 Modal。
 *
 * 每一档钉着自己的时间点：导航栏下面写的是这场戏「停在」哪一章，不是读者眼下读到哪。
 * 读者读远了再点开旧存档，顶上问一句要不要让 TA 知道后来的事——不点就一直是当时的那个人。
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { Alert, StyleSheet, Text, View } from 'react-native';

import type { BookRecord, ChapterRecord } from '../../lib/import/repository';
import { turnsWithin, type ControllerEnv, type ControllerState } from '../../lib/roleplay/controller';
import type { Dossier } from '../../lib/roleplay/dossier';
import { clampPos, comparePos, maxPos, type ReadPos } from '../../lib/roleplay/position';
import type { RoleplayStore } from '../../lib/roleplay/store';
import type { RoleplayQuality, RoleplaySession } from '../../lib/roleplay/types';
import { ReaderSettingsSheet } from '../../settings/ReaderSettingsSheet';
import { Icon } from '../../writer/icons';
import { GUTTER, space, type } from '../../writer/theme';
import { IconButton, MenuRow, NavBar, Notice, Sheet, usePalette } from '../../writer/ui';
import { ChatView } from './ChatView';
import { DossierScreen } from './DossierScreen';
import { LiveCard, QUALITY_COPY, ScopeLine, Segmented, TextAction, useLook } from './parts';
import { confirmDelete } from './RoleplayHome';
import type { SessionActions } from './sessionActions';
import { StoryView } from './StoryView';
import { useBackLayer } from './layers';
import { stopAndSettle } from './liveSessions';
import { chapterTitleAt, stageLine } from './stageText';
import { useRoleplaySession } from './useRoleplaySession';

/** 问过、选了不换之后，要再多读这么多章才问第二次（第二次也不换，这一档就不再问）。 */
export const ASK_AGAIN_CHAPTERS = 3;

/** 一个浮层收起、另一个升起之间留的时间（两个原生浮层不同时可见）。 */
const SHEET_SWAP_MS = 300;

interface SessionCommon {
  book: BookRecord;
  chapters: ChapterRecord[];
  /** 读者眼下读到的位置。只用来问「要不要让 TA 知道后来的事」；取材不看它，看存档自己的时间点。 */
  getPos: () => ReadPos;
  store: RoleplayStore;
  onOpenSettings: () => void;
  /** 读者在「更多」里改了文笔（外面把它记成下次的默认）。 */
  onQualityChange?: (mode: RoleplaySession['mode'], quality: RoleplayQuality) => void;
}

export interface SessionScreenProps extends SessionCommon {
  session: RoleplaySession;
  /** 新开的番外：进来后自动把由头发出去（只发一次）。 */
  premise?: string;
  env: Pick<ControllerEnv, 'getDeps' | 'codexNotesFor' | 'getLimit'>;
  /** 这一档是刚新开的（时间点是读者刚挑的）：不问「要不要让 TA 知道后来的事」。 */
  fresh?: boolean;
  /** 回首页。带上离开时的存档，首页的列表马上就对。 */
  onBack: (session: RoleplaySession) => void;
  onDeleted: (sessionId: string) => void;
}

export function SessionScreen({ session, premise, env, fresh, onBack, onDeleted, ...common }: SessionScreenProps) {
  const { book, chapters, store } = common;
  const handle = useRoleplaySession(session, { getDeps: env.getDeps, codexNotesFor: env.codexNotesFor, getLimit: env.getLimit, book, chapters });
  const { controller } = handle;

  // 新开的番外：把由头发出去。延到下一拍再发、清理时撤销，开发模式下 effect 多跑一遍也只发一次。
  const sent = useRef(false);
  useEffect(() => {
    if (!premise || sent.current || controller.getState().session.turns.length > 0) return;
    const timer = setTimeout(() => {
      if (sent.current) return;
      sent.current = true;
      controller.send(premise);
    }, 0);
    return () => clearTimeout(timer);
  }, [controller, premise]);

  const remove = async () => {
    // 先停下，等这一轮收尾（它收尾时会存一次档），再删——不然刚删掉又被存回来
    await stopAndSettle(controller);
    await store.deleteSession(book.id, session.id);
    onDeleted(session.id);
  };

  return <SessionView {...common} askAhead={!fresh} state={handle} actions={controller} onBack={() => onBack(controller.getState().session)} onDelete={() => void remove()} />;
}

export interface SessionViewProps extends SessionCommon {
  state: ControllerState;
  actions: SessionActions;
  onBack: () => void;
  onDelete: () => void;
  /**
   * 读者读远了再点开这一档时，顶上问一句要不要让 TA 知道后来的事。刚新开的档不问（时间点是他刚挑的）；
   * 故意挑了早的时间点新开的档一直不问（session.quiet）；问过、选了不换的，又多读了几章才问第二次，
   * 第二次也不换就不再问。「更多」里的入口不受这个影响。默认问。
   */
  askAhead?: boolean;
  /** 截图预览用。 */
  preset?: { sheet?: 'more'; dossier?: Dossier | null; startedAt?: number };
}

/**
 * 这一档能往后挪到哪：读者眼下读到的位置，和这一档里聊得最靠后的那一轮，取更后的那个。
 * 不比这场戏的时间点靠后就返回 null（没什么「后来的事」可知道）。纯函数。
 */
export function advanceTarget(session: Pick<RoleplaySession, 'at' | 'turns'>, now: ReadPos, chapterCount: number): ReadPos | null {
  const at = clampPos(session.at, chapterCount);
  const target = maxPos(clampPos(now, chapterCount), ...session.turns.map((t) => clampPos(t.pos, chapterCount)));
  return target && comparePos(target, at) > 0 ? target : null;
}

/** 问过一次、选了不换之后，还没再多读够 ASK_AGAIN_CHAPTERS 章：先不问第二次。纯函数。 */
export function askedRecently(keptAt: ReadPos | undefined, ahead: ReadPos | null): boolean {
  return !!ahead && !!keptAt && ahead.chapterIdx < keptAt.chapterIdx + ASK_AGAIN_CHAPTERS;
}

export function SessionView({ state, actions, book, chapters, getPos, store, onOpenSettings, onQualityChange, onBack, onDelete, askAhead = true, preset }: SessionViewProps) {
  const { rs, settings } = useLook();
  const p = usePalette();
  const { session, busy, stage, preparing } = state;
  const at = clampPos(session.at, chapters.length);
  const atTitle = chapterTitleAt(chapters, at.chapterIdx);

  // ── 读远了再点开旧存档：要不要让 TA 知道后来的事 ────────────────────────
  // 眼下的位置在打开这一页时取一次（它是个 ref，读者在入戏里的这段时间不会变）。
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const ahead = useMemo(() => advanceTarget(session, getPos(), chapters.length), [session.at.chapterIdx, session.at.blockIdx, session.turns.length, chapters.length]);
  const aheadTitle = ahead ? chapterTitleAt(chapters, ahead.chapterIdx) : '';
  /** 这一档里晚于时间点的前文（老版本留下的）：TA 眼下不记得，请求里不带。 */
  const hidden = useMemo(() => session.turns.length - turnsWithin(session.turns, at).length, [session.turns, at.chapterIdx, at.blockIdx]); // eslint-disable-line react-hooks/exhaustive-deps
  const [askDismissed, setAskDismissed] = useState(false);
  // 同一章里多读了几段不主动问（「更多」里照样能点）；隔了章才问。问过、选了不换的：又多读了几章才问第二次，
  // 第二次也不换就不再问。故意挑了早的时间点新开的档、不再问的档（quiet）一直不问。
  const canAdvance = !!ahead && !busy && !state.cardsBusy && session.turns.length > 0;
  const askedBefore = askedRecently(session.keptAt, ahead);
  const showAsk = askAhead && !session.quiet && canAdvance && !askDismissed && !askedBefore && (ahead.chapterIdx > at.chapterIdx || hidden > 0);
  /** 以前问过一次、选了不换：这是第二次问，再不换就不问了。 */
  const lastAsk = !!session.keptAt;
  const declineAsk = () => {
    setAskDismissed(true);
    if (ahead) actions.declineAdvance(ahead);
  };
  const confirmAdvance = () => {
    if (!ahead) return;
    Alert.alert(
      `让${session.target}知道后来的事？`,
      `TA 会知道到「${aheadTitle}」为止的事，之前聊的都还在。要按新的进度备一份小传，没有现成的就得等一分钟左右。换了之后回不到现在这个样子。`,
      [
        { text: '不换', style: 'cancel' },
        { text: '让 TA 知道', onPress: () => actions.advanceTo(ahead) },
      ],
    );
  };

  // 这一轮从什么时候开始写的（状态卡上的用时）
  const startedAt = useRef(preset?.startedAt ?? Date.now());
  const wasBusy = useRef(false);
  if (busy && !wasBusy.current && preset?.startedAt === undefined) startedAt.current = Date.now();
  wasBusy.current = busy;

  const [sheet, setSheet] = useState<'more' | 'typography' | null>(preset?.sheet ?? null);
  const [showDossier, setShowDossier] = useState(preset?.dossier !== undefined);
  const swapTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const afterSheet = (fn: () => void) => {
    setSheet(null);
    if (swapTimer.current) clearTimeout(swapTimer.current);
    swapTimer.current = setTimeout(fn, SHEET_SWAP_MS);
  };
  useEffect(() => () => void (swapTimer.current && clearTimeout(swapTimer.current)), []);

  // 离开不拦：正在写的一轮留在后台接着写完、自己存档，回到这一档接着看。
  const leave = onBack;

  // 左边缘右滑 / 安卓返回键：先收浮层、再关小传，最后才回首页（后登记的在上面）
  useBackLayer(true, leave);
  useBackLayer(showDossier, () => setShowDossier(false));
  useBackLayer(sheet !== null, () => setSheet(null));

  const last = session.turns[session.turns.length - 1];
  const canRewrite = session.mode === 'story' && !busy && last?.role === 'assistant' && last.status === 'done';
  const rewrite = () =>
    afterSheet(() =>
      Alert.alert('重写这一段？', '现在这一段会被丢掉，用同一句话再写一次，会再花一次钱。', [
        { text: '不了', style: 'cancel' },
        { text: '重写', style: 'destructive', onPress: () => actions.regenerate() },
      ]),
    );

  const changeQuality = (q: RoleplayQuality) => {
    actions.setQuality(q);
    onQualityChange?.(session.mode, q);
  };

  return (
    <View style={[styles.root, { backgroundColor: p.bg }]} testID={`rp-session-${session.mode}`}>
      <NavBar
        title={session.target}
        meta={<ScopeLine lead={`你是${session.persona.name}`} verb="停在" chapter={atTitle} testID="rp-session-scope" />}
        onBack={leave}
        bordered
        right={<IconButton icon="more" label="更多" onPress={() => setSheet('more')} testID="rp-more" />}
      />

      {showAsk && (
        <View style={styles.banner} testID="rp-advance-ask">
          <Notice
            tone="info"
            title={`这场戏停在 ${atTitle}`}
            hint={
              (hidden > 0
                ? `这一档里有 ${hidden} 条是后来在「${aheadTitle}」聊的，${session.target}眼下不记得。`
                : `你已经读到「${aheadTitle}」。${session.target}还是那时候的 TA，不知道后来的事。`) +
              (lastAsk ? '不换就一直是这样，这次关掉以后不再问（「更多」里随时能换）。' : '不换就一直是这样。')
            }
            action={{ label: `让 TA 知道后来的事`, onPress: confirmAdvance }}
            onDismiss={declineAsk}
          />
        </View>
      )}
      {preparing && (
        <View style={styles.banner} testID="rp-preparing">
          <LiveCard
            text={stageLine({ stage, kind: 'chat', target: session.target }).text}
            detail="大约一分钟。可以先回去看书，备好了这一档就用新的。"
            startedAt={startedAt.current}
            testID="rp-preparing-live"
          />
          <TextAction label="停下" onPress={() => actions.stop()} testID="rp-preparing-stop" style={styles.bannerStop} />
        </View>
      )}

      {session.mode === 'chat' ? (
        <ChatView state={state} actions={actions} rs={rs} startedAt={startedAt.current} onOpenSettings={onOpenSettings} />
      ) : (
        <StoryView state={state} actions={actions} rs={rs} colorDialogue={settings.typesetDialogue} startedAt={startedAt.current} onOpenSettings={onOpenSettings} />
      )}

      <Sheet visible={sheet === 'more'} onClose={() => setSheet(null)} flush inline testID="rp-more-sheet">
        <View style={styles.menu}>
          <MenuRow
            icon="book"
            label="看小传"
            hint={`${session.target}是怎么被立起来的`}
            onPress={() => {
              setSheet(null);
              setShowDossier(true);
            }}
            testID="rp-more-dossier"
          />
          {canAdvance && (
            <MenuRow
              icon="refresh"
              label="让 TA 知道后来的事"
              hint={`挪到你读到的「${aheadTitle}」`}
              onPress={() => afterSheet(confirmAdvance)}
              testID="rp-more-advance"
            />
          )}
          {/* 文笔：和别的行同一个样子（图标 + 名字 + 说明），右边直接切换，不用再进一层 */}
          <View style={styles.qualityRow}>
            <Icon name="quill" size={20} color={p.muted} />
            <View style={styles.qualityText}>
              <Text style={[styles.qualityLabel, { color: p.text }]}>文笔</Text>
              <Text style={[styles.qualityHint, { color: p.muted }]}>{QUALITY_COPY[session.quality].hint}</Text>
            </View>
            <View style={styles.qualitySwitch}>
              <Segmented
                testID="rp-more-quality"
                value={session.quality}
                onChange={changeQuality}
                options={[
                  { value: 'fast', label: QUALITY_COPY.fast.label },
                  { value: 'fine', label: QUALITY_COPY.fine.label },
                ]}
              />
            </View>
          </View>
          <MenuRow icon="type" label="排版" hint="字体、字号、行距、主题，和看书是同一套" onPress={() => afterSheet(() => setSheet('typography'))} testID="rp-more-typography" />
          {session.mode === 'story' && busy && (
            <MenuRow
              icon="close"
              label="停下这一段"
              hint="已经写出来的字会留着"
              onPress={() => {
                setSheet(null);
                actions.stop();
              }}
              testID="rp-more-stop"
            />
          )}
          {canRewrite && <MenuRow icon="undo" label="重写这一段" hint="丢掉最后一段，用同一句话再写一次" onPress={rewrite} testID="rp-more-rewrite" />}
          <MenuRow
            icon="trash"
            label="删除这一档"
            danger
            onPress={() => afterSheet(() => confirmDelete(session.target, session.mode, onDelete))}
            testID="rp-more-delete"
          />
        </View>
      </Sheet>
      <ReaderSettingsSheet visible={sheet === 'typography'} onClose={() => setSheet(null)} inline />

      {showDossier && (
        <View style={StyleSheet.absoluteFill}>
          <DossierScreen
            store={store}
            bookId={book.id}
            chapters={chapters}
            target={session.target}
            focus={session.persona.kind === 'book' ? session.persona.name : ''}
            at={at}
            pinnedId={session.dossiers?.target}
            rs={rs}
            building={busy && stage?.kind === 'dossier'}
            onRebuild={() => actions.rebuildDossier()}
            rebuildDisabled={busy || state.cardsBusy}
            onBack={() => setShowDossier(false)}
            preset={preset?.dossier}
          />
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  menu: { paddingTop: space.xs },
  banner: { paddingHorizontal: GUTTER, paddingTop: space.sm },
  bannerStop: { alignSelf: 'flex-end', paddingRight: 0 },
  qualityRow: { flexDirection: 'row', alignItems: 'center', gap: space.lg, minHeight: 54, paddingHorizontal: GUTTER, paddingVertical: space.sm },
  qualityText: { flex: 1, minWidth: 0 },
  qualitySwitch: { width: 124 },
  qualityLabel: { ...type.body, fontWeight: '500' },
  qualityHint: { ...type.caption, marginTop: 1 },
});
