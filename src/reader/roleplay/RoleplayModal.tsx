/**
 * 入戏：全屏弹层 + 里面的几页（首页 → 新开一档 → 存档页；人物小传从存档页进）。
 *
 * 内容只在打开时挂载：关着的时候不读存档、不占内存。正在写的一轮不跟着关：
 * 状态机住在 liveSessions 里，关掉入戏回去看书也接着写完、自己存档。颜色全部跟阅读主题走。
 *
 * 左边缘右滑返回（和图鉴一样）：先退里面的层（浮层 → 小传 → 存档页 → 新开一档），在首页才关掉入戏。
 * Modal 开 transparent，拖动时露出底下的阅读页。里面的浮层都画在同一层（layers.tsx），不再套原生 Modal。
 *
 * 两道门和问书、图鉴是同一组：没配置 AI → 引导去设置；没同意外发 → 先同意。
 * 同意之前这里不发任何请求。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Modal, StyleSheet, Text, View } from 'react-native';

import { EdgeBackSwipe } from '../../components/EdgeBackSwipe';
import type { Codex } from '../../lib/ai/codex';
import type { AiConfig } from '../../lib/ai/config';
import { getStreamingFetch } from '../../lib/ai/streamFetch';
import type { FileGateway } from '../../lib/import/importBook';
import type { BookRecord, ChapterRecord } from '../../lib/import/repository';
import { codexNotes } from '../../lib/roleplay/codexNotes';
import { defaultRoleplayStore } from '../../lib/roleplay/expoRoleplayStore';
import { clampPos, codexCutoff, maxPos, samePos, type ReadPos } from '../../lib/roleplay/position';
import type { RoleplayDeps } from '../../lib/roleplay/run';
import { metaOf, type RoleplayStore } from '../../lib/roleplay/store';
import type { RoleplayMode, RoleplayQuality, RoleplaySession, SessionMeta } from '../../lib/roleplay/types';
import { Icon, type IconName } from '../../writer/icons';
import { space, type } from '../../writer/theme';
import { Button, IconButton, NavBar, PaletteProvider, usePalette } from '../../writer/ui';
import { BackStackProvider, OverlayHost, createBackStack } from './layers';
import { getLiveSession, stopAndSettle } from './liveSessions';
import { NewSessionScreen } from './NewSessionScreen';
import { useLook } from './parts';
import { chapterTitleAt } from './stageText';
import { RoleplayHome } from './RoleplayHome';
import { SessionScreen } from './SessionScreen';

export interface RoleplayModalProps {
  visible: boolean;
  onClose: () => void;
  /** AI 已启用且填了 Key。 */
  configured: boolean;
  /** 读者同意过把读过的内容发给 AI 服务。 */
  consented: boolean;
  onOpenSettings: () => void;
  onConsent: () => void;
  book: BookRecord;
  chapters: ChapterRecord[];
  fs: FileGateway;
  aiConfig: AiConfig;
  /** 读者眼下读到的位置。 */
  getPos: () => ReadPos;
  /** 顶上「读到 XX」用。 */
  currentChapterLabel: string;
  /** 已按阅读进度过滤过的图鉴。 */
  codex: Codex;
  /**
   * 按任意一章过滤的图鉴（cutoff = 读完的最后一章）。存档钉着自己的时间点，立传时的读书笔记、
   * 新开一档选了更早时间点时的人物名单，都要按那个时间点取，不能拿眼下的。不传就一直用 codex。
   */
  codexAt?: (cutoffChapter: number) => Codex;
  /** 本章出场的人。 */
  presentNames: string[];
  /** 从人物卡进来时预选的对方：直接落在「新开一档」。 */
  initialTarget?: string | null;
  /** 不传用按书落盘的默认实现；测试注入内存版。 */
  store?: RoleplayStore;
  fetchStream?: typeof fetch;
  fetchPlain?: typeof fetch;
}

