/**
 * 故事页的零件：正文块、「你选了」那一行、进度轨、行动卡、各状态的收尾面板。
 * 颜色来自阅读主题推出的配色（PaletteContext），字体字号来自读者的排版设置。
 */

import { memo, useEffect, useRef, useState } from 'react';
import { Animated, Easing, LayoutAnimation, Platform, StyleSheet, Text, UIManager, View } from 'react-native';

import type { ReaderStyles } from '../../lib/settings/styles';
import { formatCharCount, formatElapsed } from '../../lib/writer/format';
import { chapterContent, countChars, parseBlocks, type Block, type InlineSpan } from '../../lib/writer/markdown';
import { SCENE_TYPE_LABELS, applyOptionEdit, continuityFromToggle, editTextFromOption, isSceneType, type ChapterIntent } from '../../lib/writer/options';
import { STAGES, stageIndex, type Banner, type Draft, type Link, type StageId } from '../../lib/writer/story';
import type { ActionOption, ActionPreset, AwaitingApproval, Chapter, SceneContinuity, SceneType } from '../../lib/writer/types';
import { Icon } from '../icons';
import { HIT, radius, sceneDotColor, space, type } from '../theme';
import { Button, Chip, Field, NATIVE_DRIVER, Notice, PulseDot, Sheet, Skeleton, Tap, ToggleRow, usePalette, useTicker } from '../ui';

if (Platform.OS === 'android' && UIManager.setLayoutAnimationEnabledExperimental) {
  UIManager.setLayoutAnimationEnabledExperimental(true);
}

/** 展开 / 收起时让布局变化有个过渡。 */
export function animateLayout(): void {
  if (Platform.OS === 'web') return;
  LayoutAnimation.configureNext({
    duration: 240,
    update: { type: LayoutAnimation.Types.easeInEaseOut },
    create: { type: LayoutAnimation.Types.easeInEaseOut, property: LayoutAnimation.Properties.opacity, duration: 200 },
    delete: { type: LayoutAnimation.Types.easeInEaseOut, property: LayoutAnimation.Properties.opacity, duration: 120 },
  });
}

const HAS_CJK = /[\u3400-\u9fff]/;

/** 起点式的首行缩进：两个全角空格。 */
const INDENT = '　　';

// ── 列表项 ─────────────────────────────────────────────────────────────────

export type StoryItem =
  | { key: string; kind: 'head'; number?: number; eyebrow: string; lines: string[]; chars: number; first: boolean; afterIntent?: boolean; live?: boolean }
  | { key: string; kind: 'para'; spans: InlineSpan[] }
  | { key: string; kind: 'rule' }
  | { key: string; kind: 'intent'; intent: ChapterIntent }
  | { key: string; kind: 'tracker' };

const ORDINAL_RE = /^(第\s*[0-9零一二三四五六七八九十百千两]{1,7}\s*[章回节卷幕])\s*[·•・\-—–:：、 ]*\s*(.*)$/;

/** 把章名拆成「第几回」小字 + 回目正文；对仗的回目按逗号断成两行。 */
export function splitHeading(heading: string, number?: number): { eyebrow: string; lines: string[] } {
  const h = heading.trim();
  const m = ORDINAL_RE.exec(h);
  const eyebrow = m ? m[1].replace(/\s+/g, '') : typeof number === 'number' && number > 0 ? `第 ${number} 章` : '';
  const rest = (m ? m[2] : h).trim();
  if (!rest) return { eyebrow: '', lines: [m ? m[1] : h || (number ? `第 ${number} 章` : '')] };
  const parts = rest.split(/[，,]/).map((s) => s.trim()).filter(Boolean);
  if (parts.length === 2 && parts.every((s) => s.length >= 4 && s.length <= 14)) return { eyebrow, lines: parts };
  return { eyebrow, lines: [rest] };
}

function blockItems(prefix: string, blocks: Block[]): StoryItem[] {
  const out: StoryItem[] = [];
  blocks.forEach((b, i) => {
    if (b.type === 'paragraph') out.push({ key: `${prefix}-${i}`, kind: 'para', spans: b.spans });
    else if (b.type === 'rule') out.push({ key: `${prefix}-${i}`, kind: 'rule' });
    else out.push({ key: `${prefix}-${i}`, kind: 'para', spans: [{ text: b.text, bold: true }] });
  });
  return out;
}

export function chapterItems(chapter: Chapter, first: boolean): StoryItem[] {
  const c = chapterContent(chapter.body, chapter.title);
  const { eyebrow, lines } = splitHeading(c.heading, chapter.number);
  return [
    { key: `c${chapter.number}-head`, kind: 'head', number: chapter.number, eyebrow, lines, chars: countChars(chapter.body), first },
    ...blockItems(`c${chapter.number}`, c.blocks),
  ];
}

/** 正在写 / 待点头的那一章。还没写出章名时先不显示章名。 */
export function draftItems(draft: Draft, first: boolean, afterIntent = false): StoryItem[] {
  const blocks = parseBlocks(draft.text);
  if (blocks.length === 0) return [];
  const hasHeading = blocks[0].type === 'heading';
  const heading = hasHeading && blocks[0].type === 'heading' ? blocks[0].text : draft.title ?? '';
  const body = hasHeading ? blocks.slice(1) : blocks;
  const { eyebrow, lines } = splitHeading(heading, draft.number);
  // 知道章号之后，key 就和它进了章节列表之后的一样：点头、存好的那一刻不会整章重新挂载。
  // 字数也照存好之后的算，章名下那行小字从一开始就占着位置（live），存好时版面一个像素都不动。
  const prefix = typeof draft.number === 'number' ? `c${draft.number}` : 'draft';
  const items: StoryItem[] = [];
  if (lines[0]) items.push({ key: `${prefix}-head`, kind: 'head', number: draft.number, eyebrow, lines, chars: countChars(draft.text), first, afterIntent, live: true });
  items.push(...blockItems(prefix, body));
  return items;
}

