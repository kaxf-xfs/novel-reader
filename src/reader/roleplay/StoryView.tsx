/**
 * 入戏 · 番外页的正文区。版式照创作区的「直写」页（src/writer/screens/DirectPlayScreen.tsx）：
 * 每一段前面是读者的由头 / 选的下一步，然后是正文，段末一行小字；最后一段下面是行动卡。
 *
 * 滚动：正文长，读者从段首读起，字在下面长，所以不跟着往下滚；只有读者刚发出一段时
 * 滚到底一次（结果就在那）。生成中的状态卡放在正文下面，不挤正在读的字。
 */
import { memo, useMemo, useState } from 'react';
import { ScrollView, StyleSheet, Text, View } from 'react-native';

import type { ControllerState } from '../../lib/roleplay/controller';
import type { ActionCard, RoleplayTurn } from '../../lib/roleplay/types';
import type { ReaderStyles } from '../../lib/settings/styles';
import { formatCharCount } from '../../lib/writer/format';
import { countChars, parseBlocks } from '../../lib/writer/markdown';
import { Icon } from '../../writer/icons';
import { splitDialogue } from '../../lib/typeset/dialogue';
import { dialogueColor } from '../../lib/typeset/palette';
import { CardsSkeleton, EndMark, FadeIn, PanelTitle, StoryBlock, animateLayout, type StoryItem } from '../../writer/story/parts';
import { HIT, insets, radius, space, type } from '../../writer/theme';
import { Button, Notice, Tap, usePalette } from '../../writer/ui';
import { LiveCard, QuietNote, TextAction } from './parts';
import type { SessionActions } from './sessionActions';
import { STAY_HINT, stageLine } from './stageText';
import { useBackLayer } from './layers';
import { StepSheet, StoryCards, type StepDraft } from './StoryCards';
import { useStickToBottom } from './useStickToBottom';

interface StoryViewProps {
  state: ControllerState;
  actions: SessionActions;
  rs: ReaderStyles;
  /** 排版里的「对话着色」开没开（番外的正文跟着它）。 */
  colorDialogue: boolean;
  startedAt: number;
  onOpenSettings: () => void;
}

/** 一段：读者给的一步 + 照它写出来的正文（还没写出来时为 null）。 */
interface Segment {
  user: RoleplayTurn;
  prose: RoleplayTurn | null;
}

type Item =
  | StoryItem
  | { key: string; kind: 'user'; label: string; text: string; first: boolean }
  | { key: string; kind: 'meta'; text: string; warn?: string }
  | { key: string; kind: 'fold'; cards: ActionCard[] };

function userLabel(kind: RoleplayTurn['kind']): string {
  return kind === 'premise' ? '由头' : kind === 'card' ? '你选了' : '你写了';
}

export function toSegments(turns: RoleplayTurn[]): Segment[] {
  const out: Segment[] = [];
  for (const t of turns) {
    if (t.role === 'user') out.push({ user: t, prose: null });
    else if (out.length > 0 && !out[out.length - 1].prose) out[out.length - 1].prose = t;
  }
  return out;
}

function proseItems(t: RoleplayTurn): Item[] {
  const items: Item[] = [];
  parseBlocks(t.text).forEach((b, i) => {
    if (b.type === 'paragraph') items.push({ key: `${t.id}-${i}`, kind: 'para', spans: b.spans });
    else if (b.type === 'rule') items.push({ key: `${t.id}-${i}`, kind: 'rule' });
    else items.push({ key: `${t.id}-${i}`, kind: 'para', spans: [{ text: b.text, bold: true }] });
  });
  return items;
}

function segmentItems(s: Segment, isLast: boolean, first: boolean): Item[] {
  const out: Item[] = [{ key: `${s.user.id}-user`, kind: 'user', label: userLabel(s.user.kind), text: s.user.text, first }];
  const t = s.prose;
  if (!t) return out;
  out.push(...proseItems(t));
  if (t.status !== 'streaming' && t.text) {
    const chars = formatCharCount(countChars(t.text));
    out.push({
      key: `${t.id}-meta`,
      kind: 'meta',
      text: t.status === 'done' ? chars : `${chars}（没写完）`,
      warn: t.cutOff ? '写到了长度上限，这一段可能没写完' : undefined,
    });
  }
  if (!isLast && t.cards && t.cards.length > 0) out.push({ key: `${t.id}-fold`, kind: 'fold', cards: t.cards });
  return out;
}

