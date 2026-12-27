/**
 * 入戏 · 对话页的正文区：消息流 + 底部输入栏。
 *
 * 对方的回应不装气泡，通栏排成阅读正文（字体字号行距跟阅读设置走），引号里的话换成
 * 阅读页「对话着色」的那个颜色；读者的话是右对齐的浅色气泡，括号里的动作淡一档。
 *
 * 滚动：普通（不倒置）的滚动列表，新的字都长在下面，所以读者往上翻的时候眼前的内容
 * 一个像素都不动；只有他本来就贴着底，才跟着新出的字往下走。
 */
import { memo, useMemo, useRef, useState } from 'react';
import { KeyboardAvoidingView, Platform, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';

import type { ControllerState } from '../../lib/roleplay/controller';
import type { RoleplayTurn } from '../../lib/roleplay/types';
import type { ReaderStyles } from '../../lib/settings/styles';
import { splitDialogue } from '../../lib/typeset/dialogue';
import { dialogueColor } from '../../lib/typeset/palette';
import { Icon } from '../../writer/icons';
import { WritingTail } from '../../writer/story/parts';
import { HIT, insets, radius, space, type } from '../../writer/theme';
import { Button, Notice, PulseDot, Tap, usePalette } from '../../writer/ui';
import { Avatar } from '../CodexAvatar';
import { LiveCard, QuietNote, TextAction } from './parts';
import type { SessionActions } from './sessionActions';
import { STAY_HINT, stageLine } from './stageText';
import { useKeyboardUp } from './useKeyboardUp';
import { useStickToBottom } from './useStickToBottom';

/** 进来先排最近这么多条；更早的点「看更早的」再加。 */
const WINDOW_TURNS = 60;
const EARLIER_STEP = 40;
/** 两个全角空格：段首缩进两字，和阅读页一样。 */
const INDENT = '　　';
/** 输入栏里的提示要一行放得下（完整的那句在空档的引导里）。 */
export const COMPOSER_PLACEHOLDER = '说句话，（括号里）写动作';
export const CHAT_GUIDE = '直接写是你说的话，（括号里）是你做的事。';

interface ChatViewProps {
  state: ControllerState;
  actions: SessionActions;
  rs: ReaderStyles;
  /** 这一轮是什么时候开始写的（显示用时）。 */
  startedAt: number;
  onOpenSettings: () => void;
}

export function ChatView({ state, actions, rs, startedAt, onOpenSettings }: ChatViewProps) {
  const p = usePalette();
  const keyboardUp = useKeyboardUp();
  const { session, busy, stage, waitingWhole, notice } = state;
  const turns = session.turns;
  const [input, setInput] = useState('');
  const [extra, setExtra] = useState(0);
  const stick = useStickToBottom();

  const from = Math.max(0, turns.length - WINDOW_TURNS - extra);
  const shown = useMemo(() => turns.slice(from), [turns, from]);
  const last = turns[turns.length - 1];
  const spoken = useMemo(() => dialogueColor(rs.theme), [rs.theme]);

  const canSend = !busy && input.trim().length > 0;
  const submit = () => {
    if (!canSend) return;
    if (actions.send(input)) {
      setInput('');
      stick.jumpToEnd();
    }
  };
  const act = (fn: () => boolean) => {
    if (fn()) stick.jumpToEnd();
  };

  const line = stageLine({ stage, kind: 'chat', target: session.target, waitingWhole });
  const liveEmpty = busy && last?.role === 'assistant' && last.status === 'streaming' && !last.text;

  return (
    <KeyboardAvoidingView style={styles.flex} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      <ScrollView
        ref={stick.ref}
        style={styles.flex}
        contentContainerStyle={[styles.content, { paddingHorizontal: rs.content.paddingHorizontal }]}
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="interactive"
        showsVerticalScrollIndicator={false}
        onScroll={stick.onScroll}
        scrollEventThrottle={32}
        onContentSizeChange={stick.onContentSizeChange}
        onLayout={stick.onLayout}
        testID="rp-chat-list"
      >
        {from > 0 && (
          <Tap
            onPress={() => {
              stick.keepPlace();
              setExtra((n) => n + EARLIER_STEP);
            }}
            style={styles.earlier}
            scale={1}
            testID="rp-chat-earlier"
          >
            <Text style={[styles.earlierText, { color: p.muted }]}>看更早的（还有 {from} 条）</Text>
          </Tap>
        )}

        {turns.length === 0 && !busy && (
          <View style={styles.empty} testID="rp-chat-empty">
            <Avatar name={session.target} theme={rs.theme} size={72} solid />
            <Text style={[styles.emptyName, { color: p.heading, fontFamily: rs.heading.fontFamily }]}>{session.target}</Text>
            {!!session.scene && (
              <Text style={[styles.emptyScene, { color: p.muted }]} numberOfLines={3}>
                {session.scene}
              </Text>
            )}
            <Text style={[styles.emptyGuide, { color: p.muted }]}>{CHAT_GUIDE}</Text>
            <Button label="让 TA 先开口" kind="secondary" size="md" onPress={() => act(() => actions.open())} style={styles.emptyOpen} testID="rp-chat-open" />
          </View>
        )}

        {shown.map((t, i) => (
          <TurnRow key={t.id} turn={t} first={i === 0} target={session.target} rs={rs} spoken={spoken} />
        ))}

        {/* 最后一轮下面：正在写的状态 / 没写成的原因 / 写成之后的小动作。都在内容下面，不挤上面的字 */}
        {last?.role === 'assistant' && (
          <View testID="rp-chat-tail">
            {busy && liveEmpty && stage?.kind === 'dossier' && (
              <LiveCard text={line.text} detail={line.detail} hint={STAY_HINT} startedAt={startedAt} style={styles.live} />
            )}
            {busy && liveEmpty && stage?.kind !== 'dossier' && (
              <View style={styles.thinking} testID="rp-live">
                <View style={styles.thinkingRow}>
                  <PulseDot color={p.accent} size={7} />
                  <Text style={[styles.thinkingText, { color: p.muted }]} testID="rp-live-text">
                    {line.text}
                  </Text>
                </View>
                {!!line.detail && <Text style={[styles.thinkingDetail, { color: p.muted }]}>{line.detail}</Text>}
              </View>
            )}
            {busy && !liveEmpty && last.status === 'streaming' && <WritingTail label="还在写…" />}

            {!busy && last.status === 'error' && (
              <View testID="rp-chat-error">
                <Notice tone="error" title={last.errorText ?? '这一轮没写成。'} style={styles.notice} />
                {last.needsSettings ? (
                  <TextAction label="去设置" tone="accent" onPress={onOpenSettings} testID="rp-open-settings" />
                ) : (
                  <AfterCut partial={!!last.text.trim()} actions={actions} act={act} />
                )}
              </View>
            )}
            {!busy && last.status === 'stopped' && (
              <View style={styles.stopped} testID="rp-chat-stopped">
                <Text style={[styles.stoppedText, { color: p.muted }]}>{last.text.trim() ? '停下了，上面是已经写出来的。' : '这一轮停下了，还没写出东西。'}</Text>
                <AfterCut partial={!!last.text.trim()} actions={actions} act={act} />
              </View>
            )}
            {!busy && last.status === 'done' && (
              <View>
                {last.cutOff && <Text style={[styles.cutOff, { color: p.warn }]}>写到了长度上限，这一条可能没说完。</Text>}
                <TextAction label="换一个写法" icon="refresh" onPress={() => act(() => actions.regenerate())} testID="rp-regenerate" />
              </View>
            )}
          </View>
        )}

        {/* 只剩读者那句话、后面没有回应（上次还没出字就停了 / 退出了）：补写这一轮，不再追加一句 */}
        {last?.role === 'user' && !busy && (
          <View style={styles.stopped} testID="rp-chat-orphan">
            <Text style={[styles.stoppedText, { color: p.muted }]}>上次中断了，这一句还没等到回应。</Text>
            <TextAction label="让 TA 回这一句" icon="refresh" tone="accent" onPress={() => act(() => actions.retry())} testID="rp-retry" />
          </View>
        )}

        {/* 「换一个写法」没换成：原来那一版放回去了，说一声为什么 */}
        {!!notice && !busy && <QuietNote text={notice} onDismiss={() => actions.dismissNotice()} testID="rp-notice" />}
      </ScrollView>

      <View style={[styles.composerArea, { borderTopColor: p.hair, backgroundColor: p.bg }]}>
        <View style={[styles.composer, { paddingBottom: keyboardUp ? space.sm : insets.bottom - 6 }]}>
          <TextInput
            testID="rp-chat-input"
            style={[styles.input, { color: p.text, backgroundColor: p.field, borderColor: p.outline }]}
            placeholder={COMPOSER_PLACEHOLDER}
            placeholderTextColor={p.faint}
            selectionColor={p.accent}
            value={input}
            onChangeText={setInput}
            multiline
            // 起始一行高，内容多了再长（上限见 styles.input.maxHeight）
            numberOfLines={1}
            submitBehavior="submit"
            returnKeyType="send"
            onSubmitEditing={submit}
            maxLength={2000}
          />
          {busy ? (
            <Tap
              testID="rp-stop"
              accessibilityLabel="停止"
              onPress={() => actions.stop()}
              hitSlop={4}
              scale={0.92}
              style={[styles.send, { backgroundColor: p.surfaceRaised, borderColor: p.outline, borderWidth: 1 }]}
            >
              <View style={[styles.stopSquare, { backgroundColor: p.text }]} />
            </Tap>
          ) : (
            <Tap
              testID="rp-send"
              accessibilityLabel="发送"
              onPress={submit}
              disabled={!canSend}
              hitSlop={4}
              scale={0.92}
              style={[styles.send, { backgroundColor: canSend ? p.accent : p.surfaceRaised }]}
            >
              <Icon name="send" size={20} color={canSend ? p.onAccent : p.faint} strokeWidth={2.2} />
            </Tap>
          )}
        </View>
      </View>
    </KeyboardAvoidingView>
  );
}

// ── 一条消息 ───────────────────────────────────────────────────────────────

/** 读者那句话里，括号括起来的是动作。 */
const ACTION_RE = /（[^（）]*）|\([^()]*\)/g;

export function splitActions(text: string): { text: string; action: boolean }[] {
  const out: { text: string; action: boolean }[] = [];
  let last = 0;
  for (const m of text.matchAll(ACTION_RE)) {
    const at = m.index ?? 0;
    if (at > last) out.push({ text: text.slice(last, at), action: false });
    out.push({ text: m[0], action: true });
    last = at + m[0].length;
  }
  if (last < text.length) out.push({ text: text.slice(last), action: false });
  return out;
}

/** 对方的一条回应 → 一段一段。模型偶尔带的 Markdown 星号去掉。 */
export function replyParagraphs(text: string): string[] {
  return text
    .replace(/\*+/g, '')
    .split(/\n+/)
    .map((s) => s.replace(/^[\s　]+/, '').trimEnd())
    .filter(Boolean);
}

interface TurnRowProps {
  turn: RoleplayTurn;
  first: boolean;
  target: string;
  rs: ReaderStyles;
  spoken: string;
}

const TurnRow = memo(function TurnRow({ turn, first, target, rs, spoken }: TurnRowProps) {
  const p = usePalette();
  if (turn.role === 'user') {
    if (turn.kind === 'open') {
      return (
        <Text style={[styles.openNote, { color: p.faint }, !first && styles.gap]} testID={`rp-turn-${turn.id}`}>
          你请{target}先开口
        </Text>
      );
    }
    return (
      <View style={[styles.userRow, !first && styles.gap]} testID={`rp-turn-${turn.id}`}>
        <View style={[styles.bubble, { backgroundColor: p.accentSoft }]}>
          <Text selectable style={[styles.bubbleText, { color: p.heading }]}>
            {splitActions(turn.text).map((s, i) =>
              s.action ? (
                <Text key={i} style={{ color: p.muted }}>
                  {s.text}
                </Text>
              ) : (
                s.text
              ),
            )}
          </Text>
        </View>
      </View>
    );
  }
  const paras = replyParagraphs(turn.text);
  if (paras.length === 0) return null;
  return (
    <View testID={`rp-turn-${turn.id}`}>
      {paras.map((para, i) => (
        <Text key={i} selectable style={rs.paragraph}>
          {INDENT}
          {splitDialogue(para).map((s, j) =>
            s.dialogue ? (
              <Text key={j} style={{ color: spoken }}>
                {s.text}
              </Text>
            ) : (
              s.text
            ),
          )}
        </Text>
      ))}
    </View>
  );
});

/**
 * 这一轮断了 / 停了之后能做的：已经有字 →「接着写」（从断开处往下，字不丢）+「重写」（从头来）；
 * 还没字 →「再试一次」。
 */
function AfterCut({ partial, actions, act }: { partial: boolean; actions: SessionActions; act: (fn: () => boolean) => void }) {
  if (!partial) return <TextAction label="再试一次" icon="refresh" tone="accent" onPress={() => act(() => actions.retry())} testID="rp-retry" />;
  return (
    <View style={styles.cutRow}>
      <TextAction label="接着写" icon="pen" tone="accent" onPress={() => act(() => actions.resume())} testID="rp-resume" />
      <TextAction label="重写" icon="refresh" onPress={() => act(() => actions.retry())} testID="rp-retry" />
    </View>
  );
}

const styles = StyleSheet.create({
  cutRow: { flexDirection: 'row', alignItems: 'center', gap: space.lg },
  flex: { flex: 1 },
  content: { paddingTop: space.lg, paddingBottom: space.lg, flexGrow: 1 },

  earlier: { alignItems: 'center', justifyContent: 'center', minHeight: HIT, marginBottom: space.sm },
  earlierText: { fontSize: 13 },

  empty: { flex: 1, alignItems: 'center', justifyContent: 'center', paddingHorizontal: space.md, paddingBottom: 48 },
  emptyName: { ...type.display, marginTop: space.lg },
  emptyScene: { ...type.footnote, lineHeight: 19, textAlign: 'center', marginTop: space.sm },
  emptyGuide: { ...type.callout, lineHeight: 21, textAlign: 'center', marginTop: space.md },
  emptyOpen: { marginTop: space.xxl, minWidth: 168 },

  gap: { marginTop: space.lg },
  userRow: { alignItems: 'flex-end', marginBottom: space.lg },
  bubble: { maxWidth: '86%', borderRadius: 18, borderBottomRightRadius: 6, paddingHorizontal: 14, paddingVertical: 9 },
  bubbleText: { fontSize: 16, lineHeight: 24 },
  openNote: { ...type.caption, textAlign: 'center', marginBottom: space.lg },

  live: { marginTop: space.xs },
  thinking: { minHeight: 32, justifyContent: 'center' },
  thinkingRow: { flexDirection: 'row', alignItems: 'center', gap: 9, paddingLeft: 2 },
  thinkingText: { fontSize: 13.5, lineHeight: 19 },
  thinkingDetail: { ...type.caption, lineHeight: 17, marginTop: 4, paddingLeft: 18 },
  notice: { marginTop: space.xs },
  stopped: { marginTop: 2 },
  stoppedText: { ...type.footnote },
  cutOff: { ...type.caption, lineHeight: 17 },

  composerArea: { borderTopWidth: StyleSheet.hairlineWidth },
  composer: { flexDirection: 'row', alignItems: 'flex-end', gap: 10, paddingHorizontal: space.lg, paddingTop: 10 },
  input: {
    flex: 1,
    minHeight: HIT,
    maxHeight: 132,
    borderRadius: radius.xl,
    borderWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 16,
    paddingTop: 11,
    paddingBottom: 11,
    fontSize: 16,
    lineHeight: 22,
  },
  // 和单行输入框等高，按钮与输入框底边对齐
  send: { width: HIT, height: HIT, borderRadius: HIT / 2, alignItems: 'center', justifyContent: 'center' },
  stopSquare: { width: 13, height: 13, borderRadius: 3 },
});