// ── 正文块 ─────────────────────────────────────────────────────────────────

interface BlockProps {
  item: StoryItem;
  rs: ReaderStyles;
}

/** 两个列表项画出来是不是一样的。正文边写边刷新时，每次都会重新生成一批内容相同的新对象。 */
function sameItem(a: StoryItem, b: StoryItem): boolean {
  if (a === b) return true;
  if (a.kind !== b.kind || a.key !== b.key) return false;
  if (a.kind === 'para' && b.kind === 'para') {
    if (a.spans.length !== b.spans.length) return false;
    return a.spans.every((s, i) => s.text === b.spans[i].text && s.bold === b.spans[i].bold && s.italic === b.spans[i].italic);
  }
  if (a.kind === 'head' && b.kind === 'head') {
    return a.eyebrow === b.eyebrow && a.chars === b.chars && a.first === b.first && a.afterIntent === b.afterIntent && a.live === b.live && a.lines.join('\n') === b.lines.join('\n');
  }
  return a.kind === 'rule';
}

export const StoryBlock = memo(function StoryBlock({ item, rs }: BlockProps) {
  const p = usePalette();
  if (item.kind === 'para') {
    return (
      <Text style={rs.paragraph}>
        {INDENT}
        {item.spans.map((s, i) =>
          s.bold || s.italic ? (
            <Text key={i} style={[s.bold && styles.bold, s.italic && (HAS_CJK.test(s.text) ? styles.aside : styles.italic)]}>
              {s.text}
            </Text>
          ) : (
            s.text
          ),
        )}
      </Text>
    );
  }
  if (item.kind === 'head') {
    return (
      <View style={[styles.head, item.first && styles.headFirst, item.afterIntent && styles.headAfterIntent]}>
        {!item.first && !item.afterIntent && <View style={[styles.headRule, { backgroundColor: p.hair }]} />}
        {!!item.eyebrow && <Text style={[styles.headEyebrow, { color: p.accent, fontFamily: rs.heading.fontFamily }]}>{item.eyebrow}</Text>}
        {item.lines.map((line, i) => (
          <Text key={i} style={[rs.heading, styles.headLine]}>
            {line}
          </Text>
        ))}
        {(item.chars > 0 || item.live) && <Text style={[styles.headMeta, { color: p.faint }]}>{item.chars > 0 ? formatCharCount(item.chars) : ' '}</Text>}
      </View>
    );
  }
  if (item.kind === 'rule') {
    return (
      <View style={styles.ruleWrap}>
        <View style={[styles.ruleDot, { backgroundColor: p.faint }]} />
        <View style={[styles.ruleDot, { backgroundColor: p.faint }]} />
        <View style={[styles.ruleDot, { backgroundColor: p.faint }]} />
      </View>
    );
  }
  return null;
}, (prev, next) => prev.rs === next.rs && sameItem(prev.item, next.item));

/** 「你选了」：这一章是照着什么写的。 */
export function IntentLine({ intent, divider }: { intent: ChapterIntent; divider: boolean }) {
  const p = usePalette();
  const [open, setOpen] = useState(false);
  const long = intent.detail.length > 46;
  return (
    <View style={styles.intentWrap}>
      {divider && <View style={[styles.headRule, { backgroundColor: p.hair }]} />}
      <Tap
        onPress={
          long
            ? () => {
                animateLayout();
                setOpen((o) => !o);
              }
            : undefined
        }
        disabled={!long}
        scale={1}
        style={[styles.intent, { borderLeftColor: p.accent }]}
        accessibilityLabel={`这一章的走向：${intent.label}。${intent.detail}`}
      >
        <Text style={[styles.intentEyebrow, { color: p.accent }]}>这一章的走向</Text>
        <Text style={[styles.intentTitle, { color: p.heading }]}>{intent.label}</Text>
        {!!intent.detail && intent.detail !== intent.label && (
          <Text style={[styles.intentDetail, { color: p.muted }]} numberOfLines={open ? undefined : 2}>
            {intent.detail}
          </Text>
        )}
      </Tap>
    </View>
  );
}

// ── 进度轨 ─────────────────────────────────────────────────────────────────

interface TrackerProps {
  /** 这一段要走的几个阶段。 */
  stages: StageId[];
  current: StageId;
  link: Link;
  startedAt: number | null;
  /** 正文已经写了多少字、想了多少字。 */
  draft?: Draft | null;
  revising?: boolean;
  /** 现在问不到电脑（连着几次轮询都失败）。 */
  offline?: boolean;
  /** 问不到的原因，一句话（「手机没连上网」「电脑没回应」）。 */
  offlineReason?: string;
  /** 电脑端能不能在流断了之后接着给正在写的正文（StoryState.liveTextSupported）。 */
  liveText?: boolean | null;
  testID?: string;
}

