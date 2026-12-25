/**
 * 问书回答的排版：把 parseAnswer 的结构画成阅读体正文（不是聊天气泡）。
 * 正文 16/26，加粗用标题色，列表有对齐到首行中线的圆点，出处用上标数字 + 文末可点的章节胶囊。
 */
import { useEffect, useMemo, useRef } from 'react';
import { Animated, Easing, Pressable, StyleSheet, Text, View } from 'react-native';

import { parseAnswer, type AnswerBlock, type AnswerSpan } from '../lib/ai/answerFormat';
import { hexToRgba } from '../lib/reader/search';
import type { Theme } from '../lib/settings/styles';

const SUPERSCRIPT = ['⁰', '¹', '²', '³', '⁴', '⁵', '⁶', '⁷', '⁸', '⁹'];

/** 12 → "¹²"。 */
export function superscript(n: number): string {
  return String(Math.max(0, Math.floor(n)))
    .split('')
    .map((d) => SUPERSCRIPT[Number(d)] ?? d)
    .join('');
}

export interface AiAnswerProps {
  text: string;
  theme: Theme;
  streaming: boolean;
  /** 读者当前在读的章 idx；出处不会指向它之后。 */
  maxCitableIdx: number;
  chapterTitleOf: (idx: number) => string | undefined;
  onOpenCitation?: (chapterIdx: number) => void;
  /** 列表里用来拼 testID 的后缀（消息 id）。 */
  testIdSuffix?: string;
}

export function AiAnswer({ text, theme, streaming, maxCitableIdx, chapterTitleOf, onOpenCitation, testIdSuffix }: AiAnswerProps) {
  const parsed = useMemo(() => parseAnswer(text, maxCitableIdx, streaming), [text, maxCitableIdx, streaming]);

  const renderSpans = (spans: AnswerSpan[]) =>
    spans.map((s, i) =>
      s.type === 'text' ? (
        <Text key={i} style={s.bold ? [styles.bold, { color: theme.heading }] : undefined}>
          {s.text}
        </Text>
      ) : (
        <Text
          key={i}
          style={[styles.cite, { color: theme.accent }]}
          onPress={onOpenCitation ? () => onOpenCitation(s.chapterIdx) : undefined}
          suppressHighlighting
        >
          {superscript(s.ordinal)}
        </Text>
      ),
    );

  const renderBlock = (b: AnswerBlock, i: number) => {
    const next = parsed.blocks[i + 1];
    // 块间距：列表项之间紧一些（6），其余一律是段落间距（10）——列表收尾接正文时不能贴着。
    const gap = !next ? null : b.type !== 'paragraph' && next.type !== 'paragraph' ? styles.listGap : styles.paragraphGap;
    if (b.type === 'paragraph') {
      return (
        <Text key={i} selectable style={[styles.body, { color: theme.text }, gap]}>
          {renderSpans(b.spans)}
        </Text>
      );
    }
    return (
      <View key={i} style={[styles.listRow, gap]}>
        {b.type === 'bullet' ? (
          <View style={styles.bulletCol}>
            <View style={[styles.bulletDot, { backgroundColor: hexToRgba(theme.accent, 0.7) }]} />
          </View>
        ) : (
          <Text style={[styles.orderedMarker, { color: theme.subtle }]}>{b.marker}.</Text>
        )}
        <Text selectable style={[styles.body, styles.listText, { color: theme.text }]}>
          {renderSpans(b.spans)}
        </Text>
      </View>
    );
  };

  return (
    <View testID={testIdSuffix ? `ai-answer-${testIdSuffix}` : 'ai-answer'}>
      {parsed.blocks.map(renderBlock)}
      {!streaming && parsed.citations.length > 0 && (
        <View style={styles.sources}>
          <Text style={[styles.sourcesLabel, { color: theme.subtle }]}>出处</Text>
          <View style={styles.sourceChips}>
            {parsed.citations.map((idx, k) => {
              const title = chapterTitleOf(idx)?.trim() || `第 ${idx + 1} 章`;
              return (
                <Pressable
                  key={idx}
                  testID={`ai-cite-${idx}`}
                  accessibilityRole="button"
                  accessibilityLabel={`出处 ${k + 1}：${title}`}
                  disabled={!onOpenCitation}
                  onPress={() => onOpenCitation?.(idx)}
                  hitSlop={{ top: 7, bottom: 7 }}
                  style={({ pressed }) => [
                    styles.sourceChip,
                    { backgroundColor: hexToRgba(theme.accent, pressed ? 0.2 : 0.1) },
                  ]}
                >
                  <Text style={[styles.sourceOrdinal, { color: theme.accent }]}>{k + 1}</Text>
                  <Text numberOfLines={1} style={[styles.sourceTitle, { color: theme.accent }]}>
                    {title}
                  </Text>
                </Pressable>
              );
            })}
          </View>
        </View>
      )}
    </View>
  );
}

/** 三个依次呼吸的小圆点：等待第一个字 / 整理进行中。 */
export function TypingDots({ color }: { color: string }) {
  const phase = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    const loop = Animated.loop(
      Animated.timing(phase, { toValue: 1, duration: 1200, easing: Easing.linear, useNativeDriver: true }),
    );
    loop.start();
    return () => loop.stop();
  }, [phase]);

  return (
    <View style={styles.dots} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
      {[0, 1, 2].map((i) => {
        const start = i * 0.18;
        const opacity = phase.interpolate({
          inputRange: [0, start, start + 0.22, start + 0.44, 1],
          outputRange: [0.25, 0.25, 1, 0.25, 0.25],
          extrapolate: 'clamp',
        });
        return <Animated.View key={i} style={[styles.dot, { backgroundColor: color, opacity }]} />;
      })}
    </View>
  );
}

const BODY_SIZE = 16;
const BODY_LINE = 26;
const BULLET = 5;

const styles = StyleSheet.create({
  body: { fontSize: BODY_SIZE, lineHeight: BODY_LINE },
  bold: { fontWeight: '600' },
  paragraphGap: { marginBottom: 10 },
  cite: { fontSize: BODY_SIZE, fontWeight: '600', letterSpacing: 0.5 },
  listRow: { flexDirection: 'row', alignItems: 'flex-start' },
  listGap: { marginBottom: 6 },
  listText: { flex: 1 },
  // 圆点垂直居中在首行：(行高 - 点高) / 2
  bulletCol: { width: 18, height: BODY_LINE, justifyContent: 'center' },
  bulletDot: { width: BULLET, height: BULLET, borderRadius: BULLET / 2, marginLeft: 3 },
  orderedMarker: { width: 24, fontSize: 14, lineHeight: BODY_LINE, fontVariant: ['tabular-nums'] },
  sources: { marginTop: 14 },
  sourcesLabel: { fontSize: 12, fontWeight: '600', letterSpacing: 0.5, marginBottom: 8 },
  sourceChips: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  sourceChip: {
    flexDirection: 'row',
    alignItems: 'center',
    height: 30,
    maxWidth: '100%',
    paddingLeft: 9,
    paddingRight: 12,
    borderRadius: 15,
    gap: 6,
  },
  sourceOrdinal: { fontSize: 11, fontWeight: '700', fontVariant: ['tabular-nums'], opacity: 0.75 },
  sourceTitle: { flexShrink: 1, fontSize: 13, fontWeight: '500' },
  dots: { flexDirection: 'row', alignItems: 'center', gap: 4, height: 18 },
  dot: { width: 5, height: 5, borderRadius: 2.5 },
});
