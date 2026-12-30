/**
 * 入戏 · 新开一档：和谁、我是谁、从哪里起、玩法、文笔，一屏定完，底部一个「开始」。
 *
 * 「从哪里起」是这场戏的时间点：默认眼下，也可以往前挑任意一章（上限是读到过的最远的地方），
 * 不用为了入戏把书翻回去。定下之后存档就钉在那里。选了更早的时间点，人物名单也换成那时的图鉴。
 *
 * 这一页只做选择，不发请求——例外是读者自己点的两个：「帮我想几个」（番外的由头灵感）和
 * 「自己设一个」设定框下的「整理一下」（语音输入的设定修错字、理顺）。
 * 「开始」之后才建存档；立传、写第一轮都在存档页里做，等待也在那里说清楚。
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { Keyboard, KeyboardAvoidingView, Platform, ScrollView, StyleSheet, Text, View } from 'react-native';

import { AiError } from '../../lib/ai/client';
import type { Codex } from '../../lib/ai/codex';
import type { BookRecord, ChapterRecord } from '../../lib/import/repository';
import { codexNameSet } from '../../lib/roleplay/codexNotes';
import { newSession, roleplayErrorText } from '../../lib/roleplay/controller';
import { DOSSIER_PROMPT_VERSION, pickDossier, type DossierMeta } from '../../lib/roleplay/dossier';
import { readChapterBlocksUpTo } from '../../lib/roleplay/passages';
import { clampPos, codexCutoff, comparePos, maxPos, posLE, type ReadPos } from '../../lib/roleplay/position';
import { runPremiseIdeas, tidyPersonaNote, type RoleplayDeps } from '../../lib/roleplay/run';
import type { RoleplayStore } from '../../lib/roleplay/store';
import { RoleplayError, type Persona, type RoleplayMode, type RoleplayPrefs, type RoleplayQuality, type RoleplaySession, type RoleplayStage } from '../../lib/roleplay/types';
import { Icon } from '../../writer/icons';
import { animateLayout } from '../../writer/story/parts';
import { GUTTER, insets, radius, space, type } from '../../writer/theme';
import { Button, Field, NavBar, Notice, Skeleton, Tap, usePalette } from '../../writer/ui';
import { PeoplePicker } from './PeoplePicker';
import { FieldLabel, LiveCard, QualityPicker, QuietNote, ScopeLine, Segmented, TextAction } from './parts';
import { bookPersona, orderedPeople, resolveTypedName, topPerson, type PersonOption } from './people';
import { useBackLayer } from './layers';
import { chapterTitleAt, firstTimeNotice, newPointNotice, stageLine } from './stageText';
import { TimePointScreen, type When, type WhenChoice } from './TimePointScreen';
import { useKeyboardUp } from './useKeyboardUp';

/** 「我是」先露几个人。 */
const PERSONA_PREVIEW = 5;

type TargetMode = 'pick' | 'manual';
type PersonaMode = 'pick' | 'manual' | 'custom';

/** 截图预览用：直接摆出某个状态（不发请求）。 */
export interface NewSessionPreset {
  target?: string;
  targetTyped?: string;
  personaMode?: PersonaMode;
  customName?: string;
  customNote?: string;
  /** 设定刚整理过：这是整理前的原文（出「撤销」）。 */
  tidyBefore?: string;
  /** 设定正在整理。 */
  tidyBusy?: boolean;
  scene?: string;
  premise?: string;
  ideas?: string[];
  ideasStage?: RoleplayStage;
  /** 直接摆出挑好的时间点 / 打开「从哪里起」那一页。 */
  when?: When;
  showWhen?: boolean;
}

export interface NewSessionProps {
  book: BookRecord;
  chapters: ChapterRecord[];
  /** 已按阅读进度过滤过的图鉴（眼下的）。 */
  codex: Codex;
  /** 按任意一章过滤的图鉴（cutoff = 读完的最后一章）。选了更早的时间点时，人物名单用那时的。不传就一直用 codex。 */
  codexAt?: (cutoffChapter: number) => Codex;
  presentNames: string[];
  getPos: () => ReadPos;
  /** 读到过的最远的位置：时间点最远选到这里。 */
  furthest: ReadPos;
  chapterLabel: string;
  store: RoleplayStore;
  getDeps: () => RoleplayDeps;
  codexNotesFor: (name: string, pos: ReadPos, wholeChapter?: boolean) => string | undefined;
  initialMode: RoleplayMode;
  /** 从人物卡进来时预选的对方。 */
  initialTarget?: string | null;
  onBack: () => void;
  /** premise：番外的由头，进存档页后自动发出去。 */
  onStart: (session: RoleplaySession, premise?: string) => void;
  preset?: NewSessionPreset;
}