export function Tracker({ stages, current, link, startedAt, draft, revising, offline, offlineReason, liveText = null, testID }: TrackerProps) {
  const p = usePalette();
  useTicker(true);
  const curIdx = stageIndex(current);
  const info = STAGES.find((s) => s.id === current);
  const written = draft ? countChars(draft.text) : 0;
  let doing = info?.doing ?? '';
  if (current === 'write') {
    if (written > 0) doing = `${revising ? '正在重写' : '正在写正文'} · ${formatCharCount(written)}`;
    else if ((draft?.thinkingChars ?? 0) > 0) doing = `正在构思这一章 · 已经想了 ${draft!.thinkingChars.toLocaleString('en-US')} 字`;
    else doing = revising ? '正在按你的意思重写' : '正要落笔';
  }
  if (link === 'connecting') doing = '正在把请求送到电脑上';
  return (
    <View style={[styles.tracker, { backgroundColor: p.surface, borderColor: p.hair }]} accessibilityRole="progressbar" accessibilityLabel={doing} testID={testID}>
      <View style={styles.trackRow}>
        {stages.map((id, i) => {
          const idx = stageIndex(id);
          const done = idx < curIdx;
          const active = idx === curIdx;
          const label = STAGES[idx].label;
          return (
            <View key={id} style={styles.trackCell}>
              <View style={styles.trackNodeRow}>
                <View style={[styles.trackLine, { backgroundColor: i === 0 ? 'transparent' : done || active ? p.accent : p.outline }]} />
                <View style={styles.trackNode}>
                  {active ? (
                    <PulseDot color={p.accent} size={9} />
                  ) : done ? (
                    <View style={[styles.trackDone, { backgroundColor: p.accent }]}>
                      <Icon name="check" size={9} color={p.onAccent} strokeWidth={2.6} />
                    </View>
                  ) : (
                    <View style={[styles.trackTodo, { borderColor: p.outline }]} />
                  )}
                </View>
                <View style={[styles.trackLine, { backgroundColor: i === stages.length - 1 ? 'transparent' : done ? p.accent : p.outline }]} />
              </View>
              <Text style={[styles.trackLabel, { color: active ? p.heading : done ? p.muted : p.faint }, active && styles.trackLabelActive]}>{label}</Text>
            </View>
          );
        })}
      </View>
      <View style={styles.trackStatus}>
        <Text style={[styles.trackDoing, { color: p.text }]} numberOfLines={1}>
          {doing}
        </Text>
        {startedAt !== null && <Text style={[styles.trackTime, { color: p.muted }]}>{formatElapsed(Date.now() - startedAt)}</Text>}
      </View>
      <Text style={[styles.trackHint, { color: offline ? p.warn : p.muted }]}>
        {trackerHint(link, !!offline, offlineReason, current === 'write', liveText)}
      </Text>
    </View>
  );
}

/**
 * 进度卡底下那句话。
 * 切去别的 App 再回来，实时流多半已经被系统掐了，之后改成隔几秒问一次进度——这是正常情况，
 * 不是出错，不用警示色、不说「断了」。新版电脑端会在问进度时顺带给已经写出来的正文（liveText），
 * 正文接着往下长；旧版不给，只能等整章写完。只有连着几次都问不到电脑才用警示色，并说清楚是
 * 手机没网还是电脑没回应。
 */
export function trackerHint(link: Link, offline: boolean, offlineReason: string | undefined, writing: boolean, liveText: boolean | null = null): string {
  if (offline) {
    return `${offlineReason ? `${offlineReason.replace(/[。.]$/, '')}。` : '现在连不上电脑。'}电脑那边多半还在写，连上之后会自动接着显示；也可以在右上角「更多」里放弃这次生成。`;
  }
  if (link === 'polling') {
    if (!writing) return '电脑那边照常在做，好了会自动显示。';
    return liveText ? '电脑那边照常在写，写出来的会隔几秒补上来。' : '电脑那边照常在写。这一章写完会整章显示出来，可以先去做别的。';
  }
  return '可以锁屏或者切去别处，写完会自动存好，回来就能看到。';
}

/** 正文末尾的「还在写」标记。 */
export function WritingTail({ label }: { label: string }) {
  const p = usePalette();
  return (
    <View style={styles.tail}>
      <PulseDot color={p.accent} size={7} />
      <Text style={[styles.tailText, { color: p.muted }]}>{label}</Text>
    </View>
  );
}

// ── 行动卡 ─────────────────────────────────────────────────────────────────

function continuityLabel(sc: SceneContinuity | undefined): string {
  if (sc === 'complete') return '收场';
  if (sc === 'transition') return '换场';
  if (sc === 'continue') return '继续';
  return '';
}

interface ActionCardsProps {
  options: ActionOption[];
  disabled?: boolean;
  onStart: (option: ActionOption, continuity: SceneContinuity | undefined, edited?: boolean) => void;
  fontFamily?: string;
}