type Route =
  | { name: 'home' }
  | { name: 'new'; mode: RoleplayMode; target: string | null }
  | { name: 'session'; session: RoleplaySession; premise?: string; fresh?: boolean };

/** 弹层外壳。 */
export function RoleplayModal(props: RoleplayModalProps) {
  // 安卓返回键和左边缘右滑走同一个「退一层」（由里面按当前页面决定）
  const backRef = useRef<() => void>(props.onClose);
  return (
    <Modal visible={props.visible} transparent animationType="slide" onRequestClose={() => backRef.current()}>
      {props.visible ? <RoleplayBody {...props} backRef={backRef} /> : null}
    </Modal>
  );
}

function RoleplayBody(props: RoleplayModalProps & { backRef: { current: () => void } }) {
  const { onClose, configured, consented, onOpenSettings, onConsent, book, chapters, currentChapterLabel, codex, presentNames, initialTarget } = props;
  const { rs, palette } = useLook();
  const store = useMemo(() => props.store ?? defaultRoleplayStore(), [props.store]);
  const fetchStream = useMemo(() => props.fetchStream ?? getStreamingFetch() ?? undefined, [props.fetchStream]);

  // 依赖每次用的时候现取：读者中途改了 AI 配置、往后读了几段，都能跟上
  const latest = useRef(props);
  latest.current = props;
  const getDeps = useCallback(
    (): RoleplayDeps => ({ fs: latest.current.fs, store, config: latest.current.aiConfig, fetchStream, fetchPlain: latest.current.fetchPlain }),
    [store, fetchStream],
  );
  const getPos = useCallback(() => latest.current.getPos(), []);
  // 图鉴按这场戏的时间点取（读完的最后一章 = 时间点所在章的前一章）。同一个 cutoff 连着用，记一份。
  const codexCache = useRef<{ source: unknown; cutoff: number; codex: Codex } | null>(null);
  const codexAt = useCallback((cutoff: number): Codex => {
    const { codex: shown, codexAt: at } = latest.current;
    if (!at) return shown;
    const hit = codexCache.current;
    if (hit && hit.source === at && hit.cutoff === cutoff) return hit.codex;
    const made = at(cutoff);
    codexCache.current = { source: at, cutoff, codex: made };
    return made;
  }, []);
  // 外面没给按章过滤的图鉴时不带读书笔记：眼下的图鉴可能比这场戏的时间点靠后，宁可不给。
  const codexNotesFor = useCallback(
    (name: string, pos: ReadPos, wholeChapter?: boolean) => (latest.current.codexAt ? codexNotes(codexAt(codexCutoff(pos, wholeChapter)), name) : undefined),
    [codexAt],
  );
  const furthestRef = useRef<ReadPos | null>(null);
  const getLimit = useCallback(() => furthestRef.current, []);
  const env = useMemo(() => ({ getDeps, codexNotesFor, getLimit }), [getDeps, codexNotesFor, getLimit]);

  const ready = configured && consented;
  const [route, setRoute] = useState<Route>(() => (initialTarget ? { name: 'new', mode: 'chat', target: initialTarget } : { name: 'home' }));

  // ── 这本书的存档 ──────────────────────────────────────────────────────
  const [sessions, setSessions] = useState<SessionMeta[] | null>(null);
  const [brokenId, setBrokenId] = useState<string | null>(null);
  const alive = useRef(true);
  useEffect(
    () => () => {
      alive.current = false;
    },
    [],
  );
  // 读到过的最远的地方（新开一档选时间点的上限，也是存档时间点的上限）：记着的 + 眼下的 +
  // 存档和小传盖着的位置（都是读过的凭据：这个记录是后来才加的，老用户靠它们补）。
  // 和存档列表一起读：列表显示出来的时候它已经算好了，点开存档不会抢在它前面。
  const [furthest, setFurthest] = useState<ReadPos>(() => clampPos(getPos(), chapters.length));
  furthestRef.current = furthest;
  const reload = useCallback(async () => {
    const [list, saved, metas] = await Promise.all([store.listSessions(book.id), store.loadFurthest(book.id), store.listDossiers(book.id)]);
    const now = clampPos(getPos(), chapters.length);
    // 写回盘上的只有读过的凭据（记着的 + 存档和小传盖着的）：眼下的位置可能只是从目录跳过来看一眼，
    // 它够不够格算「读到过」由阅读页的停留规则定（furthest.ts），这里不替它记，不然一打开入戏就永久抬高了。
    const proven = maxPos(saved, ...metas.map((m) => m.at), ...list.map((m) => m.at));
    const far = clampPos(maxPos(furthestRef.current, proven, now) ?? now, chapters.length);
    furthestRef.current = far;
    if (proven) void store.noteFurthest(book.id, clampPos(proven, chapters.length));
    if (!alive.current) return;
    setSessions(list);
    setFurthest((cur) => (samePos(cur, far) ? cur : far));
  }, [store, book.id, chapters.length, getPos]);
  useEffect(() => {
    if (ready) void reload();
  }, [ready, reload]);

  const opening = useRef(false);
  const openSession = async (meta: SessionMeta) => {
    if (opening.current) return;
    // 这一档还在后台写：直接拿那一台状态机手里的存档（盘上的还是发出这一轮时的样子）
    const live = getLiveSession(meta.id);
    if (live) {
      setBrokenId(null);
      setRoute({ name: 'session', session: live.controller.getState().session });
      return;
    }
    opening.current = true;
    setBrokenId(null);
    try {
      const session = await store.loadSession(book.id, meta.id);
      if (!alive.current) return;
      if (session) setRoute({ name: 'session', session });
      else setBrokenId(meta.id);
    } finally {
      opening.current = false;
    }
  };

  const deleteSession = async (id: string) => {
    const live = getLiveSession(id);
    if (live) await stopAndSettle(live.controller);
    await store.deleteSession(book.id, id);
    if (!alive.current) return;
    setBrokenId((b) => (b === id ? null : b));
    setSessions((list) => (list ? list.filter((m) => m.id !== id) : list));
  };

  /** 从存档页回首页：先用手里的存档把列表补对，稍后再按盘上的校一遍。 */
  const backHome = (final?: RoleplaySession) => {
    if (final && final.turns.length > 0) {
      const meta = metaOf(final);
      setSessions((list) => [meta, ...(list ?? []).filter((m) => m.id !== meta.id)].sort((a, b) => b.updatedAt - a.updatedAt));
    }
    setRoute({ name: 'home' });
    setTimeout(() => void reload(), 500);
  };

  const rememberQuality = async (mode: RoleplayMode, quality: RoleplayQuality) => {
    const prefs = await store.loadPrefs();
    await store.savePrefs({ ...prefs, ...(mode === 'chat' ? { chatQuality: quality } : { storyQuality: quality }) });
  };

  const common = { book, chapters, getPos, store };

  // ── 退一层 ───────────────────────────────────────────────────────────
  const backStack = useMemo(() => createBackStack(), []);
  const atRoot = !ready || route.name === 'home';
  const goBack = () => {
    if (!ready) return onClose();
    if (backStack.back()) return; // 存档页里的浮层、小传、存档页本身
    if (route.name === 'new') return backHome();
    onClose();
  };
  props.backRef.current = goBack;

  const page = () => {
    if (!configured) {
      return (
        <Gate
          testID="rp-need-config"
          icon="link"
          title="先连接一个 AI 服务"
          body="填入 API Key 并打开「启用」，就能和书里的人对话、写番外。支持 DeepSeek 等 OpenAI 兼容服务，Key 只保存在这台手机上。"
          cta="去设置"
          ctaId="rp-open-settings"
          onPress={onOpenSettings}
          onClose={onClose}
        />
      );
    }
    if (!consented) {
      return (
        <Gate
          testID="rp-consent-gate"
          icon="sparkle"
          title="开始之前"
          body="入戏会把你已经读过的正文发送到你配置的 AI 服务，用来给人物立小传、写对话和番外。还没读到的内容不会被发送。"
          cta="同意并继续"
          ctaId="rp-consent"
          onPress={onConsent}
          onClose={onClose}
        />
      );
    }
    if (route.name === 'new') {
      return (
        <NewSessionScreen
          {...common}
          chapterLabel={currentChapterLabel}
          codex={codex}
          codexAt={props.codexAt ? codexAt : undefined}
          furthest={furthest}
          presentNames={presentNames}
          getDeps={getDeps}
          codexNotesFor={codexNotesFor}
          initialMode={route.mode}
          initialTarget={route.target}
          onBack={() => backHome()}
          onStart={(session, premise) => setRoute({ name: 'session', session, premise, fresh: true })}
        />
      );
    }
    if (route.name === 'session') {
      return (
        <SessionScreen
          key={route.session.id}
          {...common}
          session={route.session}
          premise={route.premise}
          fresh={route.fresh}
          env={env}
          onOpenSettings={onOpenSettings}
          onQualityChange={(mode, q) => void rememberQuality(mode, q)}
          onBack={backHome}
          onDeleted={(id) => {
            setSessions((list) => (list ? list.filter((m) => m.id !== id) : list));
            backHome();
          }}
        />
      );
    }
    return (
      <RoleplayHome
        chapterLabel={currentChapterLabel}
        chapterTitle={(idx) => chapterTitleAt(chapters, idx)}
        theme={rs.theme}
        sessions={sessions}
        brokenId={brokenId}
        onNew={(mode) => setRoute({ name: 'new', mode, target: null })}
        onOpen={(meta) => void openSession(meta)}
        onDelete={(meta) => void deleteSession(meta.id)}
        onClose={onClose}
      />
    );
  };

  return (
    <PaletteProvider value={palette}>
      <BackStackProvider value={backStack}>
        <EdgeBackSwipe onBack={goBack} stayAfterBack={!atRoot} testID="rp-edge-back">
          <View style={[styles.root, { backgroundColor: palette.bg }]} testID="rp-modal">
            <OverlayHost>{page()}</OverlayHost>
          </View>
        </EdgeBackSwipe>
      </BackStackProvider>
    </PaletteProvider>
  );
}

