/**
 * AI 伴读面板：和这本书的一条持续对话（问书 / 前情提要）。
 *
 * 面板只是视图——对话线、正在生成的回答都住在 useAiChat（由阅读页持有），
 * 所以关掉面板回答照常生成，再打开还在。
 *
 * 版式：近全屏的底部卡片（顶上露一截书页，点一下就回去读）；回答是阅读体正文而不是气泡，
 * 读者的问题才是气泡；输入栏贴底，键盘弹起时整张卡片跟着缩短（flex，而不是百分比高度）。
 *
 * 单手关：右手拇指够不着右上角「完成」，所以往下拖就能关（useSheetDrag）——
 * 顶部（把手 / 标题行）往下拖跟手关；对话滚到最早那条、或者还没开聊时，在列表里继续下拉也关；
 * 在底部输入栏往下划：键盘弹着先收键盘，键盘收着就关面板。输入框里起手的拖动不算（移光标、滚字）。
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Animated, Easing, FlatList, Keyboard, KeyboardAvoidingView, Modal, Platform, Pressable, ScrollView, StyleSheet,
  Text, TextInput, View,
} from 'react-native';
import Svg, { Path } from 'react-native-svg';

import { EdgeBackSwipe } from '../components/EdgeBackSwipe';
import { useSheetDrag } from '../components/useSheetDrag';
import type { ChatTurn } from '../lib/ai/chatThread';
import { ASK_BACKFILL_LIMIT } from '../lib/ai/companion';
import { hexToRgba } from '../lib/reader/search';
import { resolveTheme, type Theme } from '../lib/settings/styles';
import { useSettings } from '../settings/SettingsContext';
import { AiAnswer, TypingDots } from './AiAnswer';
import type { AiChat, AiStage } from './useAiChat';

/** 语义错误色（红），独立于阅读主题强调色，深浅底都可读。 */
const ERROR_COLOR = '#d9534f';

export interface AiSuggestion {
  /** 显示在按钮上的短文案。 */
  label: string;
  /** 实际发出去的问题。 */
  text: string;
  kind: 'ask' | 'recap';
}

export interface AiPanelProps {
  visible: boolean;
  onClose: () => void;
  configured: boolean;
  consented: boolean;
  onOpenSettings: () => void;
  onConsent: () => void;
  chat: AiChat;
  /** 读者正在读的章节标题，用来说明「只参考读到这里为止的内容」。 */
  scopeLabel: string;
  suggestions: AiSuggestion[];
  /** 读者正在读的章 idx（出处不会指向它之后）。 */
  currentChapterIdx: number;
  chapterTitleOf: (idx: number) => string | undefined;
  /** 点出处 → 跳到那一章（由阅读页负责关面板、记住原位置）。 */
  onOpenCitation?: (chapterIdx: number) => void;
  /**
   * 顶栏的「入戏」入口（和书里的人对话、写番外）。阅读页底栏功能行只放 5 个，入戏和问书同属 AI，
   * 并在这一个入口里：点 AI 先到问书，顶栏一点切到入戏（由阅读页负责关掉这里再开入戏）。不传不显示。
   */
  onRoleplay?: () => void;
}

function stageText(kind: ChatTurn['kind'], stage: AiStage | null): string {
  if (!stage) return '准备中';
  switch (stage.kind) {
    case 'summarize':
      return kind === 'backfill'
        ? `正在整理已读章节 ${stage.done}/${stage.total}`
        : `正在回忆最近的剧情 ${stage.done}/${stage.total}`;
    case 'search':
      return '正在翻找读过的内容';
    case 'think':
      return '正在思考';
    case 'answer':
      return '正在组织回答';
  }
}