export function ActionCards({ options, disabled, onStart, fontFamily }: ActionCardsProps) {
  const p = usePalette();
  const [selected, setSelected] = useState<number | null>(null);
  const [allowEnd, setAllowEnd] = useState<Record<number, boolean>>({});
  // 改到一半还没提交的草稿：按卡片 id 存，收起不丢，同一批卡里下次打开还在
  const [drafts, setDrafts] = useState<Record<number, string>>({});
  const [editing, setEditing] = useState<number | null>(null);
  // 换了一批：选中状态和开关都清掉（每批的 id 都是 1..6）
  useEffect(() => {
    setSelected(null);
    setAllowEnd({});
  }, [options]);
  // 对账刷新会把同一批卡重新取回来（新数组、内容一样）：这一批的草稿得留着；真换了一批才清掉
  const batchKey = options.map((o) => `${o.id}\u0001${o.title}\u0001${o.description}`).join('\u0002');
  const batch = useRef(batchKey);
  useEffect(() => {
    if (batch.current === batchKey) return;
    batch.current = batchKey;
    setEditing(null);
    setDrafts({});
  }, [batchKey]);

  const editingOption = editing === null ? null : options[editing] ?? null;
  const editText = editingOption ? drafts[editingOption.id] ?? editTextFromOption(editingOption) : '';
  const openEdit = (i: number) => {
    const opt = options[i];
    if (!opt) return;
    setEditing(i);
    setDrafts((prev) => (prev[opt.id] === undefined ? { ...prev, [opt.id]: editTextFromOption(opt) } : prev));
  };
  const changeEdit = (text: string) => {
    if (!editingOption) return;
    setDrafts((prev) => ({ ...prev, [editingOption.id]: text }));
  };
  const closeEdit = () => setEditing(null);
  const submitEdit = () => {
    if (!editingOption || editing === null) return;
    const edited = applyOptionEdit(editingOption, drafts[editingOption.id] ?? editTextFromOption(editingOption));
    if (!edited) return;
    // 和在卡上点「写这一章」一样：读者在卡上拨过的「可以收尾」优先于卡片的默认走向
    const allowed = allowEnd[editing] ?? editingOption.scene_continuity === 'complete';
    const sc = allowEnd[editing] === undefined ? editingOption.scene_continuity : continuityFromToggle(allowed, editingOption.scene_continuity);
    setEditing(null);
    onStart(edited, sc, true);
  };

  return (
    <View style={styles.cards}>
      {options.map((opt, i) => {
        const isSel = selected === i;
        const allowed = allowEnd[i] ?? opt.scene_continuity === 'complete';
        const sc = allowEnd[i] === undefined ? opt.scene_continuity : continuityFromToggle(allowed, opt.scene_continuity);
        const typeLabel = isSceneType(opt.type) ? SCENE_TYPE_LABELS[opt.type] : '';
        const meta = [typeLabel, continuityLabel(sc), opt.pov_character && opt.type === 'perspective_switch' ? `${opt.pov_character}视角` : '']
          .filter(Boolean)
          .join(' · ');
        return (
          <Tap
            key={`${opt.id}-${opt.title}`}
            testID={`card-${i}`}
            scale={isSel ? 1 : 0.985}
            disabled={disabled}
            onPress={() => {
              animateLayout();
              setSelected(isSel ? null : i);
            }}
            accessibilityState={{ selected: isSel }}
            accessibilityLabel={`${opt.title}。${opt.description}`}
            style={[
              styles.card,
              { backgroundColor: isSel ? p.surfaceRaised : p.surface, borderColor: isSel ? p.accent : p.outline },
            ]}
            disabledOpacity={0.5}
          >
            <View style={styles.cardMetaRow}>
              <View style={[styles.cardDot, { backgroundColor: sceneDotColor(opt.type, p) }]} />
              <Text style={[styles.cardMeta, { color: p.muted }]} numberOfLines={1}>
                {meta || '走向'}
              </Text>
              <Text style={[styles.cardIndex, { color: p.faint }]}>{String(i + 1).padStart(2, '0')}</Text>
              <Tap
                testID={`card-edit-${i}`}
                onPress={() => openEdit(i)}
                disabled={disabled}
                disabledOpacity={0.4}
                scale={0.94}
                hitSlop={8}
                accessibilityLabel={`修改选项：${opt.title}`}
                style={[styles.cardEdit, { borderColor: p.outline }]}
              >
                <Icon name="pen" size={12} color={p.muted} strokeWidth={1.8} />
                <Text style={[styles.cardEditText, { color: p.muted }]}>修改</Text>
              </Tap>
            </View>
            <Text style={[styles.cardTitle, { color: p.heading, fontFamily }]}>{opt.title}</Text>
            {!!opt.description && (
              <Text style={[styles.cardDesc, { color: p.text, fontFamily }]} numberOfLines={isSel ? undefined : 3}>
                {opt.description}
              </Text>
            )}
            {isSel && (
              <View style={[styles.cardConfirm, { borderTopColor: p.hair }]}>
                <ToggleRow
                  label="这一章可以把这场戏收尾"
                  hint="不开的话只往前推进，不写到事后"
                  value={allowed}
                  onChange={(v) => setAllowEnd((m) => ({ ...m, [i]: v }))}
                  testID={`card-${i}-end`}
                />
                <Button label="写这一章" icon="pen" onPress={() => onStart(opt, sc)} style={styles.cardGo} testID={`card-${i}-go`} />
              </View>
            )}
          </Tap>
        );
      })}
      <CardEditSheet
        visible={editingOption !== null}
        text={editText}
        disabled={disabled}
        onChangeText={changeEdit}
        onSubmit={submitEdit}
        onClose={closeEdit}
      />
    </View>
  );
}

interface CardEditSheetProps {
  visible: boolean;
  /** 要编辑的文字：标题 + 空行 + 描述。 */
  text: string;
  /** 正在和电脑核对（卡片还不能用来开写）：提交先按住。 */
  disabled?: boolean;
  onChangeText: (text: string) => void;
  onSubmit: () => void;
  onClose: () => void;
}

/**
 * 卡片上「修改」弹出来的编辑框：第一行当标题，空一行写描述，改好直接用它写下一章
 * （和网页端的「编辑此选项」一样）。取消 / 点遮罩 / 下拉只是收起，草稿留着。
 */
function CardEditSheet({ visible, text, disabled, onChangeText, onSubmit, onClose }: CardEditSheetProps) {
  const p = usePalette();
  // 收起动画期间还要显示内容：记住关掉前最后看到的文字
  const last = useRef(text);
  if (visible) last.current = text;
  const value = visible ? text : last.current;
  const canSubmit = !disabled && value.trim().length > 0;
  return (
    <Sheet visible={visible} onClose={onClose} title="修改这个选项" testID="card-edit-sheet">
      <Text style={[styles.editLead, { color: p.muted }]}>第一行是标题，空一行，下面写这一章会发生什么。改好就用它写下一章。</Text>
      <Field
        value={value}
        onChangeText={onChangeText}
        multiline
        minLines={5}
        autoFocus
        placeholder={'第一行写标题\n空一行再写发生了什么'}
        onKeyPress={(e) => {
          // 外接键盘按 Esc 取消（和网页端一样）
          if (e.nativeEvent.key === 'Escape') onClose();
        }}
        style={styles.editField}
        testID="card-edit-input"
      />
      <Button label="用修改后的写下一章" icon="pen" onPress={onSubmit} disabled={!canSubmit} style={styles.editSubmit} testID="card-edit-submit" />
      <Button label="取消" kind="quiet" size="md" onPress={onClose} testID="card-edit-cancel" />
    </Sheet>
  );
}