/** 没配置 / 没同意时的引导页：一句话说清为什么、点一下能解决。 */
function Gate({ testID, icon, title, body, cta, ctaId, onPress, onClose }: {
  testID: string;
  icon: IconName;
  title: string;
  body: string;
  cta: string;
  ctaId: string;
  onPress: () => void;
  onClose: () => void;
}) {
  const p = usePalette();
  return (
    <View style={styles.root} testID={testID}>
      <NavBar title="入戏" right={<IconButton icon="close" label="关闭" onPress={onClose} testID="rp-close" />} />
      <View style={styles.gate}>
        <View style={[styles.gateIcon, { backgroundColor: p.surface, borderColor: p.hair }]}>
          <Icon name={icon} size={24} color={p.muted} />
        </View>
        <Text style={[styles.gateTitle, { color: p.heading }]}>{title}</Text>
        <Text style={[styles.gateBody, { color: p.muted }]}>{body}</Text>
        <Button label={cta} onPress={onPress} style={styles.gateButton} testID={ctaId} />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  gate: { flex: 1, alignItems: 'center', paddingHorizontal: 36, paddingTop: 96 },
  gateIcon: { width: 60, height: 60, borderRadius: 30, alignItems: 'center', justifyContent: 'center', borderWidth: StyleSheet.hairlineWidth, marginBottom: space.xl },
  gateTitle: { ...type.title, textAlign: 'center' },
  gateBody: { ...type.callout, lineHeight: 22, textAlign: 'center', marginTop: space.sm },
  gateButton: { alignSelf: 'stretch', marginTop: space.xxl },
});