export function AiPanel(props: AiPanelProps) {
  const {
    visible, onClose, configured, consented, onOpenSettings, onConsent, chat,
    scopeLabel, suggestions, currentChapterIdx, chapterTitleOf, onOpenCitation, onRoleplay,
  } = props;
  const { settings } = useSettings();
  const theme = resolveTheme(settings.themeId);

  const [input, setInput] = useState('');
  const [confirmClear, setConfirmClear] = useState(false);
  const [keyboardUp, setKeyboardUp] = useState(false);
  // 这次触摸是不是从输入框里起手的（输入栏的下划手势要让开）。
  const touchInInput = useRef(false);
  const drag = useSheetDrag({ visible, onDismiss: onClose, isSoftBlocked: () => touchInInput.current });
  // 手指按在那排能横向滚动的快捷提问上：从右边缘往左拖是在滚它，不算「边缘横划返回」。
  const touchInQuickBar = useRef(false);

  useEffect(() => {
    const showEvent = Platform.OS === 'ios' ? 'keyboardWillShow' : 'keyboardDidShow';
    const hideEvent = Platform.OS === 'ios' ? 'keyboardWillHide' : 'keyboardDidHide';
    const a = Keyboard.addListener(showEvent, () => setKeyboardUp(true));
    const b = Keyboard.addListener(hideEvent, () => setKeyboardUp(false));
    return () => {
      a.remove();
      b.remove();
    };
  }, []);

  useEffect(() => {
    if (!visible) setConfirmClear(false);
  }, [visible]);

  const ready = configured && consented;
  const canSend = ready && chat.loaded && !chat.busy && input.trim().length > 0;

  const submit = () => {
    if (!canSend) return;
    if (chat.send(input, 'ask')) setInput('');
  };

  const fire = (s: AiSuggestion) => {
    if (!chat.busy) chat.send(s.text, s.kind);
  };

  // inverted 列表：最新的在最下面并自动贴底，读者往上翻旧消息时不会被新内容拽回去。
  const reversed = useMemo(() => [...chat.turns].reverse(), [chat.turns]);
  const lastId = chat.turns.length > 0 ? chat.turns[chat.turns.length - 1].id : null;

  const renderTurn = ({ item, index }: { item: ChatTurn; index: number }) => (
    <TurnView
      turn={item}
      first={index === reversed.length - 1}
      isLast={item.id === lastId}
      theme={theme}
      stage={item.id === lastId ? chat.stage : null}
      busy={chat.busy}
      currentChapterIdx={currentChapterIdx}
      chapterTitleOf={chapterTitleOf}
      onOpenCitation={onOpenCitation}
      onRetry={chat.retry}
      onBackfill={chat.backfill}
      onOpenSettings={onOpenSettings}
    />
  );

  const gate = (testID: string, title: string, body: string, cta: string, ctaId: string, onPress: () => void) => (
    <View testID={testID} style={styles.gate} {...drag.handlers}>
      <Text style={[styles.gateTitle, { color: theme.heading }]}>{title}</Text>
      <Text style={[styles.gateBody, { color: theme.subtle }]}>{body}</Text>
      <Pressable
        testID={ctaId}
        accessibilityRole="button"
        onPress={onPress}
        style={({ pressed }) => [styles.primary, { backgroundColor: theme.accent }, pressed && styles.pressed]}
      >
        <Text style={[styles.primaryText, { color: theme.background }]}>{cta}</Text>
      </Pressable>
    </View>
  );

  const body = () => {
    if (!configured) {
      return gate(
        'ai-need-config',
        '先连接一个 AI 服务',
        '填入 API Key 并打开「启用」，就可以向 AI 提问、看前情提要和人物图鉴。支持 DeepSeek 等 OpenAI 兼容服务，Key 只保存在这台手机上。',
        '去设置',
        'ai-open-settings',
        onOpenSettings,
      );
    }
    if (!consented) {
      return gate(
        'ai-consent-gate',
        '开始之前',
        'AI 伴读会把你已经读过的正文和梗概发送到你配置的 AI 服务，用来回答问题。还没读到的内容不会被发送。',
        '同意并继续',
        'ai-consent',
        onConsent,
      );
    }
    return (
      <>
        <View style={styles.flex}>
          {!chat.loaded ? null : chat.turns.length === 0 ? (
            <ScrollView
              testID="ai-empty"
              {...drag.scrollProps()}
              contentContainerStyle={styles.emptyContent}
              keyboardShouldPersistTaps="handled"
              keyboardDismissMode="interactive"
              showsVerticalScrollIndicator={false}
            >
              <Text style={[styles.emptyTitle, { color: theme.heading }]}>问问这本书</Text>
              <Text style={[styles.emptyBody, { color: theme.subtle }]}>
                只用你读过的内容回答，不会剧透。可以一直追问。
              </Text>
              <View style={[styles.suggestList, { borderTopColor: theme.border }]}>
                {suggestions.map((s, i) => (
                  <Pressable
                    key={`${s.kind}-${s.text}`}
                    testID={`ai-suggestion-${i}`}
                    accessibilityRole="button"
                    onPress={() => fire(s)}
                    style={({ pressed }) => [
                      styles.suggestRow,
                      { borderBottomColor: theme.border },
                      pressed && { backgroundColor: hexToRgba(theme.subtle, 0.1) },
                    ]}
                  >
                    <Text numberOfLines={1} style={[styles.suggestText, { color: theme.text }]}>
                      {s.label}
                    </Text>
                    <Text style={[styles.chevron, { color: theme.subtle }]}>›</Text>
                  </Pressable>
                ))}
              </View>
            </ScrollView>
          ) : (
            <FlatList
              testID="ai-thread"
              inverted
              {...drag.scrollProps(true)}
              data={reversed}
              keyExtractor={(t) => t.id}
              renderItem={renderTurn}
              contentContainerStyle={styles.threadContent}
              keyboardShouldPersistTaps="handled"
              keyboardDismissMode="interactive"
              showsVerticalScrollIndicator={false}
              ListFooterComponent={
                // 聊了两轮以上才给清空入口——只有一问一答时，它不该比内容还显眼。
                chat.turns.length < 4 ? null : (
                <View style={styles.clearRow}>
                  {confirmClear ? (
                    <>
                      <Text style={[styles.clearHint, { color: theme.subtle }]}>清空这本书的全部对话？</Text>
                      <Pressable
                        testID="ai-clear-confirm"
                        hitSlop={12}
                        onPress={() => {
                          chat.clear();
                          setConfirmClear(false);
                        }}
                      >
                        <Text style={[styles.clearAction, { color: ERROR_COLOR }]}>清空</Text>
                      </Pressable>
                      <Pressable testID="ai-clear-cancel" hitSlop={12} onPress={() => setConfirmClear(false)}>
                        <Text style={[styles.clearAction, { color: theme.subtle }]}>取消</Text>
                      </Pressable>
                    </>
                  ) : (
                    <Pressable testID="ai-clear" hitSlop={12} onPress={() => setConfirmClear(true)}>
                      <Text style={[styles.clearHint, { color: theme.subtle }]}>清空对话</Text>
                    </Pressable>
                  )}
                </View>
                )
              }
            />
          )}
        </View>

        {/* 输入区：快捷问题属于「接着问」，和输入框在同一块里，用一条细线和对话隔开。 */}
        <View
          testID="ai-composer-area"
          style={[styles.composerArea, { borderTopColor: theme.border }]}
          {...drag.softHandlers}
          onTouchEnd={() => {
            touchInInput.current = false;
          }}
          onTouchCancel={() => {
            touchInInput.current = false;
          }}
        >
          {chat.turns.length > 0 && !chat.busy && suggestions.length > 0 && (
            <ScrollView
              horizontal
              testID="ai-quick-bar"
              onTouchStart={() => {
                touchInQuickBar.current = true;
              }}
              onTouchEnd={() => {
                touchInQuickBar.current = false;
              }}
              onTouchCancel={() => {
                touchInQuickBar.current = false;
              }}
              style={styles.quickBar}
              contentContainerStyle={styles.quickContent}
              showsHorizontalScrollIndicator={false}
              keyboardShouldPersistTaps="handled"
            >
              {suggestions.map((s, i) => (
                <Pressable
                  key={`${s.kind}-${s.text}`}
                  testID={`ai-quick-${i}`}
                  accessibilityRole="button"
                  onPress={() => fire(s)}
                  hitSlop={{ top: 6, bottom: 6 }}
                  style={({ pressed }) => [
                    styles.quickChip,
                    { borderColor: theme.border },
                    pressed && { backgroundColor: hexToRgba(theme.subtle, 0.12) },
                  ]}
                >
                  <Text numberOfLines={1} style={[styles.quickText, { color: theme.subtle }]}>
                    {s.label}
                  </Text>
                </Pressable>
              ))}
            </ScrollView>
          )}

          <View style={[styles.composer, { paddingBottom: keyboardUp ? 8 : 28 }]}>
            <View
              testID="ai-input-wrap"
              style={styles.inputWrap}
              onTouchStart={() => {
                touchInInput.current = true;
              }}
            >
            <TextInput
              testID="ai-ask-input"
              style={[styles.input, { color: theme.text, backgroundColor: hexToRgba(theme.subtle, 0.12) }]}
              placeholder="问问读过的内容…"
              placeholderTextColor={theme.subtle}
              value={input}
              onChangeText={setInput}
              multiline
              // 起始一行高，内容多了再长（上限见 styles.input.maxHeight）。iOS 本来就是这样；
              // 网页端默认两行高，这里显式指定一行，两边一致。
              numberOfLines={1}
              submitBehavior="submit"
              returnKeyType="send"
              onSubmitEditing={submit}
              maxLength={500}
            />
            </View>
            {chat.busy ? (
              <Pressable
                testID="ai-cancel"
                accessibilityRole="button"
                accessibilityLabel="停止"
                onPress={chat.stop}
                hitSlop={8}
                style={({ pressed }) => [
                  styles.sendButton,
                  { backgroundColor: hexToRgba(theme.subtle, 0.22) },
                  pressed && styles.pressed,
                ]}
              >
                <View style={[styles.stopSquare, { backgroundColor: theme.text }]} />
              </Pressable>
            ) : (
              <Pressable
                testID="ai-submit"
                accessibilityRole="button"
                accessibilityLabel="发送"
                accessibilityState={{ disabled: !canSend }}
                onPress={submit}
                disabled={!canSend}
                hitSlop={8}
                style={({ pressed }) => [
                  styles.sendButton,
                  { backgroundColor: canSend ? theme.accent : hexToRgba(theme.subtle, 0.16) },
                  pressed && styles.pressed,
                ]}
              >
                <Svg width={18} height={18} viewBox="0 0 24 24">
                  <Path
                    d="M12 19V5.5M5.5 12 12 5.5l6.5 6.5"
                    stroke={canSend ? theme.background : theme.subtle}
                    strokeWidth={2.4}
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    fill="none"
                  />
                </Svg>
              </Pressable>
            )}
          </View>
        </View>
      </>
    );
  };

  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
      {/* 面板几乎占满整屏，用起来就是一页：左右边缘往中间横划也关（和「完成」一样）。 */}
      <EdgeBackSwipe onBack={onClose} enabled={visible} shadow={false} isBlocked={() => touchInQuickBar.current} testID="ai-edge-back">
      <KeyboardAvoidingView style={styles.flex} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
        <Animated.View style={[styles.backdrop, drag.backdropStyle]}>
          <Pressable testID="ai-backdrop" accessibilityLabel="关闭" style={StyleSheet.absoluteFill} onPress={onClose} />
        </Animated.View>
        <Animated.View
          testID="ai-panel"
          onLayout={drag.onSheetLayout}
          style={[styles.sheet, { backgroundColor: theme.background }, drag.sheetStyle]}
        >
          {/* 把手 + 标题行 + 范围说明：整块都能往下拖（里面的按钮照常点）。 */}
          <View testID="ai-drag-handle" {...drag.handlers}>
          <View style={[styles.grabber, { backgroundColor: hexToRgba(theme.subtle, 0.4) }]} />
          <View style={styles.header}>
            <Text style={[styles.title, { color: theme.heading }]}>AI 伴读</Text>
            <View style={styles.headerActions}>
              {onRoleplay && (
                <Pressable
                  testID="ai-open-roleplay"
                  accessibilityRole="button"
                  accessibilityLabel="入戏：和书里的人对话、写番外"
                  onPress={onRoleplay}
                  hitSlop={{ top: 8, bottom: 8, left: 6, right: 6 }}
                  style={({ pressed }) => [styles.roleplayPill, { backgroundColor: hexToRgba(theme.accent, 0.14) }, pressed && styles.pressed]}
                >
                  <Text style={[styles.roleplayPillText, { color: theme.accent }]}>入戏</Text>
                </Pressable>
              )}
              {/* 配置好之后也能随时打开 AI 设置（改 key/模型/续读回顾阈值）。 */}
              <Pressable testID="ai-open-settings-top" accessibilityRole="button" onPress={onOpenSettings} hitSlop={12}>
                {({ pressed }) => (
                  <Text style={[styles.headerAction, { color: theme.subtle }, pressed && styles.pressed]}>设置</Text>
                )}
              </Pressable>
              <Pressable testID="ai-close" accessibilityRole="button" onPress={onClose} hitSlop={12}>
                {({ pressed }) => (
                  <Text style={[styles.headerAction, { color: theme.accent }, pressed && styles.pressed]}>完成</Text>
                )}
              </Pressable>
            </View>
          </View>
          {ready && (
            <Text testID="ai-scope" numberOfLines={1} style={[styles.scope, { color: theme.subtle, borderBottomColor: theme.border }]}>
              只参考读过的内容 · 读到 {scopeLabel}
            </Text>
          )}
          </View>
          {body()}
        </Animated.View>
      </KeyboardAvoidingView>
      </EdgeBackSwipe>
    </Modal>
  );
}