export function CardsSkeleton() {
  const p = usePalette();
  return (
    <View style={styles.cards}>
      {[0, 1, 2].map((i) => (
        <View key={i} style={[styles.card, { backgroundColor: p.surface, borderColor: p.outline }]}>
          <Skeleton width={72} height={10} />
          <Skeleton width={`${40 + i * 14}%`} height={17} style={{ marginTop: 12 }} />
          <Skeleton width="100%" height={12} style={{ marginTop: 12 }} />
          <Skeleton width="72%" height={12} style={{ marginTop: 8 }} />
        </View>
      ))}
    </View>
  );
}

// ── 各状态的收尾面板 ───────────────────────────────────────────────────────

/** 面板顶上的小装饰线：一章结束、接下来是选择。 */
export function EndMark() {
  const p = usePalette();
  return (
    <View style={styles.endMark}>
      <View style={[styles.endLine, { backgroundColor: p.hair }]} />
      <View style={[styles.endDiamond, { borderColor: p.faint }]} />
      <View style={[styles.endLine, { backgroundColor: p.hair }]} />
    </View>
  );
}

export function PanelTitle({ title, hint, right }: { title: string; hint?: string; right?: React.ReactNode }) {
  const p = usePalette();
  return (
    <View style={styles.panelHead}>
      <View style={styles.panelHeadText}>
        <Text style={[styles.panelTitle, { color: p.heading }]}>{title}</Text>
        {!!hint && <Text style={[styles.panelHint, { color: p.muted }]}>{hint}</Text>}
      </View>
      {right}
    </View>
  );
}

interface ReviewPanelProps {
  approval: AwaitingApproval;
  stale: boolean;
  chars: number;
  busy: boolean;
  onApprove: () => void;
  onRevise: () => void;
  onDiscard: () => void;
}

export function ReviewPanel({ approval, stale, chars, busy, onApprove, onRevise, onDiscard }: ReviewPanelProps) {
  const p = usePalette();
  const [showIssues, setShowIssues] = useState(false);
  if (stale) {
    return (
      <View>
        <PanelTitle title="有一条过期的待确认记录" hint="它对应的正文已经不在了（章节顺序在电脑上调整过）。清掉它，就能接着往下写。" />
        <Button label="清掉这条记录" onPress={onDiscard} loading={busy} testID="review-discard-stale" />
      </View>
    );
  }
  if (approval.phase2Applied) {
    return (
      <View>
        <PanelTitle title="这一章已经存好，只差行动卡" hint="人物和记忆都记下了。接着出卡不会重复记一遍。" />
        <Button label="接着出行动卡" icon="sparkle" onPress={onApprove} disabled={busy} testID="review-approve" />
      </View>
    );
  }
  const issues = approval.critic_result?.issues ?? [];
  const passed = approval.critic_result?.passed !== false;
  return (
    <View>
      <PanelTitle
        title="这一章写完了"
        hint={[formatCharCount(chars), passed && issues.length === 0 ? '审读没挑出毛病' : `审读提了 ${issues.length || 1} 点意见`].join(' · ')}
      />
      {approval.chapter_truncated && (
        <Notice tone="warn" title="这一章可能没写完" hint="写到了模型的长度上限。可以照常继续，下一章会接着写。" style={styles.panelNotice} />
      )}
      {issues.length > 0 && (
        <Tap
          scale={1}
          onPress={() => {
            animateLayout();
            setShowIssues((s) => !s);
          }}
          style={[styles.issues, { backgroundColor: p.surface, borderColor: p.hair }]}
          accessibilityLabel={`审读意见 ${issues.length} 条，点开查看`}
        >
          <View style={styles.issuesHead}>
            <Text style={[styles.issuesTitle, { color: p.text }]}>审读意见</Text>
            <View style={{ transform: [{ rotate: showIssues ? '180deg' : '0deg' }] }}>
              <Icon name="chevronDown" size={16} color={p.muted} />
            </View>
          </View>
          {showIssues &&
            issues.map((it, i) => (
              <View key={i} style={[styles.issue, { borderTopColor: p.hair }]}>
                <Text style={[styles.issueText, { color: p.text }]}>{it.description}</Text>
                {!!it.suggestion && <Text style={[styles.issueSuggest, { color: p.muted }]}>{it.suggestion}</Text>}
              </View>
            ))}
        </Tap>
      )}
      <Button label="满意，看接下来的走向" icon="sparkle" onPress={onApprove} disabled={busy} testID="review-approve" />
      <View style={styles.reviewSecondary}>
        <Button label="重写这一章" kind="secondary" size="md" icon="undo" onPress={onRevise} disabled={busy} style={styles.flex} testID="review-revise" />
        <Button label="丢掉" kind="quiet" size="md" onPress={onDiscard} disabled={busy} testID="review-discard" />
      </View>
    </View>
  );
}

interface FailedPanelProps {
  reason: string;
  canRetry: boolean;
  busy: boolean;
  onRetry: () => void;
  onBack: () => void;
}

export function FailedPanel({ reason, canRetry, busy, onRetry, onBack }: FailedPanelProps) {
  return (
    <View>
      <Notice tone="error" title="这一章没写成" hint={reason} style={styles.panelNotice} />
      {canRetry && <Button label="照原样再写一次" icon="refresh" onPress={onRetry} disabled={busy} testID="failed-retry" />}
      <Button label="换个走向" kind={canRetry ? 'quiet' : 'primary'} size={canRetry ? 'md' : 'lg'} onPress={onBack} loading={busy} style={styles.failedBack} testID="failed-back" />
    </View>
  );
}

