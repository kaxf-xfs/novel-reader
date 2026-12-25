/**
 * 精排：阅读器里一个文本块的渲染（章首 / 段落 / 场景分隔 / 被隐藏的水印行）。
 *
 * 逻辑全在 src/lib/typeset（纯函数）；这里只负责把节点画出来。
 * 三个开关全关时，画出来的东西和改造前的阅读器完全一样。
 */

import { memo, useMemo } from 'react';
import { StyleSheet, Text, View } from 'react-native';

import { hexToRgba } from '../../lib/reader/search';
import type { ReaderStyles } from '../../lib/settings/styles';
import { typesetBlock, type HeadingParts, type TypesetOptions } from '../../lib/typeset';
import { dialogueColor } from '../../lib/typeset/palette';

/** 两个全角空格：段首缩进两字。 */
const PARA_INDENT = '　　';

/** 版式里的数字都在这一处：改比例只改这里。 */
const LAYOUT = {
  /** 章名相对正文字号的倍数。 */
  titleScale: 1.5,
  /** 卷名更大一档。 */
  volumeTitleScale: 1.7,
  /** 序号小字相对正文字号的倍数，以及下限。 */
  eyebrowScale: 0.72,
  eyebrowMin: 12,
  titleLineHeight: 1.32,
  ruleWidth: 28,
  ruleHeight: 2,
  dividerDot: 4,
  dividerGap: 14,
} as const;

interface TypesetBlockProps {
  text: string;
  isTitle: boolean;
  rs: ReaderStyles;
  options: TypesetOptions;
  highlightTerm: string | null;
}

export const TypesetBlock = memo(function TypesetBlock({
  text,
  isTitle,
  rs,
  options,
  highlightTerm,
}: TypesetBlockProps) {
  const node = useMemo(
    () => typesetBlock(text, isTitle, options, highlightTerm),
    [text, isTitle, options, highlightTerm],
  );

  switch (node.kind) {
    case 'rawHeading':
      return <Text style={[styles.rawHeading, rs.heading]}>{node.text}</Text>;

    case 'heading':
      return <Heading parts={node.parts} rs={rs} />;

    case 'divider':
      return (
        <View
          testID="typeset-divider"
          accessibilityElementsHidden
          importantForAccessibility="no-hide-descendants"
          style={[styles.divider, { marginBottom: rs.paragraph.marginBottom + 12 }]}
        >
          {[0, 1, 2].map((i) => (
            <View key={i} style={[styles.dividerDot, { backgroundColor: rs.theme.subtle }]} />
          ))}
        </View>
      );

    case 'hidden':
      return null;

    case 'paragraph': {
      const { runs } = node;
      const plain = runs.length === 1 && !runs[0].dialogue && !runs[0].match;
      if (plain) {
        return (
          <Text style={rs.paragraph}>
            {PARA_INDENT}
            {runs[0].text}
          </Text>
        );
      }
      const spoken = { color: dialogueColor(rs.theme) };
      const hit = { backgroundColor: hexToRgba(rs.theme.accent, 0.22) };
      return (
        <Text style={rs.paragraph}>
          {PARA_INDENT}
          {runs.map((r, i) => (
            <Text key={i} style={[r.dialogue && spoken, r.match && hit]}>
              {r.text}
            </Text>
          ))}
        </Text>
      );
    }
  }
});

function Heading({ parts, rs }: { parts: HeadingParts; rs: ReaderStyles }) {
  const body = rs.paragraph.fontSize;
  const isVolume = parts.kind === 'volume';
  const titleSize = Math.round(body * (isVolume ? LAYOUT.volumeTitleScale : LAYOUT.titleScale));
  const eyebrowSize = Math.max(LAYOUT.eyebrowMin, Math.round(body * LAYOUT.eyebrowScale));
  const fontFamily = rs.heading.fontFamily;
  // 朗读时读完整的一句「第一章 开始」，而不是分成两截。
  const label = parts.eyebrow ? `${parts.eyebrow} ${parts.title}` : parts.title;

  return (
    <View
      testID="typeset-heading"
      accessible
      accessibilityRole="header"
      accessibilityLabel={label}
      style={[styles.heading, isVolume && styles.headingVolume]}
    >
      {parts.eyebrow ? (
        <Text
          testID="typeset-eyebrow"
          style={[
            styles.eyebrow,
            isVolume && styles.eyebrowVolume,
            { color: rs.theme.accent, fontSize: eyebrowSize, lineHeight: Math.round(eyebrowSize * 1.5), fontFamily },
          ]}
        >
          {parts.eyebrow}
        </Text>
      ) : null}
      <Text
        testID="typeset-title"
        style={[
          styles.title,
          isVolume && styles.titleVolume,
          {
            color: rs.theme.heading,
            fontSize: titleSize,
            lineHeight: Math.round(titleSize * LAYOUT.titleLineHeight),
            fontFamily,
          },
        ]}
      >
        {parts.title}
      </Text>
      <View style={[styles.rule, { backgroundColor: rs.theme.accent }]} />
    </View>
  );
}

const styles = StyleSheet.create({
  // 和改造前 ReaderScreen 的 chapterHeadingSpacing 一致。
  rawHeading: { fontWeight: '600', marginTop: 28, marginBottom: 16 },
  heading: { marginTop: 40, marginBottom: 30 },
  headingVolume: { alignItems: 'center', marginTop: 76, marginBottom: 64 },
  eyebrow: { fontWeight: '500', letterSpacing: 3, marginBottom: 8 },
  // 字距加在每个字右边，居中时用左内边距把它补回来，视觉上才真的居中。
  eyebrowVolume: { letterSpacing: 6, paddingLeft: 6, marginBottom: 12, textAlign: 'center' },
  title: { fontWeight: '600' },
  titleVolume: { textAlign: 'center', letterSpacing: 2, paddingLeft: 2 },
  rule: {
    width: LAYOUT.ruleWidth,
    height: LAYOUT.ruleHeight,
    borderRadius: LAYOUT.ruleHeight / 2,
    marginTop: 18,
    opacity: 0.7,
  },
  divider: {
    flexDirection: 'row',
    justifyContent: 'center',
    alignItems: 'center',
    gap: LAYOUT.dividerGap,
    marginTop: 12,
    height: 18,
  },
  dividerDot: {
    width: LAYOUT.dividerDot,
    height: LAYOUT.dividerDot,
    borderRadius: 1,
    opacity: 0.55,
    transform: [{ rotate: '45deg' }],
  },
});