// ─────────────────────────────── 单条消息 ───────────────────────────────

interface TurnViewProps {
  turn: ChatTurn;
  /** 整条对话里最早的一条（顶部不需要额外间距）。 */
  first: boolean;
  isLast: boolean;
  theme: Theme;
  stage: AiStage | null;
  busy: boolean;
  currentChapterIdx: number;
  chapterTitleOf: (idx: number) => string | undefined;
  onOpenCitation?: (chapterIdx: number) => void;
  onRetry: () => boolean;
  onBackfill: () => boolean;
  onOpenSettings: () => void;
}

function TurnView(p: TurnViewProps) {
  const { turn, first, isLast, theme } = p;
  const [showDetail, setShowDetail] = useState(false);

  // 新消息轻轻浮入；流式更新不会重挂载（key 稳定），所以不会反复闪。
  const appear = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    Animated.timing(appear, { toValue: 1, duration: 220, easing: Easing.out(Easing.cubic), useNativeDriver: true }).start();
  }, [appear]);
  const appearStyle = {
    opacity: appear,
    transform: [{ translateY: appear.interpolate({ inputRange: [0, 1], outputRange: [8, 0] }) }],
  };

  if (turn.role === 'user') {
    return (
      <Animated.View testID={`ai-turn-${turn.id}`} style={[styles.userRow, !first && styles.groupGap, appearStyle]}>
        <View style={[styles.userBubble, { backgroundColor: hexToRgba(theme.accent, 0.14) }]}>
          <Text selectable style={[styles.userText, { color: theme.heading }]}>
            {turn.text}
          </Text>
        </View>
      </Animated.View>
    );
  }

  const streaming = turn.status === 'streaming';
  const retryButton = (label: string) =>
    isLast && !p.busy ? (
      <Pressable testID="ai-retry" accessibilityRole="button" hitSlop={12} onPress={p.onRetry}>
        {({ pressed }) => <Text style={[styles.inlineAction, { color: theme.accent }, pressed && styles.pressed]}>{label}</Text>}
      </Pressable>
    ) : null;

  if (turn.role === 'notice') {
    const total = p.stage?.kind === 'summarize' ? p.stage.total : 0;
    const done = p.stage?.kind === 'summarize' ? p.stage.done : 0;
    return (
      <Animated.View testID={`ai-turn-${turn.id}`} style={[styles.noticeRow, !first && styles.groupGap, appearStyle]}>
        {streaming ? (
          <View style={styles.noticeCard}>
            <View style={styles.stageRow}>
              <TypingDots color={theme.subtle} />
              <Text testID="ai-stage" style={[styles.stageText, { color: theme.subtle }]}>
                {stageText('backfill', p.stage)}
              </Text>
            </View>
            <View style={[styles.track, { backgroundColor: hexToRgba(theme.subtle, 0.2) }]}>
              <View
                style={[styles.trackFill, { backgroundColor: theme.accent, width: `${total > 0 ? Math.round((done / total) * 100) : 0}%` }]}
              />
            </View>
            <Text style={[styles.noticeHint, { color: theme.subtle }]}>可以关掉面板继续看书，整理不会中断。</Text>
          </View>
        ) : turn.status === 'done' ? (
          <Text style={[styles.noticeText, { color: theme.subtle }]}>{turn.text}</Text>
        ) : (
          <View style={styles.noticeInline}>
            <Text testID={turn.status === 'error' ? 'ai-error' : undefined} style={[styles.noticeText, { color: theme.subtle }]}>
              {turn.status === 'error' ? turn.errorText : '整理已暂停，已完成的部分都保存了。'}
            </Text>
            {retryButton('继续整理')}
          </View>
        )}
      </Animated.View>
    );
  }

  // assistant
  const hasText = turn.text.trim().length > 0;
  return (
    <Animated.View testID={`ai-turn-${turn.id}`} style={[styles.answerRow, appearStyle]}>
      {hasText && (
        <AiAnswer
          text={turn.text}
          theme={theme}
          streaming={streaming}
          maxCitableIdx={p.currentChapterIdx}
          chapterTitleOf={p.chapterTitleOf}
          onOpenCitation={p.onOpenCitation}
          testIdSuffix={turn.id}
        />
      )}

      {streaming && (
        <View style={[styles.stageRow, hasText && styles.stageRowAfterText]}>
          <TypingDots color={theme.subtle} />
          {!hasText && (
            <Text testID="ai-stage" style={[styles.stageText, { color: theme.subtle }]}>
              {stageText(turn.kind, p.stage)}
            </Text>
          )}
        </View>
      )}

      {turn.status === 'stopped' && (
        <View style={[styles.metaRow, hasText && styles.metaRowAfterText]}>
          <Text style={[styles.metaText, { color: theme.subtle }]}>已停止</Text>
          {retryButton('重新回答')}
        </View>
      )}

      {turn.status === 'error' && (
        <View
          style={[
            styles.errorCard,
            hasText && styles.metaRowAfterText,
            { borderColor: hexToRgba(ERROR_COLOR, 0.35), backgroundColor: hexToRgba(ERROR_COLOR, 0.07) },
          ]}
        >
          <Text testID="ai-error" style={[styles.errorText, { color: theme.text }]}>
            {turn.errorText}
          </Text>
          {showDetail && turn.errorDetail ? (
            <Text testID="ai-error-detail" selectable style={[styles.errorDetail, { color: theme.subtle }]}>
              {turn.errorDetail}
            </Text>
          ) : null}
          <View style={styles.errorActions}>
            {turn.errorDetail ? (
              <Pressable
                testID="ai-error-detail-toggle"
                accessibilityRole="button"
                hitSlop={12}
                onPress={() => setShowDetail((v) => !v)}
                style={styles.errorDetailToggle}
              >
                {({ pressed }) => (
                  <Text style={[styles.detailAction, { color: theme.subtle }, pressed && styles.pressed]}>
                    {showDetail ? '收起详情' : '详情'}
                  </Text>
                )}
              </Pressable>
            ) : null}
            {turn.needsSettings && isLast && (
              <Pressable testID="ai-error-settings" accessibilityRole="button" hitSlop={12} onPress={p.onOpenSettings}>
                {({ pressed }) => (
                  <Text style={[styles.inlineAction, { color: theme.accent }, pressed && styles.pressed]}>去设置</Text>
                )}
              </Pressable>
            )}
            {retryButton('重试')}
          </View>
        </View>
      )}

      {turn.status === 'done' && isLast && turn.coverage === 'partial' && (
        <View testID="ai-partial" style={[styles.partial, { borderTopColor: theme.border }]}>
          <Text style={[styles.partialText, { color: theme.subtle }]}>
            这次主要参考了原文检索和最近 {ASK_BACKFILL_LIMIT} 章的梗概
            {turn.missingChapters ? `，还有 ${turn.missingChapters} 章读过的内容没整理` : ''}
            。整理之后，问整体剧情、时间线会更准。
          </Text>
          {!p.busy && (
            <Pressable testID="ai-backfill" accessibilityRole="button" hitSlop={10} onPress={p.onBackfill}>
              {({ pressed }) => (
                <Text style={[styles.inlineAction, { color: theme.accent }, pressed && styles.pressed]}>
                  整理全部已读章节
                </Text>
              )}
            </Pressable>
          )}
          <Text style={[styles.partialFine, { color: theme.subtle }]}>会调用 AI；章节多时要几分钟，可以关掉面板继续看书。</Text>
        </View>
      )}
    </Animated.View>
  );
}