interface OpeningPanelProps {
  presets: ActionPreset[] | null;
  busy?: boolean;
  onStart: (text: string, sceneType: SceneType | undefined) => void;
}

const PRESET_PREVIEW = 4;

/** 名字一行放得下的正文长度：再长就不拿正文当名字（下面另外显示全文）。 */
const PRESET_NAME_MAX = 18;

/** 预设开头的名字：有标题用标题；没有标题、正文又短，就用正文；都不行为空（只显示「已选」）。 */
export function presetName(preset: ActionPreset): string {
  const label = (preset.label ?? '').trim();
  if (label) return label;
  const body = (preset.content ?? '').trim();
  return body.length <= PRESET_NAME_MAX ? body : '';
}

/**
 * 开篇面板。这本书存着开篇预设时，预设排在最前（新开一档最常见的就是挑一个现成的开头）。
 *
 * 一套交互（和用户 12-25 的要求合在一起）：点一个预设 → 整个预设区收起成一行「已选：<名字>」+ 全文，
 * 「用这个开头写第一章」紧跟在下面，不用滑；想换就点「已选」那一行，重新展开挑。没选的时候，
 * 标题右边的「收起 / 展开」也能一键折叠。写一章要花一两分钟和钱，所以选中不直接开写，多点一下按钮。
 * 下面是自己写一句的输入框和它自己的开写按钮。
 */
export function OpeningPanel({ presets, busy, onStart }: OpeningPanelProps) {
  const p = usePalette();
  const [text, setText] = useState('');
  const [sceneType, setSceneType] = useState<SceneType | undefined>(undefined);
  const [showAll, setShowAll] = useState(false);
  const [picked, setPicked] = useState<string | null>(null);
  const [open, setOpen] = useState(true);
  const list = presets ?? [];
  const pickedPreset = list.find((x) => x.id === picked) ?? null;
  const pickedIndex = pickedPreset ? list.indexOf(pickedPreset) : -1;
  // 只多一两条时不折叠（「还有 1 个」不如直接露出来）；选中的那条在折叠区里也要露出来
  const limit = list.length <= PRESET_PREVIEW + 2 ? list.length : PRESET_PREVIEW;
  const shown = showAll ? list : list.slice(0, Math.max(limit, pickedIndex + 1));
  const hasPresets = list.length > 0;
  const setOpenAnimated = (v: boolean) => {
    animateLayout();
    setOpen(v);
  };
  const metaOf = (preset: ActionPreset) =>
    [preset.group, preset.sceneType && isSceneType(preset.sceneType) ? SCENE_TYPE_LABELS[preset.sceneType] : ''].filter(Boolean).join(' · ');
  // 「已选」那一行：有名字写名字；没名字（长正文、没标题）写分组和类型，全文在下面
  const pickedTitle = pickedPreset ? (presetName(pickedPreset) ? `已选：${presetName(pickedPreset)}` : ['已选', metaOf(pickedPreset)].filter(Boolean).join(' · ')) : '';
  const pickedBody = pickedPreset && (pickedPreset.content || pickedPreset.label).trim() !== presetName(pickedPreset) ? pickedPreset.content || pickedPreset.label : '';
  const pickedMeta = pickedPreset && presetName(pickedPreset) ? metaOf(pickedPreset) : '';

  return (
    <View>
      {hasPresets && (
        <View testID="opening-presets">
          {!open && pickedPreset ? (
            // 收起、已选：一行说清选了哪个（带全文，方便核对），开写按钮就在下面
            <>
              <Tap
                onPress={() => setOpenAnimated(true)}
                scale={0.985}
                style={[styles.presetCard, { backgroundColor: p.surfaceRaised, borderColor: p.accent }]}
                accessibilityLabel={`已选开头：${pickedPreset.content || pickedPreset.label}。点一下重新展开，换一个`}
                accessibilityState={{ expanded: false }}
                testID="preset-picked"
              >
                <View style={styles.cardMetaRow}>
                  <View style={[styles.presetCheck, { backgroundColor: p.accent }]}>
                    <Icon name="check" size={10} color={p.onAccent} strokeWidth={2.6} />
                  </View>
                  <Text style={[styles.pickedName, { color: p.heading }]} numberOfLines={1}>
                    {pickedTitle}
                  </Text>
                  <Text style={[styles.pickedChange, { color: p.accent }]}>换一个</Text>
                  <Icon name="chevronDown" size={14} color={p.accent} strokeWidth={2.2} />
                </View>
                {!!pickedBody && <Text style={[styles.presetText, { color: p.text }]}>{pickedBody}</Text>}
                {!!pickedMeta && <Text style={[styles.pickedMeta, { color: p.muted }]}>{pickedMeta}</Text>}
              </Tap>
              <Button
                label="用这个开头写第一章"
                icon="pen"
                onPress={() => onStart(pickedPreset.content || pickedPreset.label, pickedPreset.sceneType)}
                disabled={busy}
                style={styles.presetGo}
                testID="preset-go"
              />
            </>
          ) : (
            <>
              <PanelTitle
                title="挑一个开头"
                hint={open ? '点一个就选它；选好后这里会收起来，开写按钮就在下面。' : `一共 ${list.length} 个，点「展开」挑一个。`}
                right={
                  <Tap
                    onPress={() => setOpenAnimated(!open)}
                    style={[styles.presetToggle, { borderColor: p.outline }]}
                    scale={0.97}
                    hitSlop={6}
                    accessibilityLabel={open ? '收起预设开头' : '展开预设开头'}
                    accessibilityState={{ expanded: open }}
                    testID="presets-toggle"
                  >
                    <Text style={[styles.presetToggleText, { color: p.muted }]}>{open ? '收起' : '展开'}</Text>
                    <Icon name={open ? 'chevronUp' : 'chevronDown'} size={13} color={p.muted} strokeWidth={2.2} />
                  </Tap>
                }
              />
              {open && (
                <View style={styles.cards}>
                  {shown.map((preset, i) => {
                    const sel = preset.id === picked;
                    const body = preset.content || preset.label;
                    return (
                      <Tap
                        key={preset.id}
                        testID={`preset-${i}`}
                        scale={0.985}
                        onPress={() => {
                          // 选中就收起：读者马上看到「已选：…」和开写按钮，不用来回翻
                          animateLayout();
                          setPicked(preset.id);
                          setOpen(false);
                        }}
                        accessibilityState={{ selected: sel }}
                        accessibilityLabel={`开篇：${body}`}
                        style={[styles.presetCard, { backgroundColor: sel ? p.surfaceRaised : p.surface, borderColor: sel ? p.accent : p.outline }]}
                      >
                        <View style={styles.cardMetaRow}>
                          <Text style={[styles.cardMeta, { color: sel ? p.accent : p.muted }]} numberOfLines={1}>
                            {metaOf(preset) || '开篇'}
                          </Text>
                          {sel ? (
                            <View style={[styles.presetCheck, { backgroundColor: p.accent }]}>
                              <Icon name="check" size={10} color={p.onAccent} strokeWidth={2.6} />
                            </View>
                          ) : (
                            <Text style={[styles.cardIndex, { color: p.faint }]}>{String(i + 1).padStart(2, '0')}</Text>
                          )}
                        </View>
                        <Text style={[styles.presetText, { color: p.text }]} numberOfLines={3}>
                          {body}
                        </Text>
                      </Tap>
                    );
                  })}
                </View>
              )}
              {open && list.length > shown.length && (
                <Tap
                  onPress={() => {
                    animateLayout();
                    setShowAll(true);
                  }}
                  style={styles.presetMore}
                  scale={1}
                  testID="preset-more"
                >
                  <Text style={[styles.presetMoreText, { color: p.accent }]}>还有 {list.length - shown.length} 个开头</Text>
                </Tap>
              )}
            </>
          )}
        </View>
      )}
      <View style={hasPresets ? (open ? styles.ownWrap : styles.ownWrapTight) : undefined}>
        <PanelTitle
          title={hasPresets ? '或者自己写一句' : '从哪里开始'}
          hint="写一句开篇的场面：谁、在哪、正要发生什么。不写也行，让它自己起头。"
        />
        <Field value={text} onChangeText={setText} multiline minLines={3} placeholder="比如：雨夜，她敲开了他的门。" maxLength={2000} testID="opening-input" />
        <View style={styles.chipRow}>
          {(Object.keys(SCENE_TYPE_LABELS) as SceneType[]).map((t) => (
            <Chip key={t} label={SCENE_TYPE_LABELS[t]} selected={sceneType === t} onPress={() => setSceneType(sceneType === t ? undefined : t)} />
          ))}
        </View>
        <Button
          label={text.trim() ? '按这句写第一章' : '让它自己起头'}
          icon="pen"
          kind={hasPresets ? 'secondary' : 'primary'}
          onPress={() => onStart(text, sceneType)}
          disabled={busy}
          style={styles.openingGo}
          testID="opening-go"
        />
      </View>
    </View>
  );
}