export function NewSessionScreen(props: NewSessionProps) {
  const { store } = props;
  const [prefs, setPrefs] = useState<RoleplayPrefs | null>(null);
  useEffect(() => {
    let alive = true;
    void store.loadPrefs().then((p) => alive && setPrefs(p));
    return () => {
      alive = false;
    };
  }, [store]);

  // 偏好是本机读的，一眨眼的事；等它到了再摆表单，默认值不会先错再跳
  if (!prefs) {
    return (
      <View style={styles.root} testID="rp-new-loading">
        <NavBar title="新开一档" onBack={props.onBack} />
        <View style={styles.loading}>
          {[40, 100, 78, 40, 100].map((w, i) => (
            <Skeleton key={i} width={`${w}%`} height={i % 3 === 0 ? 14 : 34} style={{ marginBottom: i % 3 === 2 ? 30 : 12 }} />
          ))}
        </View>
      </View>
    );
  }
  return <Form {...props} prefs={prefs} />;
}

interface PersonaDraft {
  mode: PersonaMode;
  name: string | null;
  customName: string;
  customNote: string;
}

/** 默认代入谁：上次代入的人（这本书里找得到才算），没有就取最要紧的那个。 */
function defaultPersona(people: PersonOption[], last: Persona | undefined, target: string): PersonaDraft {
  const blank = { name: null, customName: '', customNote: '' };
  if (last?.kind === 'custom') return { mode: 'custom', name: null, customName: last.name, customNote: last.note ?? '' };
  if (last?.kind === 'book' && last.name !== target && people.some((p) => p.name === last.name)) {
    return { ...blank, mode: 'pick', name: last.name };
  }
  const first = topPerson(people, target);
  if (first) return { ...blank, mode: 'pick', name: first.name };
  return { ...blank, mode: 'custom' };
}