export function StoryView({ state, actions, rs, colorDialogue, startedAt, onOpenSettings }: StoryViewProps) {
  const p = usePalette();
  const spoken = useMemo(() => (colorDialogue ? dialogueColor(rs.theme) : null), [colorDialogue, rs.theme]);
  const { session, busy, stage, cardsBusy, waitingWhole, notice } = state;
  const stick = useStickToBottom(false);
  const [draft, setDraft] = useState<StepDraft | null>(null);
  // 写一句的浮层开着时，左边缘右滑先收起它
  useBackLayer(draft !== null, () => setDraft(null));

  const segments = useMemo(() => toSegments(session.turns), [session.turns]);
  const lastSeg = segments[segments.length - 1];
  const last = lastSeg?.prose ?? null;

  // 默认只排最后一段，往前看再一段一段加
  const [anchor, setAnchor] = useState<number | null>(null);
  const startIndex = Math.max(0, Math.min(anchor ?? segments.length - 1, segments.length - 1));
  // 发出新的一段之前把「从哪一段排起」钉住：写完之后上面那一段还在原处
  const go = (fn: () => boolean) => {
    setAnchor(startIndex);
    if (fn()) stick.jumpToEnd();
  };

  const items = useMemo(
    () => segments.slice(startIndex).flatMap((s, i) => segmentItems(s, startIndex + i === segments.length - 1, i === 0)),
    [segments, startIndex],
  );

  const written = last ? countChars(last.text) : 0;
  const line = stageLine({ stage, kind: 'story', target: session.target, chars: written, waitingWhole });
  const stayHint = session.quality === 'fine' ? `这一段一般要等一两分钟。${STAY_HINT}` : STAY_HINT;
  const idle = !busy && !cardsBusy;

  return (
    <View style={styles.flex}>
      <ScrollView
        ref={stick.ref}
        style={styles.flex}
        contentContainerStyle={[styles.content, { paddingHorizontal: rs.content.paddingHorizontal }]}
        showsVerticalScrollIndicator={false}
        onScroll={stick.onScroll}
        scrollEventThrottle={32}
        onContentSizeChange={stick.onContentSizeChange}
        testID="rp-story-list"
      >
        {startIndex > 0 && (
          <Tap
            onPress={() => {
              stick.keepPlace();
              setAnchor(startIndex - 1);
            }}
            style={styles.prev}
            scale={1}
            testID="rp-story-prev"
          >
            <Text style={[styles.prevText, { color: p.muted }]}>往前看：第 {startIndex} 段</Text>
          </Tap>
        )}

        {items.map((it) => (
          <StoryRow key={it.key} item={it} rs={rs} spoken={spoken} />
        ))}

        <View style={styles.footer} testID="rp-story-footer">
          {/* 备小传（重立 / 挪时间点）的进度由存档页顶上那条说，这里不重复；「停下」底下也留一个，拇指够得着 */}
          {busy && state.preparing && <TextAction label="停下" onPress={() => actions.stop()} testID="rp-stop" style={styles.stop} />}
          {busy && !state.preparing && (
            <>
              <LiveCard text={line.text} detail={line.detail} hint={stayHint} startedAt={startedAt} style={styles.live} />
              <TextAction label="停下" onPress={() => actions.stop()} testID="rp-stop" style={styles.stop} />
            </>
          )}

          {idle && segments.length === 0 && (
            <FadeIn id="rp-story-empty">
              <PanelTitle title="这一档还没开始" hint="写一句由头：什么时候、在哪、怎么起的头。" />
              <Button label="写由头" icon="pen" onPress={() => setDraft({ kind: 'premise' })} testID="rp-story-compose" />
            </FadeIn>
          )}

          {idle && lastSeg && !last && (
            <FadeIn id="rp-story-orphan">
              <Notice tone="warn" title="这一步上次没写出来" hint="还没出字就停下了，或者中途退出了。照原样再写一次就行。" style={styles.notice} />
              <Button label="再写一次" icon="refresh" onPress={() => go(() => actions.retry())} testID="rp-retry" />
            </FadeIn>
          )}

          {idle && last?.status === 'error' && (
            <FadeIn id="rp-story-error">
              <Notice tone="error" title={last.text.trim() ? '这一段没写完' : '这一段没写成'} hint={last.errorText} style={styles.notice} />
              {last.needsSettings ? (
                <Button label="去设置" onPress={onOpenSettings} testID="rp-open-settings" />
              ) : last.text.trim() ? (
                <ResumeButtons onResume={() => go(() => actions.resume())} onRewrite={() => go(() => actions.retry())} />
              ) : (
                <Button label="再试一次" icon="refresh" onPress={() => go(() => actions.retry())} testID="rp-retry" />
              )}
            </FadeIn>
          )}

          {idle && last?.status === 'stopped' && (
            <FadeIn id="rp-story-stopped">
              <PanelTitle title="这一段停下了" hint={last.text.trim() ? '上面是已经写出来的。可以从断开的地方接着写，也可以从头重写这一段。' : '还没写出东西。'} />
              {last.text.trim() ? (
                <ResumeButtons onResume={() => go(() => actions.resume())} onRewrite={() => go(() => actions.retry())} />
              ) : (
                <Button label="再写一次" icon="refresh" onPress={() => go(() => actions.retry())} testID="rp-retry" />
              )}
            </FadeIn>
          )}

          {!busy && last?.status === 'done' && (
            <FadeIn id={`rp-next-${last.id}`}>
              <EndMark />
              {cardsBusy ? (
                <>
                  <PanelTitle title="接下来" hint={stageLine({ stage: { kind: 'cards' }, kind: 'story', target: session.target }).text} />
                  <View testID="rp-cards-loading">
                    <CardsSkeleton />
                  </View>
                </>
              ) : last.cards && last.cards.length > 0 ? (
                <>
                  <PanelTitle title="接下来" hint="点一张看看，定了再写。" />
                  <StoryCards
                    cards={last.cards}
                    onPick={(card) => go(() => actions.pickCard(card))}
                    onEdit={(card) => setDraft({ kind: 'edit', card })}
                    fontFamily={rs.paragraph.fontFamily}
                  />
                </>
              ) : (
                <>
                  <PanelTitle title="接下来" />
                  {last.cardsFailed ? (
                    <Notice tone="warn" title="接下来的几种走法没想出来" hint="可以重出一次，也可以自己写一句接着往下。" style={styles.cardsNotice} />
                  ) : (
                    // 出卡的时候离开了：这一段写成了，卡还没有
                    <Notice tone="info" title="这一段还没有行动卡" hint="可以让它想几种走法，也可以自己写一句接着往下。" style={styles.cardsNotice} />
                  )}
                </>
              )}
              {/* 出卡的时候也能直接自己写：逻辑层会把在途的出卡作废 */}
              <View style={styles.nextRow}>
                {!cardsBusy && !(last.cards && last.cards.length > 0) && (
                  <Button
                    label={last.cardsFailed ? '重出' : '想几种走法'}
                    kind="secondary"
                    size="md"
                    icon="refresh"
                    onPress={() => actions.remakeCards()}
                    style={styles.nextButton}
                    testID="rp-cards-remake"
                  />
                )}
                <Button label="自己写一句" kind="secondary" size="md" icon="pen" onPress={() => setDraft({ kind: 'own' })} style={styles.nextButton} testID="rp-story-compose" />
              </View>
            </FadeIn>
          )}

          {/* 「重写这一段」没成：原来那一段放回去了，说一声为什么 */}
          {!!notice && !busy && <QuietNote text={notice} onDismiss={() => actions.dismissNotice()} testID="rp-notice" style={styles.note} />}
        </View>
      </ScrollView>

      <StepSheet
        draft={draft}
        onClose={() => setDraft(null)}
        onSubmit={(d, text) => {
          setDraft(null);
          if (d.kind === 'edit') go(() => actions.pickCard(d.card, text));
          else go(() => actions.send(text));
        }}
      />
    </View>
  );
}