/** 状态变化时淡入一下，避免面板硬切。 */
export function FadeIn({ children, id }: { children: React.ReactNode; id: string }) {
  const v = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    v.setValue(0);
    Animated.timing(v, { toValue: 1, duration: 280, easing: Easing.out(Easing.cubic), useNativeDriver: NATIVE_DRIVER }).start();
  }, [id, v]);
  return (
    <Animated.View style={{ opacity: v, transform: [{ translateY: v.interpolate({ inputRange: [0, 1], outputRange: [8, 0] }) }] }}>{children}</Animated.View>
  );
}

export function BannerView({ banner, onDismiss }: { banner: Banner; onDismiss: () => void }) {
  return <Notice tone={banner.tone === 'error' ? 'error' : 'info'} title={banner.title} hint={banner.hint} onDismiss={onDismiss} style={styles.panelNotice} />;
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  bold: { fontWeight: '700' },
  italic: { fontStyle: 'italic' },
  // 中文没有斜体的传统（机器倾斜的汉字很难看）：模型用 *…* 标的内心话改成略淡一档
  aside: { opacity: 0.72 },

  head: { marginTop: 44, marginBottom: 22 },
  headFirst: { marginTop: 8 },
  headAfterIntent: { marginTop: 30 },
  headRule: { height: StyleSheet.hairlineWidth, marginBottom: 40 },
  headEyebrow: { fontSize: 13, lineHeight: 18, fontWeight: '600', letterSpacing: 3, marginBottom: 8 },
  headLine: { fontWeight: '600' },
  headMeta: { ...type.caption, marginTop: 10, letterSpacing: 0.4 },

  ruleWrap: { flexDirection: 'row', justifyContent: 'center', gap: 10, marginVertical: 18 },
  ruleDot: { width: 3, height: 3, borderRadius: 1.5 },

  intentWrap: { marginTop: 44 },
  intent: { borderLeftWidth: 2, paddingLeft: 14, paddingVertical: 2, marginBottom: 4 },
  intentEyebrow: { ...type.eyebrow },
  intentTitle: { fontSize: 16, lineHeight: 23, fontWeight: '600', marginTop: 6 },
  intentDetail: { ...type.callout, lineHeight: 21, marginTop: 4 },

  tracker: { borderRadius: radius.lg, borderWidth: StyleSheet.hairlineWidth, paddingTop: 18, paddingBottom: 14, paddingHorizontal: space.lg, marginTop: 20, marginBottom: 8 },
  trackRow: { flexDirection: 'row' },
  trackCell: { flex: 1, alignItems: 'center' },
  trackNodeRow: { flexDirection: 'row', alignItems: 'center', alignSelf: 'stretch', height: 18 },
  trackLine: { flex: 1, height: 1.5, borderRadius: 1 },
  trackNode: { width: 22, height: 18, alignItems: 'center', justifyContent: 'center' },
  trackDone: { width: 15, height: 15, borderRadius: 7.5, alignItems: 'center', justifyContent: 'center' },
  trackTodo: { width: 9, height: 9, borderRadius: 4.5, borderWidth: 1.5 },
  trackLabel: { fontSize: 12, lineHeight: 16, marginTop: 7 },
  trackLabelActive: { fontWeight: '700' },
  trackStatus: { flexDirection: 'row', alignItems: 'baseline', justifyContent: 'space-between', gap: space.md, marginTop: 18 },
  trackDoing: { ...type.callout, fontWeight: '600', flex: 1 },
  trackTime: { fontSize: 12.5, fontVariant: ['tabular-nums'] },
  trackHint: { ...type.caption, lineHeight: 17, marginTop: 6 },

  tail: { flexDirection: 'row', alignItems: 'center', gap: 9, marginTop: 4, marginBottom: 8, paddingLeft: 2 },
  tailText: { fontSize: 13 },

  cards: { gap: 12 },
  card: { borderRadius: radius.lg, borderWidth: 1, paddingHorizontal: 16, paddingTop: 14, paddingBottom: 16 },
  cardMetaRow: { flexDirection: 'row', alignItems: 'center', gap: 7 },
  cardDot: { width: 6, height: 6, borderRadius: 3 },
  cardMeta: { fontSize: 12, lineHeight: 16, fontWeight: '600', letterSpacing: 0.6, flex: 1 },
  cardIndex: { fontSize: 12, fontVariant: ['tabular-nums'], letterSpacing: 1 },
  cardEdit: { flexDirection: 'row', alignItems: 'center', gap: 4, height: 30, paddingHorizontal: 10, borderRadius: radius.pill, borderWidth: 1 },
  cardEditText: { fontSize: 12.5, lineHeight: 16, fontWeight: '600' },
  cardTitle: { fontSize: 18, lineHeight: 26, fontWeight: '600', marginTop: 8 },
  cardDesc: { fontSize: 15, lineHeight: 25, marginTop: 6, opacity: 0.86 },
  cardConfirm: { marginTop: 14, paddingTop: 10, borderTopWidth: StyleSheet.hairlineWidth },
  cardGo: { marginTop: 10 },

  endMark: { flexDirection: 'row', alignItems: 'center', gap: 12, marginTop: 36, marginBottom: 28 },
  endLine: { flex: 1, height: StyleSheet.hairlineWidth },
  endDiamond: { width: 7, height: 7, borderWidth: 1, transform: [{ rotate: '45deg' }] },

  panelHead: { flexDirection: 'row', alignItems: 'flex-start', gap: space.md, marginBottom: 16 },
  panelHeadText: { flex: 1, minWidth: 0 },
  panelTitle: { fontSize: 20, lineHeight: 28, fontWeight: '600' },
  panelHint: { ...type.callout, lineHeight: 21, marginTop: 4 },
  panelNotice: { marginBottom: 14 },
  editLead: { ...type.callout, lineHeight: 21, marginBottom: space.lg },
  // 描述很长时在框里自己滚，浮层不被键盘顶出屏幕
  editField: { maxHeight: 220 },
  editSubmit: { marginTop: space.lg, marginBottom: space.sm },

  issues: { borderRadius: radius.md, borderWidth: StyleSheet.hairlineWidth, paddingHorizontal: 14, marginBottom: 14 },
  issuesHead: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', minHeight: HIT },
  issuesTitle: { ...type.callout, fontWeight: '600' },
  issue: { borderTopWidth: StyleSheet.hairlineWidth, paddingVertical: 11 },
  issueText: { ...type.callout, lineHeight: 21 },
  issueSuggest: { ...type.footnote, lineHeight: 19, marginTop: 4 },

  reviewSecondary: { flexDirection: 'row', alignItems: 'center', gap: space.sm, marginTop: 10 },
  failedBack: { marginTop: 6 },

  chipRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 12 },
  presetCard: { borderRadius: radius.lg, borderWidth: 1, paddingHorizontal: 16, paddingTop: 12, paddingBottom: 14 },
  presetCheck: { width: 16, height: 16, borderRadius: 8, alignItems: 'center', justifyContent: 'center' },
  presetText: { ...type.callout, lineHeight: 22, marginTop: 6 },
  presetGo: { marginTop: 12 },
  pickedName: { ...type.callout, fontWeight: '700', flex: 1 },
  pickedChange: { ...type.footnote, fontWeight: '600' },
  pickedMeta: { fontSize: 12, lineHeight: 16, marginTop: 6 },
  presetToggle: { flexDirection: 'row', alignItems: 'center', gap: 4, height: 32, paddingHorizontal: 11, borderRadius: radius.pill, borderWidth: 1, marginTop: 2 },
  presetToggleText: { fontSize: 12.5, fontWeight: '600' },
  presetMore: { minHeight: HIT, justifyContent: 'center', alignItems: 'center' },
  ownWrap: { marginTop: 36 },
  ownWrapTight: { marginTop: 22 },
  presetMoreText: { ...type.footnote, fontWeight: '700' },
  openingGo: { marginTop: 22 },
});