function Form(props: NewSessionProps & { prefs: RoleplayPrefs }) {
  const { book, chapters, presentNames, getPos, chapterLabel, store, getDeps, codexNotesFor, initialTarget, onBack, onStart, preset, prefs } = props;
  const p = usePalette();
  const keyboardUp = useKeyboardUp();

  // ── 从哪里起（这场戏的时间点） ──────────────────────────────────────────
  // 眼下的位置在打开这一页时取一次：读者在这一页里不会翻书。
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const nowPos = useMemo(() => clampPos(getPos(), chapters.length), [chapters.length]);
  const furthest = useMemo(() => clampPos(maxPos(props.furthest, nowPos) ?? nowPos, chapters.length), [props.furthest, nowPos, chapters.length]);
  const [when, setWhen] = useState<When>(preset?.when ?? { kind: 'now' });
  const [showWhen, setShowWhen] = useState(!!preset?.showWhen);
  const at = when.kind === 'now' ? nowPos : when.at;
  /** 挑的是「读完这一章的时候」：这一章算整章读完，这一章才出场的人也能选。 */
  const whole = when.kind === 'chapter' && !!when.whole;
  useBackLayer(showWhen, () => setShowWhen(false));

  // 选了别的时间点：人物名单、别名都按那时的图鉴来（那时还没出场的人不列）。
  const codexAt = props.codexAt;
  const codex = useMemo(
    () => (when.kind !== 'now' && codexAt ? codexAt(codexCutoff(at, whole)) : props.codex),
    [when.kind, codexAt, at.chapterIdx, whole, props.codex], // eslint-disable-line react-hooks/exhaustive-deps
  );
  const people = useMemo(() => orderedPeople(codex, when.kind === 'now' ? presentNames : []), [codex, presentNames, when.kind]);

  const [mode, setMode] = useState<RoleplayMode>(props.initialMode);

  // ── 和谁 ──────────────────────────────────────────────────────────────
  const preTarget = preset?.target ?? initialTarget ?? null;
  const preKnown = !!preTarget && people.some((x) => x.name === preTarget);
  const [targetMode, setTargetMode] = useState<TargetMode>(people.length === 0 || (!!preTarget && !preKnown) || !!preset?.targetTyped ? 'manual' : 'pick');
  const [target, setTarget] = useState<string | null>(preKnown ? preTarget : null);
  const [targetTyped, setTargetTyped] = useState(preset?.targetTyped ?? (preTarget && !preKnown ? preTarget : ''));
  const targetName = targetMode === 'pick' ? target ?? '' : resolveTypedName(people, targetTyped);

  // ── 我是 ──────────────────────────────────────────────────────────────
  const [personaDraft] = useState(() => {
    const d = defaultPersona(people, prefs.lastPersona, preKnown ? (preTarget as string) : '');
    if (!preset?.personaMode) return d;
    return { ...d, mode: preset.personaMode, customName: preset.customName ?? d.customName, customNote: preset.customNote ?? d.customNote };
  });
  const [personaMode, setPersonaMode] = useState<PersonaMode>(personaDraft.mode);
  const [persona, setPersona] = useState<string | null>(personaDraft.name);
  const [personaTyped, setPersonaTyped] = useState('');
  const [customName, setCustomName] = useState(personaDraft.customName);
  const [customNote, setCustomNote] = useState(personaDraft.customNote);

  // ── 整理设定（语音输入后修错字、理顺） ──────────────────────────────────
  const [tidyBusy, setTidyBusy] = useState(!!preset?.tidyBusy);
  /** 最近一次整理：整理前的原文和整理后的结果。设定还是那份结果时才给「撤销」。 */
  const [tidyUndo, setTidyUndo] = useState<{ before: string; after: string } | null>(
    preset?.tidyBefore !== undefined ? { before: preset.tidyBefore, after: personaDraft.customNote } : null,
  );
  const [tidyNotice, setTidyNotice] = useState<{ kind: 'error' | 'stale' | 'same'; text: string } | null>(null);
  const tidyAbort = useRef<AbortController | null>(null);
  // 结果回来时比的是设定框眼下的字（闭包里的是点按钮那一刻的）
  const noteNow = useRef(customNote);
  noteNow.current = customNote;

  const personaChoices = useMemo(() => people.filter((x) => x.name !== targetName), [people, targetName]);
  const personaObj = useMemo<Persona | null>(() => {
    if (personaMode === 'pick') return persona ? bookPersona(codex, persona) : null;
    if (personaMode === 'manual') {
      const name = resolveTypedName(people, personaTyped);
      return name ? bookPersona(codex, name) : null;
    }
    const name = customName.trim();
    if (!name) return null;
    const note = customNote.trim();
    return note ? { kind: 'custom', name, note } : { kind: 'custom', name };
  }, [personaMode, persona, personaTyped, customName, customNote, codex, people]);

  const chooseTarget = (name: string) => {
    setTargetMode('pick');
    setTarget(name);
    // 对方正好是眼下代入的人：把「我是」换成下一个，不让两边是同一个人
    if (personaMode === 'pick' && persona === name) setPersona(topPerson(people, name)?.name ?? null);
  };

  // ── 玩法、文笔 ────────────────────────────────────────────────────────
  const [scene, setScene] = useState(preset?.scene ?? '');
  const [premise, setPremise] = useState(preset?.premise ?? '');
  const [qualities, setQualities] = useState<Record<RoleplayMode, RoleplayQuality>>({ chat: prefs.chatQuality, story: prefs.storyQuality });
  const quality = qualities[mode];
  const changeQuality = (q: RoleplayQuality) => {
    const next = { ...qualities, [mode]: q };
    setQualities(next);
    void store.savePrefs({ ...prefs, chatQuality: next.chat, storyQuality: next.story });
  };

  // ── 帮我想几个由头 ────────────────────────────────────────────────────
  const [ideas, setIdeas] = useState<string[]>(preset?.ideas ?? []);
  const [ideasRun, setIdeasRun] = useState<{ stage: RoleplayStage | null; startedAt: number } | null>(
    preset?.ideasStage ? { stage: preset.ideasStage, startedAt: Date.now() - 23_000 } : null,
  );
  const [ideasError, setIdeasError] = useState<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const mounted = useRef(true);
  useEffect(
    () => () => {
      mounted.current = false;
      abortRef.current?.abort();
      tidyAbort.current?.abort();
    },
    [],
  );
  // 换了人，之前想的由头就不是给这两个人的了
  const pairKey = `${targetName}\u0001${personaObj?.name ?? ''}`;
  const lastPair = useRef(pairKey);
  useEffect(() => {
    if (lastPair.current === pairKey) return;
    lastPair.current = pairKey;
    abortRef.current?.abort();
    setIdeas([]);
    setIdeasError(null);
  }, [pairKey]);

  const askIdeas = async () => {
    if (ideasRun) return;
    if (!targetName || !personaObj || personaObj.name === targetName) {
      setIdeasError('先选好和谁、你是谁，才能帮你想。');
      return;
    }
    const ctrl = new AbortController();
    abortRef.current = ctrl;
    setIdeasError(null);
    setIdeasRun({ stage: null, startedAt: Date.now() });
    try {
      const list = await runPremiseIdeas(getDeps(), {
        book,
        chapters,
        pos: at,
        target: codexNameSet(codex, targetName),
        persona: personaObj,
        codexNotesFor: (name, pos) => codexNotesFor(name, pos, whole),
        signal: ctrl.signal,
        onStage: (stage) => {
          if (mounted.current && !ctrl.signal.aborted) setIdeasRun((r) => (r ? { ...r, stage } : r));
        },
      });
      if (!mounted.current || ctrl.signal.aborted) return;
      if (list.length === 0) setIdeasError('这次没想出来，再点一次试试。');
      else {
        animateLayout();
        setIdeas(list);
      }
    } catch (e) {
      if (!mounted.current || ctrl.signal.aborted || (e instanceof AiError && e.kind === 'cancelled')) return;
      setIdeasError(roleplayErrorText(e));
    } finally {
      if (abortRef.current === ctrl) abortRef.current = null;
      if (mounted.current) setIdeasRun(null);
    }
  };
  const stopIdeas = () => {
    abortRef.current?.abort();
    setIdeasRun(null);
  };

  const tidyNote = async () => {
    const sent = customNote;
    // 同一帧里连点两下时 tidyBusy 还没变：再看一眼有没有在途的请求
    if (tidyBusy || tidyAbort.current || !sent.trim()) return;
    const ctrl = new AbortController();
    tidyAbort.current = ctrl;
    setTidyNotice(null);
    setTidyBusy(true);
    try {
      const out = await tidyPersonaNote(getDeps(), { note: sent, bookTitle: book.title, names: people.map((x) => x.name), signal: ctrl.signal });
      if (!mounted.current || ctrl.signal.aborted) return;
      // 等的时候读者自己动了设定框：读者的字为准，结果不要了
      if (noteNow.current !== sent) {
        setTidyNotice({ kind: 'stale', text: '整理的时候你改了设定，这次的结果没换上。要整理就再点一次。' });
        return;
      }
      if (out === sent.trim()) {
        setTidyNotice({ kind: 'same', text: '看过了，没有要改的地方。' });
        return;
      }
      noteNow.current = out;
      setCustomNote(out);
      setTidyUndo({ before: sent, after: out });
    } catch (e) {
      if (!mounted.current || ctrl.signal.aborted || (e instanceof AiError && e.kind === 'cancelled')) return;
      const why = e instanceof RoleplayError && e.kind === 'empty' ? '这次没整理出来，再点一次试试。' : roleplayErrorText(e);
      setTidyNotice({ kind: 'error', text: `没整理成，原文没动。${why}` });
    } finally {
      if (tidyAbort.current === ctrl) tidyAbort.current = null;
      if (mounted.current) setTidyBusy(false);
    }
  };
  const undoTidy = () => {
    if (!tidyUndo) return;
    noteNow.current = tidyUndo.before;
    setCustomNote(tidyUndo.before);
    setTidyUndo(null);
    setTidyNotice(null);
  };
  const canUndoTidy = !!tidyUndo && customNote === tidyUndo.after;

  // ── 这个时间点有没有现成的小传：没有就提前说一声要等 ─────────────────────
  const focusName = personaObj?.kind === 'book' ? personaObj.name : '';
  const [metas, setMetas] = useState<DossierMeta[]>([]);
  useEffect(() => {
    let alive = true;
    void store.listDossiers(book.id).then((list) => alive && setMetas(list));
    return () => {
      alive = false;
    };
    // 「帮我想几个」会顺带立传：想完再读一次
  }, [store, book.id, ideas.length]);
  /** 这两个人立过小传的位置（能直接挑的）：不超过读到的最远处，同一个位置只列一次，从后往前。 */
  const points = useMemo(() => {
    const seen = new Set<string>();
    return metas
      .filter((m) => !!targetName && m.name === targetName && m.focus === focusName && m.promptVersion === DOSSIER_PROMPT_VERSION && posLE(m.at, furthest))
      .sort((a, b) => comparePos(b.at, a.at) || b.createdAt - a.createdAt)
      .filter((m) => {
        const key = `${m.at.chapterIdx}:${m.at.blockIdx}`;
        return !seen.has(key) && !!seen.add(key);
      });
  }, [metas, targetName, focusName, furthest]);
  const needsDossier = !!targetName && !pickDossier(metas, targetName, focusName, at);
  const everBuilt = metas.some((m) => m.name === targetName && m.promptVersion === DOSSIER_PROMPT_VERSION);

  /** 第几次挑时间点。挑「读完某一章」要先读一遍那一章有几段，是异步的：晚回来的结果不是最新那次挑的就不要了。 */
  const pickSeq = useRef(0);
  const pickWhen = async (choice: WhenChoice) => {
    const seq = (pickSeq.current += 1);
    setShowWhen(false);
    if (choice.kind === 'now') return setWhen({ kind: 'now' });
    if (choice.kind === 'point') return setWhen({ kind: 'point', at: choice.at });
    const c = Math.min(Math.max(0, choice.chapterIdx), furthest.chapterIdx);
    // 最远的那一章只到读到的那一段；更早的章算读完，位置落在这一章的最后一段。
    let blockIdx = furthest.blockIdx;
    let whole = false;
    if (c < furthest.chapterIdx) {
      try {
        const blocks = await readChapterBlocksUpTo(getDeps().fs, book, chapters, c, { chapterIdx: c + 1, blockIdx: 0 });
        blockIdx = Math.max(0, blocks.length - 1);
        whole = true;
      } catch {
        blockIdx = 0; // 这一章读不出来：退到只看到章名，宁可少给不多给
      }
    }
    if (mounted.current && seq === pickSeq.current) setWhen({ kind: 'chapter', at: { chapterIdx: c, blockIdx }, whole });
  };

  // ── 能不能开始；不能的话差什么 ──────────────────────────────────────────
  const blocker = ((): string | null => {
    if (!targetName) return targetMode === 'manual' ? '还差：写上对方的名字' : '还差：选一下和谁';
    if (!personaObj) {
      if (personaMode === 'custom') return '还差：给自己设的人物起个名字';
      return personaMode === 'manual' ? '还差：写上你代入的人的名字' : '还差：选一下你是谁';
    }
    if (personaObj.name === targetName) return '对方和你不能是同一个人';
    // 选了更早的时间点、名单换成了那时的图鉴：点选的人那时还没出场
    if (when.kind !== 'now' && people.length > 0) {
      if (targetMode === 'pick' && !people.some((x) => x.name === targetName)) return `那个时候书里还没写到${targetName}：换个时间点，或者换个人`;
      if (personaMode === 'pick' && !people.some((x) => x.name === personaObj.name)) return `那个时候书里还没写到${personaObj.name}：换个时间点，或者换个人`;
    }
    if (mode === 'story' && !premise.trim()) return '还差：写一句由头（想不出来就点「帮我想几个」）';
    return null;
  })();

  const start = () => {
    if (blocker || !personaObj) return;
    abortRef.current?.abort();
    tidyAbort.current?.abort();
    const session = newSession({
      bookId: book.id,
      mode,
      target: codexNameSet(codex, targetName),
      persona: personaObj,
      scene: mode === 'chat' ? scene : undefined,
      quality,
      at,
      atEnd: whole,
      // 故意挑了比眼下早的时间点：这一档就是要停在那儿，之后不主动问要不要挪（「更多」里能点）。
      quiet: comparePos(at, nowPos) < 0,
    });
    void store.savePrefs({ ...prefs, chatQuality: qualities.chat, storyQuality: qualities.story, lastPersona: personaObj });
    onStart(session, mode === 'story' ? premise.trim() : undefined);
  };

  // 点进输入框时把那一节挪到键盘上方看得见的地方（读者刚点的，结果就在这）
  const scrollRef = useRef<ScrollView>(null);
  const sectionY = useRef<Record<string, number>>({});
  const reveal = (key: string) => {
    const y = sectionY.current[key];
    if (y === undefined) return;
    setTimeout(() => scrollRef.current?.scrollTo({ y: Math.max(0, y - space.md), animated: true }), 260);
  };
  const [scrolled, setScrolled] = useState(false);

  const atTitle = chapterTitleAt(chapters, at.chapterIdx);
  const summary =
    personaObj && targetName
      ? `你是${personaObj.name}，${mode === 'chat' ? `和${targetName}对话` : `写一段和${targetName}的番外`}${when.kind === 'now' ? '' : `，从「${atTitle}」起`}`
      : '';
  const hint = blocker ?? (needsDossier ? (everBuilt ? newPointNotice(targetName) : firstTimeNotice(targetName)) : summary);
  const whenTitle = when.kind === 'now' ? `眼下 · ${atTitle}` : atTitle;
  const whenSub =
    when.kind === 'now'
      ? '你现在读到的地方'
      : when.kind === 'point' && !needsDossier
        ? '这里立过小传，不用等'
        : at.chapterIdx === furthest.chapterIdx
          ? '你读到过的最远的地方'
          : '读完这一章的时候';
  const ideasLine = ideasRun ? stageLine({ stage: ideasRun.stage, kind: 'ideas', target: targetName }) : null;

  return (
    <View style={styles.root} testID="rp-new">
      <NavBar title="新开一档" onBack={onBack} bordered={scrolled} meta={<ScopeLine lead="只用读过的内容" chapter={chapterLabel} />} />
      <KeyboardAvoidingView style={styles.flex} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
        <ScrollView
          ref={scrollRef}
          style={styles.flex}
          contentContainerStyle={styles.content}
          keyboardShouldPersistTaps="handled"
          keyboardDismissMode="on-drag"
          showsVerticalScrollIndicator={false}
          testID="rp-new-scroll"
          onScroll={(e) => setScrolled(e.nativeEvent.contentOffset.y > 4)}
          scrollEventThrottle={64}
        >
          {/* 和谁 */}
          <View onLayout={(e) => (sectionY.current.target = e.nativeEvent.layout.y)}>
            <FieldLabel label="和谁" note={people.length > 0 ? '书里的一个人' : undefined} />
            {people.length > 0 && (
              <PeoplePicker
                id="rp-target"
                people={people}
                selected={targetMode === 'pick' ? target : null}
                onSelect={chooseTarget}
                extras={[{ key: 'manual', label: '输入名字', icon: 'pen', selected: targetMode === 'manual', onPress: () => setTargetMode('manual') }]}
              />
            )}
            {targetMode === 'manual' && (
              <View style={people.length > 0 && styles.below}>
                <Field
                  value={targetTyped}
                  onChangeText={setTargetTyped}
                  placeholder="书里一个人的名字"
                  autoCorrect={false}
                  maxLength={40}
                  onFocus={() => reveal('target')}
                  testID="rp-target-input"
                />
                <Text style={[styles.note, { color: p.muted }]}>
                  {people.length > 0
                    ? '会到你读过的章节里找这个人；还没写到 TA 的话会告诉你。'
                    : '图鉴里还没有人物，直接写名字就行：会到你读过的章节里找这个人。'}
                </Text>
              </View>
            )}
          </View>

          {/* 我是 */}
          <View style={styles.section} onLayout={(e) => (sectionY.current.persona = e.nativeEvent.layout.y)}>
            <FieldLabel label="我是" note="你代入的人" />
            <PeoplePicker
              id="rp-persona"
              people={personaChoices}
              // 「我是」有默认值、多数时候不用改，少露几个，把地方让给下面
              preview={PERSONA_PREVIEW}
              selected={personaMode === 'pick' ? persona : null}
              onSelect={(name) => {
                setPersonaMode('pick');
                setPersona(name);
              }}
              extras={[
                { key: 'manual', label: '输入名字', icon: 'pen', selected: personaMode === 'manual', onPress: () => setPersonaMode('manual') },
                { key: 'custom', label: '自己设一个', icon: 'plus', selected: personaMode === 'custom', onPress: () => setPersonaMode('custom') },
              ]}
            />
            {personaMode === 'manual' && (
              <View style={styles.below}>
                <Field
                  value={personaTyped}
                  onChangeText={setPersonaTyped}
                  placeholder="书里一个人的名字"
                  autoCorrect={false}
                  maxLength={40}
                  onFocus={() => reveal('persona')}
                  testID="rp-persona-input"
                />
              </View>
            )}
            {personaMode === 'custom' && (
              <View style={styles.below}>
                <Field
                  value={customName}
                  onChangeText={setCustomName}
                  placeholder="名字，比如：过路的书生"
                  autoCorrect={false}
                  maxLength={40}
                  onFocus={() => reveal('persona')}
                  testID="rp-custom-name"
                />
                <Field
                  value={customNote}
                  onChangeText={setCustomNote}
                  multiline
                  minLines={3}
                  placeholder="设定：什么身份，和书里的人是什么关系，知道些什么"
                  maxLength={2000}
                  onFocus={() => reveal('persona')}
                  style={styles.stacked}
                  testID="rp-custom-note"
                />
                {/* 语音输入完点一下：修错字、补标点，设定里的事不动。设定空着就不出，名字一填照样能开始。 */}
                {!!customNote.trim() && (
                  <View style={styles.tidyRow}>
                    <TextAction
                      label={tidyBusy ? '整理中…' : '整理一下'}
                      icon="sparkle"
                      tone="accent"
                      disabled={tidyBusy}
                      onPress={() => void tidyNote()}
                      testID="rp-custom-tidy"
                      style={styles.tidyAction}
                    />
                    {!tidyBusy && (
                      <Text style={[styles.tidyCaption, { color: p.faint }]} numberOfLines={1}>
                        {canUndoTidy ? '整理好了' : '修错字、补标点，不改你写的事'}
                      </Text>
                    )}
                    <View style={styles.flex} />
                    {canUndoTidy && !tidyBusy && <TextAction label="撤销" icon="undo" onPress={undoTidy} testID="rp-custom-undo" style={styles.undoAction} />}
                  </View>
                )}
                {tidyNotice?.kind === 'error' && (
                  <View testID="rp-custom-tidy-error" style={styles.tidyNotice}>
                    <Notice tone="error" title={tidyNotice.text} onDismiss={() => setTidyNotice(null)} />
                  </View>
                )}
                {!!tidyNotice && tidyNotice.kind !== 'error' && (
                  <QuietNote text={tidyNotice.text} onDismiss={() => setTidyNotice(null)} testID={`rp-custom-tidy-${tidyNotice.kind}`} />
                )}
              </View>
            )}
          </View>

          {/* 从哪里起 */}
          <View style={styles.section}>
            <FieldLabel label="从哪里起" note="TA 只知道到这里为止的事" />
            <Tap
              onPress={() => {
                Keyboard.dismiss();
                setShowWhen(true);
              }}
              scale={0.985}
              testID="rp-when"
              accessibilityLabel={`从哪里起：${whenTitle}，${whenSub}。点了可以改`}
              style={[styles.when, { backgroundColor: p.surface, borderColor: p.outline }]}
            >
              <View style={styles.whenText}>
                <Text style={[styles.whenTitle, { color: p.text }]} numberOfLines={1} testID="rp-when-title">
                  {whenTitle}
                </Text>
                <Text style={[styles.whenSub, { color: p.muted }]} numberOfLines={1}>
                  {whenSub}
                </Text>
              </View>
              <Icon name="chevronRight" size={18} color={p.faint} />
            </Tap>
          </View>

          {/* 玩法 */}
          <View style={styles.section} onLayout={(e) => (sectionY.current.mode = e.nativeEvent.layout.y)}>
            <FieldLabel label="玩法" note={mode === 'chat' ? '你一句、TA 一句' : '写一段书里没写的戏，约 3000 字'} />
            <Segmented
              testID="rp-mode"
              value={mode}
              onChange={(m) => {
                animateLayout();
                setMode(m);
              }}
              options={[
                { value: 'chat', label: '对话' },
                { value: 'story', label: '番外' },
              ]}
            />
            {mode === 'chat' ? (
              <>
                <View style={styles.subLabel}>
                  <Text style={[styles.subLabelText, { color: p.muted }]}>情境</Text>
                  <Text style={[styles.subLabelNote, { color: p.faint }]}>可不填</Text>
                </View>
                <Field
                  value={scene}
                  onChangeText={setScene}
                  multiline
                  minLines={2}
                  placeholder="不填就是眼下：两个人私下碰面的时候"
                  maxLength={2000}
                  onFocus={() => reveal('mode')}
                  testID="rp-scene"
                />
              </>
            ) : (
              <>
                <View style={styles.subLabel}>
                  <Text style={[styles.subLabelText, { color: p.muted }]}>由头</Text>
                  <View style={styles.flex} />
                  {!ideasRun && <TextAction label={ideas.length > 0 ? '换几个' : '帮我想几个'} icon="sparkle" tone="accent" onPress={() => void askIdeas()} testID="rp-ideas" style={styles.ideasAction} />}
                </View>
                <Field
                  value={premise}
                  onChangeText={setPremise}
                  multiline
                  minLines={3}
                  placeholder="什么时候、在哪、怎么起的头。比如：雨夜，她来还伞。"
                  maxLength={2000}
                  onFocus={() => reveal('mode')}
                  testID="rp-premise"
                />
                {ideasLine && ideasRun && (
                  <View style={styles.ideasLive}>
                    <LiveCard text={ideasLine.text} detail={ideasLine.detail} startedAt={ideasRun.startedAt} testID="rp-ideas-live" />
                    <TextAction label="不想了" onPress={stopIdeas} testID="rp-ideas-stop" style={styles.ideasStop} />
                  </View>
                )}
                {!!ideasError && !ideasRun && <Notice tone="error" title={ideasError} onDismiss={() => setIdeasError(null)} style={styles.ideasNotice} />}
                {ideas.length > 0 && !ideasRun && (
                  <View style={styles.ideas} testID="rp-ideas-list">
                    <Text style={[styles.note, styles.ideasLead, { color: p.muted }]}>点一个填进上面，还能接着改：</Text>
                    {ideas.map((idea, i) => {
                      const on = premise.trim() === idea.trim();
                      return (
                        <Tap
                          key={`${i}-${idea}`}
                          onPress={() => setPremise(idea)}
                          scale={0.985}
                          testID={`rp-idea-${i}`}
                          accessibilityLabel={`由头：${idea}`}
                          accessibilityState={{ selected: on }}
                          style={[styles.idea, { backgroundColor: on ? p.surfaceRaised : p.surface, borderColor: on ? p.accent : p.outline }]}
                        >
                          <Text style={[styles.ideaText, { color: p.text }]}>{idea}</Text>
                        </Tap>
                      );
                    })}
                  </View>
                )}
              </>
            )}
          </View>

          {/* 文笔 */}
          <View style={styles.section}>
            <FieldLabel label="文笔" />
            <QualityPicker value={quality} onChange={changeQuality} />
          </View>
        </ScrollView>

        <View style={[styles.footer, { backgroundColor: p.bg, borderTopColor: p.hair, paddingBottom: keyboardUp ? space.sm : insets.bottom }]}>
          {!!hint && (
            <Text style={[styles.footerHint, { color: blocker ? p.warn : p.muted }]} testID="rp-start-hint">
              {hint}
            </Text>
          )}
          <Button label="开始" onPress={start} disabled={!!blocker} testID="rp-start" />
        </View>
      </KeyboardAvoidingView>

      {showWhen && (
        <View style={StyleSheet.absoluteFill}>
          <TimePointScreen
            chapters={chapters}
            now={nowPos}
            furthest={furthest}
            selected={when}
            target={targetName}
            points={points}
            onPick={(choice) => void pickWhen(choice)}
            onBack={() => setShowWhen(false)}
          />
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  flex: { flex: 1 },
  loading: { paddingHorizontal: GUTTER, paddingTop: space.xxl },
  content: { paddingHorizontal: GUTTER, paddingTop: space.md, paddingBottom: space.xxl },
  section: { marginTop: 28 },
  below: { marginTop: space.md },
  stacked: { marginTop: space.sm },
  note: { ...type.caption, lineHeight: 17, marginTop: space.sm },

  when: { flexDirection: 'row', alignItems: 'center', gap: space.md, borderRadius: radius.md, borderWidth: 1, paddingHorizontal: 14, paddingVertical: 10, minHeight: 56 },
  whenText: { flex: 1, minWidth: 0 },
  whenTitle: { ...type.callout, fontWeight: '500' },
  whenSub: { ...type.caption, marginTop: 2 },

  tidyRow: { flexDirection: 'row', alignItems: 'center', gap: space.sm, marginTop: 2 },
  tidyAction: { paddingRight: 0 },
  tidyCaption: { ...type.caption, flexShrink: 1 },
  undoAction: { paddingRight: 0 },
  tidyNotice: { marginTop: space.xs },

  subLabel: { flexDirection: 'row', alignItems: 'center', gap: space.sm, minHeight: 44, marginTop: space.xs },
  subLabelText: { fontSize: 13, lineHeight: 18, fontWeight: '600' },
  subLabelNote: { ...type.caption },
  ideasAction: { alignSelf: 'center', paddingRight: 0 },

  ideasLive: { marginTop: space.md },
  ideasStop: { alignSelf: 'flex-end', paddingRight: 0 },
  ideasNotice: { marginTop: space.md },
  ideas: { marginTop: space.xs, gap: space.sm },
  ideasLead: { marginBottom: 2 },
  idea: { borderRadius: radius.md, borderWidth: 1, paddingHorizontal: 14, paddingVertical: 12, minHeight: 44, justifyContent: 'center' },
  ideaText: { ...type.callout, lineHeight: 21 },

  footer: { paddingHorizontal: GUTTER, paddingTop: space.md, borderTopWidth: StyleSheet.hairlineWidth },
  footerHint: { ...type.caption, lineHeight: 17, marginBottom: 10, textAlign: 'center' },
});