/** 写到一半断了：「接着写」为主（字不丢），「从头重写」次之（会再花一次钱）。 */
function ResumeButtons({ onResume, onRewrite }: { onResume: () => void; onRewrite: () => void }) {
  return (
    <View style={styles.nextRow}>
      <Button label="接着写" icon="pen" size="md" onPress={onResume} style={styles.nextButton} testID="rp-resume" />
      <Button label="从头重写" kind="secondary" size="md" icon="refresh" onPress={onRewrite} style={styles.nextButton} testID="rp-retry" />
    </View>
  );
}

/** 两个全角空格：段首缩进两字（和 StoryBlock、阅读页一样）。 */
const INDENT = '　　';

const StoryRow = memo(function StoryRow({ item, rs, spoken }: { item: Item; rs: ReaderStyles; spoken: string | null }) {
  const p = usePalette();
  const [open, setOpen] = useState(false);
  if (item.kind === 'user') {
    return (
      <View style={[styles.user, { borderLeftColor: p.accent }, !item.first && styles.userNext]}>
        <Text style={[styles.userLabel, { color: p.accent }]}>{item.label}</Text>
        <Text style={[styles.userText, { color: p.heading }]}>{item.text}</Text>
      </View>
    );
  }
  if (item.kind === 'meta') {
    return (
      <View style={styles.meta}>
        <Text style={[styles.metaText, { color: p.faint }]}>{item.text}</Text>
        {!!item.warn && <Text style={[styles.metaText, { color: p.warn }]}>{item.warn}</Text>}
      </View>
    );
  }
  if (item.kind === 'fold') {
    return (
      <Tap
        scale={1}
        onPress={() => {
          animateLayout();
          setOpen((o) => !o);
        }}
        style={[styles.fold, { backgroundColor: p.surface, borderColor: p.hair }]}
        accessibilityLabel="当时的选项，点开查看"
        accessibilityState={{ expanded: open }}
      >
        <View style={styles.foldHead}>
          <Text style={[styles.foldTitle, { color: p.muted }]}>当时的选项</Text>
          <View style={{ transform: [{ rotate: open ? '180deg' : '0deg' }] }}>
            <Icon name="chevronDown" size={15} color={p.faint} />
          </View>
        </View>
        {open &&
          item.cards.map((c, i) => (
            <Text key={i} style={[styles.foldBody, { color: p.text }]}>
              <Text style={styles.foldCardTitle}>{c.title}</Text>
              {c.desc ? `　${c.desc}` : ''}
            </Text>
          ))}
      </Tap>
    );
  }
  // 读者在排版里开着「对话着色」：番外的正文和看书时一样，引号里的话换色。
  // 带粗体 / 斜体的段落（很少见）交回 StoryBlock 画。
  if (spoken && item.kind === 'para' && item.spans.every((s) => !s.bold && !s.italic)) {
    const text = item.spans.map((s) => s.text).join('');
    return (
      <Text style={rs.paragraph}>
        {INDENT}
        {splitDialogue(text).map((s, i) =>
          s.dialogue ? (
            <Text key={i} style={{ color: spoken }}>
              {s.text}
            </Text>
          ) : (
            s.text
          ),
        )}
      </Text>
    );
  }
  return <StoryBlock item={item} rs={rs} />;
});