const H_PAD = 20;

const styles = StyleSheet.create({
  flex: { flex: 1 },
  pressed: { opacity: 0.6 },
  // 顶上露出的一截书页：固定高度；卡片用 flex 占满其余——键盘弹起时卡片自然缩短，
  // 不依赖百分比高度在 KeyboardAvoidingView 里的计算方式。
  backdrop: { height: 64, backgroundColor: 'rgba(0,0,0,0.38)' },
  sheet: { flex: 1, borderTopLeftRadius: 20, borderTopRightRadius: 20, overflow: 'hidden' },
  grabber: { alignSelf: 'center', width: 36, height: 4, borderRadius: 2, marginTop: 8 },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: H_PAD,
    paddingTop: 12,
    paddingBottom: 6,
  },
  title: { fontSize: 20, fontWeight: '600' },
  headerActions: { flexDirection: 'row', alignItems: 'center', gap: 22 },
  headerAction: { fontSize: 15, fontWeight: '500' },
  // 「入戏」是去另一个功能的入口，不是这一页的操作：做成小胶囊，和「设置 / 完成」两个文字动作分开。
  // 看得见的 30 高，加上 hitSlop 点按区 46 高。
  roleplayPill: { height: 30, paddingHorizontal: 13, borderRadius: 15, alignItems: 'center', justifyContent: 'center' },
  roleplayPillText: { fontSize: 14.5, fontWeight: '600', letterSpacing: 0.5 },
  scope: {
    fontSize: 12.5,
    lineHeight: 18,
    paddingHorizontal: H_PAD,
    paddingBottom: 12,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },

  // 门控页（未配置 / 未同意）
  gate: { flex: 1, paddingHorizontal: 32, paddingTop: 72, alignItems: 'center' },
  gateTitle: { fontSize: 20, fontWeight: '600', marginBottom: 12, textAlign: 'center' },
  gateBody: { fontSize: 14.5, lineHeight: 23, textAlign: 'center', marginBottom: 28 },
  primary: { minWidth: 180, height: 46, borderRadius: 23, paddingHorizontal: 28, alignItems: 'center', justifyContent: 'center' },
  primaryText: { fontSize: 15.5, fontWeight: '600' },

  // 空状态
  emptyContent: { paddingHorizontal: H_PAD, paddingTop: 36, paddingBottom: 24 },
  emptyTitle: { fontSize: 24, fontWeight: '600', marginBottom: 8 },
  emptyBody: { fontSize: 14.5, lineHeight: 22, marginBottom: 28 },
  suggestList: { borderTopWidth: StyleSheet.hairlineWidth },
  suggestRow: {
    minHeight: 52,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    borderBottomWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 2,
    gap: 12,
  },
  suggestText: { flex: 1, fontSize: 16 },
  chevron: { fontSize: 20, lineHeight: 22, fontWeight: '300' },

  // 对话
  // inverted 列表的坐标是上下翻转的：paddingTop 实际在视觉底部，justifyContent:'flex-end' 实际是贴顶。
  // 对话不满一屏时让它从面板顶部排起，而不是沉在底部、上面空一大片。
  threadContent: { flexGrow: 1, justifyContent: 'flex-end', paddingHorizontal: H_PAD, paddingTop: 16, paddingBottom: 12 },
  groupGap: { marginTop: 28 },
  userRow: { alignItems: 'flex-end' },
  userBubble: { maxWidth: '84%', borderRadius: 18, borderBottomRightRadius: 6, paddingHorizontal: 14, paddingVertical: 9 },
  userText: { fontSize: 16, lineHeight: 23 },
  answerRow: { marginTop: 16 },
  stageRow: { flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 26 },
  stageRowAfterText: { marginTop: 8 },
  stageText: { fontSize: 13.5, lineHeight: 18, fontVariant: ['tabular-nums'] },
  metaRow: { flexDirection: 'row', alignItems: 'center', gap: 16, minHeight: 26 },
  metaRowAfterText: { marginTop: 12 },
  metaText: { fontSize: 13.5 },
  inlineAction: { fontSize: 14, fontWeight: '600' },
  errorCard: { borderWidth: StyleSheet.hairlineWidth, borderRadius: 12, paddingHorizontal: 14, paddingVertical: 12 },
  errorText: { fontSize: 14.5, lineHeight: 22 },
  errorActions: { flexDirection: 'row', justifyContent: 'flex-end', gap: 24, marginTop: 10 },
  // 「详情」靠左，和右边的「去设置 / 重试」分开，不抢主操作。
  errorDetailToggle: { marginRight: 'auto' },
  detailAction: { fontSize: 13.5 },
  errorDetail: { fontSize: 12, lineHeight: 17, marginTop: 8 },
  partial: { marginTop: 16, paddingTop: 12, borderTopWidth: StyleSheet.hairlineWidth, gap: 8, alignItems: 'flex-start' },
  partialText: { fontSize: 13, lineHeight: 20 },
  partialFine: { fontSize: 12, lineHeight: 17, opacity: 0.85 },
  noticeRow: { alignItems: 'stretch' },
  noticeCard: { gap: 10 },
  noticeInline: { alignItems: 'center', gap: 10 },
  noticeText: { fontSize: 13, lineHeight: 20, textAlign: 'center' },
  noticeHint: { fontSize: 12.5, lineHeight: 18 },
  track: { height: 3, borderRadius: 1.5, overflow: 'hidden' },
  trackFill: { height: 3, borderRadius: 1.5 },
  clearRow: { flexDirection: 'row', justifyContent: 'center', alignItems: 'center', gap: 18, paddingTop: 8, paddingBottom: 20 },
  clearHint: { fontSize: 12.5 },
  clearAction: { fontSize: 13, fontWeight: '600' },

  // 快捷问题 + 输入栏
  quickBar: { flexGrow: 0 },
  quickContent: { paddingHorizontal: H_PAD, paddingTop: 10, gap: 8 },
  quickChip: {
    height: 34,
    maxWidth: 220,
    borderRadius: 17,
    borderWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 14,
    justifyContent: 'center',
  },
  quickText: { fontSize: 13.5 },
  composerArea: { borderTopWidth: StyleSheet.hairlineWidth },
  composer: { flexDirection: 'row', alignItems: 'flex-end', gap: 10, paddingHorizontal: 16, paddingTop: 10 },
  inputWrap: { flex: 1 },
  // 宽度由外面的 inputWrap（flex:1）给，这里不再 flex，高度跟着内容长（40～116）。
  input: {
    minHeight: 40,
    maxHeight: 116,
    borderRadius: 20,
    paddingHorizontal: 16,
    paddingTop: 9,
    paddingBottom: 9,
    fontSize: 16,
    lineHeight: 22,
  },
  // 和单行输入框等高，按钮与输入框底边对齐
  sendButton: { width: 40, height: 40, borderRadius: 20, alignItems: 'center', justifyContent: 'center' },
  stopSquare: { width: 12, height: 12, borderRadius: 3 },
});
