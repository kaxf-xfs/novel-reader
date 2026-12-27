/**
 * 入戏 · 存档页：导航栏 +「更多」+ 对话页 / 番外页的正文区 + 人物小传（盖在上面的二级页）。
 *
 * SessionScreen 把状态机（useRoleplaySession）接进来；SessionView 是纯视图，只认
 * 「状态 + 能做的事」——截图预览直接给它一份摆好的状态。
 * 小传页盖在正文区上面而不是换页：正文区一直挂着，看小传不会打断正在写的一轮。
 * 离开这一页也不打断：状态机住在 liveSessions 里，回来接着看（见 useRoleplaySession）。
 * 「更多」和排版面板画在同一层里（inline），不在入戏这个全屏 Modal 里再开原生 Modal。
 */
import { useEffect, useRef, useState } from 'react';
import { Alert, StyleSheet, Text, View } from 'react-native';

import type { BookRecord, ChapterRecord } from '../../lib/import/repository';
import type { ControllerEnv, ControllerState } from '../../lib/roleplay/controller';
import type { Dossier } from '../../lib/roleplay/dossier';
import type { ReadPos } from '../../lib/roleplay/position';
import type { RoleplayStore } from '../../lib/roleplay/store';
import type { RoleplayQuality, RoleplaySession } from '../../lib/roleplay/types';
import { ReaderSettingsSheet } from '../../settings/ReaderSettingsSheet';
import { Icon } from '../../writer/icons';
import { GUTTER, space, type } from '../../writer/theme';
import { IconButton, MenuRow, NavBar, Sheet, usePalette } from '../../writer/ui';
import { ChatView } from './ChatView';
import { DossierScreen } from './DossierScreen';
import { QUALITY_COPY, ScopeLine, Segmented, useLook } from './parts';
import { confirmDelete } from './RoleplayHome';
import type { SessionActions } from './sessionActions';
import { StoryView } from './StoryView';
import { useBackLayer } from './layers';
import { stopAndSettle } from './liveSessions';
import { useRoleplaySession } from './useRoleplaySession';

/** 一个浮层收起、另一个升起之间留的时间（两个原生浮层不同时可见）。 */
const SHEET_SWAP_MS = 300;

interface SessionCommon {
  book: BookRecord;
  chapters: ChapterRecord[];
  getPos: () => ReadPos;
  store: RoleplayStore;
  chapterLabel: string;
  onOpenSettings: () => void;
  /** 读者在「更多」里改了文笔（外面把它记成下次的默认）。 */
  onQualityChange?: (mode: RoleplaySession['mode'], quality: RoleplayQuality) => void;
}

export interface SessionScreenProps extends SessionCommon {
  session: RoleplaySession;
  /** 新开的番外：进来后自动把由头发出去（只发一次）。 */
  premise?: string;
  env: Pick<ControllerEnv, 'getDeps' | 'codexNotesFor'>;
  /** 回首页。带上离开时的存档，首页的列表马上就对。 */
  onBack: (session: RoleplaySession) => void;
  onDeleted: (sessionId: string) => void;
}

export function SessionScreen({ session, premise, env, onBack, onDeleted, ...common }: SessionScreenProps) {
  const { book, chapters, getPos, store } = common;
  const handle = useRoleplaySession(session, { getDeps: env.getDeps, codexNotesFor: env.codexNotesFor, book, chapters, getPos });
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

  return <SessionView {...common} state={handle} actions={controller} onBack={() => onBack(controller.getState().session)} onDelete={() => void remove()} />;
}

export interface SessionViewProps extends SessionCommon {
  state: ControllerState;
  actions: SessionActions;
  onBack: () => void;
  onDelete: () => void;
  /** 截图预览用。 */
  preset?: { sheet?: 'more'; dossier?: Dossier | null; startedAt?: number };
}

export function SessionView({ state, actions, book, chapters, getPos, store, chapterLabel, onOpenSettings, onQualityChange, onBack, onDelete, preset }: SessionViewProps) {
  const { rs, settings } = useLook();
  const p = usePalette();
  const { session, busy, stage } = state;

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
        meta={<ScopeLine lead={`你是${session.persona.name}`} chapter={chapterLabel} testID="rp-session-scope" />}
        onBack={leave}
        bordered
        right={<IconButton icon="more" label="更多" onPress={() => setSheet('more')} testID="rp-more" />}
      />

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
            getPos={getPos}
            rs={rs}
            building={busy && stage?.kind === 'dossier'}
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
  qualityRow: { flexDirection: 'row', alignItems: 'center', gap: space.lg, minHeight: 54, paddingHorizontal: GUTTER, paddingVertical: space.sm },
  qualityText: { flex: 1, minWidth: 0 },
  qualitySwitch: { width: 124 },
  qualityLabel: { ...type.body, fontWeight: '500' },
  qualityHint: { ...type.caption, marginTop: 1 },
});