const styles = StyleSheet.create({
  flex: { flex: 1 },
  content: { paddingTop: 20, paddingBottom: insets.bottom + 56 },
  footer: { paddingBottom: 8 },

  prev: { alignItems: 'center', justifyContent: 'center', minHeight: HIT, marginBottom: 8 },
  prevText: { fontSize: 13 },

  user: { borderLeftWidth: 2, paddingLeft: 14, paddingVertical: 2, marginTop: 8, marginBottom: 22 },
  userNext: { marginTop: 44 },
  userLabel: { ...type.eyebrow },
  userText: { fontSize: 15, lineHeight: 23, fontWeight: '500', marginTop: 6 },

  meta: { marginTop: 4, marginBottom: 14, gap: 3 },
  metaText: { fontSize: 12, lineHeight: 17, letterSpacing: 0.3 },

  fold: { borderRadius: radius.md, borderWidth: StyleSheet.hairlineWidth, paddingHorizontal: 14, marginBottom: 8 },
  foldHead: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', minHeight: HIT },
  foldTitle: { fontSize: 13.5, fontWeight: '500' },
  foldBody: { fontSize: 13.5, lineHeight: 21, paddingBottom: 12 },
  foldCardTitle: { fontWeight: '600' },

  live: { marginTop: 14 },
  stop: { alignSelf: 'flex-end', paddingRight: 0, paddingLeft: space.md },
  notice: { marginTop: 14, marginBottom: 14 },
  cardsNotice: { marginTop: -4 },
  nextRow: { flexDirection: 'row', gap: space.md, marginTop: 14 },
  note: { marginTop: space.lg },
  nextButton: { flex: 1 },
});
