/**
 * 入戏 · 新开一档：和谁、我是谁、玩法、文笔，一屏定完，底部一个「开始」。
 *
 * 这一页只做选择，不发请求——唯一的例外是读者自己点的「帮我想几个」（番外的由头灵感）。
 * 「开始」之后才建存档；立传、写第一轮都在存档页里做，等待也在那里说清楚。
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { KeyboardAvoidingView, Platform, ScrollView, StyleSheet, Text, View } from 'react-native';

import { AiError } from '../../lib/ai/client';
import type { Codex } from '../../lib/ai/codex';
import type { BookRecord, ChapterRecord } from '../../lib/import/repository';
import { codexNameSet } from '../../lib/roleplay/codexNotes';
import { newSession, roleplayErrorText } from '../../lib/roleplay/controller';
import { pickDossier } from '../../lib/roleplay/dossier';
import type { ReadPos } from '../../lib/roleplay/position';
import { runPremiseIdeas, type RoleplayDeps } from '../../lib/roleplay/run';
import type { RoleplayStore } from '../../lib/roleplay/store';
import type { Persona, RoleplayMode, RoleplayPrefs, RoleplayQuality, RoleplaySession, RoleplayStage } from '../../lib/roleplay/types';
import { animateLayout } from '../../writer/story/parts';
import { GUTTER, insets, radius, space, type } from '../../writer/theme';
import { Button, Field, NavBar, Notice, Skeleton, Tap, usePalette } from '../../writer/ui';
import { PeoplePicker } from './PeoplePicker';
import { FieldLabel, LiveCard, QualityPicker, ScopeLine, Segmented, TextAction } from './parts';
import { bookPersona, orderedPeople, resolveTypedName, topPerson, type PersonOption } from './people';
import { firstTimeNotice, stageLine } from './stageText';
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
  scene?: string;
  premise?: string;
  ideas?: string[];
  ideasStage?: RoleplayStage;
}

export interface NewSessionProps {
  book: BookRecord;
  chapters: ChapterRecord[];
  /** 已按阅读进度过滤过的图鉴。 */
  codex: Codex;
  presentNames: string[];
  getPos: () => ReadPos;
  chapterLabel: string;
  store: RoleplayStore;
  getDeps: () => RoleplayDeps;
  codexNotesFor: (name: string) => string | undefined;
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
  const { book, chapters, codex, presentNames, getPos, chapterLabel, store, getDeps, codexNotesFor, initialTarget, onBack, onStart, preset, prefs } = props;
  const p = usePalette();
  const keyboardUp = useKeyboardUp();
  const people = useMemo(() => orderedPeople(codex, presentNames), [codex, presentNames]);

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
        pos: getPos(),
        target: codexNameSet(codex, targetName),
        persona: personaObj,
        codexNotesFor,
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

  // ── 第一次和这个人入戏要先立小传：提前说一声 ────────────────────────────
  const focusName = personaObj?.kind === 'book' ? personaObj.name : '';
  const [needsDossier, setNeedsDossier] = useState(false);
  useEffect(() => {
    if (!targetName) {
      setNeedsDossier(false);
      return;
    }
    let alive = true;
    void store.loadDossiers(book.id).then((list) => {
      if (alive) setNeedsDossier(!pickDossier(list, targetName, focusName, getPos()));
    });
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [store, book.id, targetName, focusName]);

  // ── 能不能开始；不能的话差什么 ──────────────────────────────────────────
  const blocker = ((): string | null => {
    if (!targetName) return targetMode === 'manual' ? '还差：写上对方的名字' : '还差：选一下和谁';
    if (!personaObj) {
      if (personaMode === 'custom') return '还差：给自己设的人物起个名字';
      return personaMode === 'manual' ? '还差：写上你代入的人的名字' : '还差：选一下你是谁';
    }
    if (personaObj.name === targetName) return '对方和你不能是同一个人';
    if (mode === 'story' && !premise.trim()) return '还差：写一句由头（想不出来就点「帮我想几个」）';
    return null;
  })();

  const start = () => {
    if (blocker || !personaObj) return;
    abortRef.current?.abort();
    const session = newSession({
      bookId: book.id,
      mode,
      target: codexNameSet(codex, targetName),
      persona: personaObj,
      scene: mode === 'chat' ? scene : undefined,
      quality,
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

  const summary = personaObj && targetName ? `你是${personaObj.name}，${mode === 'chat' ? `和${targetName}对话` : `写一段和${targetName}的番外`}` : '';
  const hint = blocker ?? (needsDossier ? firstTimeNotice(targetName) : summary);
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
              </View>
            )}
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
