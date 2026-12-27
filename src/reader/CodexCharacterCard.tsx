/** 人物卡：头部 / 简介 / 身世 / 经历时间线 / 关系（小图 + 列表）/ 问 AI。
 * 注意：events 的 idx 只是抽取批次末章，仅用来排先后，不展示章节号。 */
import { useMemo, useState, type ReactNode } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View, useWindowDimensions } from 'react-native';

import type { Character, Codex } from '../lib/ai/codex';
import { neighborRelations, primaryGroup } from '../lib/ai/codexRelations';
import type { Theme } from '../lib/settings/styles';
import { Avatar } from './CodexAvatar';
import { EgoGraph } from './EgoGraph';

export const EVENTS_COLLAPSED = 6;

export interface CodexCharacterCardProps {
  character: Character;
  characters: Character[];
  relations: Codex['relations'];
  theme: Theme;
  onBack: () => void;
  onSelectCharacter: (name: string) => void;
  onAskAbout?: (name: string) => void;
  /** 人物卡底部的「和 TA 入戏」；不传不显示。 */
  onRoleplay?: (name: string) => void;
}

/** 名字超过这么多个字，底部两个按钮并排就放不下「问 AI：名字」，改成上下排。 */
const FOOTER_ROW_NAME_MAX = 6;

export function CodexCharacterCard({ character, characters, relations, theme, onBack, onSelectCharacter, onAskAbout, onRoleplay }: CodexCharacterCardProps) {
  const stackFooter = !!onAskAbout && !!onRoleplay && [...character.name].length > FOOTER_ROW_NAME_MAX;
  const [expanded, setExpanded] = useState(false);
  // 初值直接按屏宽减去弹窗两侧页边距算，首帧就是对的；onLayout 再按实际宽度校正。
  const { width: windowWidth } = useWindowDimensions();
  const [graphWidth, setGraphWidth] = useState(() => Math.max(240, Math.floor(windowWidth - 40)));

  const events = useMemo(() => [...(character.events ?? [])].sort((a, b) => a.idx - b.idx), [character.events]);
  const shownEvents = expanded || events.length <= EVENTS_COLLAPSED ? events : events.slice(-EVENTS_COLLAPSED);
  const neighbors = useMemo(() => neighborRelations(character.name, characters, relations), [character.name, characters, relations]);

  const intro = character.bio?.[0]?.text ?? (character.identity.length ? character.identity.map((i) => i.text).join('；') : null);
  const origin = (character.origin ?? []).map((o) => o.text);
  const groupNames = [...new Set(character.groups.map((g) => g.name))];
  const primary = primaryGroup(character);
  // 主势力排最前
  const orderedGroups = primary ? [primary, ...groupNames.filter((g) => g !== primary)] : groupNames;
  const graphHeight = Math.max(236, Math.min(280, Math.round(graphWidth * 0.74)));

  return (
    <View testID="codex-character-detail" style={styles.flex}>
      <Pressable testID="codex-character-back" onPress={onBack} hitSlop={8} style={({ pressed }) => [styles.back, { opacity: pressed ? 0.6 : 1 }]}>
        <Text style={[styles.backText, { color: theme.accent }]}>‹ 返回</Text>
      </Pressable>

      <ScrollView testID="codex-character-scroll" style={styles.flex} contentContainerStyle={styles.scroll} showsVerticalScrollIndicator={false}>
        <View style={styles.head}>
          <Avatar name={character.name} theme={theme} size={64} solid />
          <View style={styles.headText}>
            <Text numberOfLines={2} style={[styles.name, { color: theme.heading }]}>{character.name}</Text>
            {character.aliases.length > 0 && (
              <Text numberOfLines={2} style={[styles.alias, { color: theme.subtle }]}>
                {`又名 ${character.aliases.map((a) => a.text).join('、')}`}
              </Text>
            )}
          </View>
        </View>
        {orderedGroups.length > 0 && (
          <View style={styles.tagRow}>
            {orderedGroups.map((g) => (
              <View key={g} style={[styles.tag, { borderColor: theme.border }]}>
                <Text numberOfLines={1} style={[styles.tagText, { color: theme.subtle }]}>{g}</Text>
              </View>
            ))}
          </View>
        )}

        {intro ? (
          <Section label="简介" theme={theme}>
            <Text style={[styles.body, { color: theme.text }]}>{intro}</Text>
          </Section>
        ) : null}

        {origin.length > 0 && (
          <Section label="身世" theme={theme}>
            {origin.map((o, i) => (
              <Text key={i} style={[styles.body, { color: theme.text }]}>{o}</Text>
            ))}
          </Section>
        )}

        {events.length > 0 && (
          <Section label={events.length > EVENTS_COLLAPSED && !expanded ? `经历 · 最近 ${EVENTS_COLLAPSED} 条` : '经历'} theme={theme}>
            <View testID="codex-events">
              {shownEvents.map((e, i) => (
                <View key={`${e.idx}-${i}`} style={styles.eventRow}>
                  <View style={styles.rail}>
                    <View style={[styles.dot, { backgroundColor: theme.accent }]} />
                    {i < shownEvents.length - 1 && <View style={[styles.line, { backgroundColor: `${theme.subtle}55` }]} />}
                  </View>
                  <Text style={[styles.eventText, { color: theme.text }]}>{e.text}</Text>
                </View>
              ))}
            </View>
            {events.length > EVENTS_COLLAPSED && (
              <Pressable testID="codex-events-toggle" onPress={() => setExpanded((v) => !v)} style={({ pressed }) => [styles.toggle, { opacity: pressed ? 0.6 : 1 }]}>
                <Text style={[styles.toggleText, { color: theme.accent }]}>{expanded ? '收起' : `展开全部 ${events.length} 条`}</Text>
              </Pressable>
            )}
          </Section>
        )}

        <Section label="关系" theme={theme}>
          {neighbors.length === 0 ? (
            <Text testID="codex-no-relations" style={[styles.muted, { color: theme.subtle }]}>
              目前读到的部分还没有出现和 TA 有关的人物关系
            </Text>
          ) : (
            <>
              <View style={styles.graphWrap} onLayout={(e) => setGraphWidth(Math.max(240, Math.floor(e.nativeEvent.layout.width)))}>
                <EgoGraph
                  focalName={character.name}
                  characters={characters}
                  relations={relations}
                  width={graphWidth}
                  height={graphHeight}
                  theme={theme}
                  onSelectCharacter={onSelectCharacter}
                />
              </View>
              <View style={styles.relList}>
                {neighbors.map((n) => (
                  <Pressable
                    key={n.name}
                    testID={`codex-relation-${n.name}`}
                    onPress={() => onSelectCharacter(n.name)}
                    style={({ pressed }) => [styles.relRow, { backgroundColor: pressed ? `${theme.subtle}22` : 'transparent' }]}
                  >
                    <Avatar name={n.name} theme={theme} size={36} />
                    <Text numberOfLines={1} style={[styles.relName, { color: theme.heading }]}>{n.name}</Text>
                    <Text numberOfLines={1} style={[styles.relKind, { color: theme.subtle }]}>{n.kinds.join(' / ')}</Text>
                    <Text style={[styles.chevron, { color: theme.subtle }]}>›</Text>
                  </Pressable>
                ))}
              </View>
            </>
          )}
        </Section>
      </ScrollView>

      {(onAskAbout || onRoleplay) && (
        // 两个按钮并排；名字长到并排放不下时改成上下排，两边的字都不截断
        <View style={[styles.footer, stackFooter && styles.footerStacked, { borderTopColor: theme.border }]}>
          {onAskAbout && (
            <Pressable
              testID="codex-ask-about"
              accessibilityRole="button"
              onPress={() => onAskAbout(character.name)}
              style={({ pressed }) => [styles.ask, !stackFooter && styles.askGrow, { backgroundColor: theme.accent, opacity: pressed ? 0.6 : 1 }]}
            >
              <Text numberOfLines={1} style={[styles.askText, { color: theme.background }]}>问 AI：{character.name}</Text>
            </Pressable>
          )}
          {onRoleplay && (
            <Pressable
              testID="codex-roleplay"
              accessibilityRole="button"
              onPress={() => onRoleplay(character.name)}
              style={({ pressed }) => [styles.ask, styles.roleplay, !onAskAbout && styles.askGrow, { borderColor: theme.accent, opacity: pressed ? 0.6 : 1 }]}
            >
              <Text numberOfLines={1} style={[styles.askText, { color: theme.accent }]}>和 TA 入戏</Text>
            </Pressable>
          )}
        </View>
      )}
    </View>
  );
}

function Section({ label, theme, children }: { label: string; theme: Theme; children: ReactNode }) {
  return (
    <View style={styles.section}>
      <Text style={[styles.sectionLabel, { color: theme.subtle }]}>{label}</Text>
      {children}
    </View>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  back: { minHeight: 44, justifyContent: 'center', alignSelf: 'flex-start', paddingRight: 16 },
  backText: { fontSize: 15, lineHeight: 24, fontWeight: '600' },
  scroll: { paddingTop: 8, paddingBottom: 32 },
  head: { flexDirection: 'row', alignItems: 'center', gap: 16 },
  headText: { flex: 1, flexShrink: 1 },
  name: { fontSize: 24, lineHeight: 32, fontWeight: '700' },
  alias: { fontSize: 13, lineHeight: 19, marginTop: 4 },
  tagRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 16 },
  tag: { borderWidth: StyleSheet.hairlineWidth, borderRadius: 14, paddingHorizontal: 12, paddingVertical: 4, maxWidth: '100%' },
  tagText: { fontSize: 13, lineHeight: 19 },
  section: { marginTop: 28 },
  sectionLabel: { fontSize: 12, fontWeight: '600', letterSpacing: 0.5, marginBottom: 12 },
  body: { fontSize: 15, lineHeight: 25, marginBottom: 6 },
  muted: { fontSize: 13, lineHeight: 19 },
  eventRow: { flexDirection: 'row', gap: 12 },
  // 圆点 7pt、竖线 1pt、轨道 7pt 宽，线居中 => 圆点中心恰在竖线上；
  // 圆点中心 = 首行正文（行高 24）的视觉中心：8.5 + 3.5 = 12。
  rail: { width: 7, alignItems: 'center' },
  dot: { width: 7, height: 7, borderRadius: 3.5, marginTop: 8.5 },
  line: { width: 1, flex: 1, marginTop: 4, marginBottom: 4 },
  eventText: { flex: 1, flexShrink: 1, fontSize: 15, lineHeight: 24, paddingBottom: 16 },
  toggle: { minHeight: 44, justifyContent: 'center', alignSelf: 'flex-start' },
  toggleText: { fontSize: 13, lineHeight: 19, fontWeight: '600' },
  graphWrap: { paddingTop: 4 },
  relList: { marginTop: 8 },
  relRow: { minHeight: 56, flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 4, borderRadius: 8 },
  relName: { fontSize: 15, lineHeight: 24, fontWeight: '600', flexShrink: 1 },
  relKind: { flex: 1, fontSize: 13, lineHeight: 19, textAlign: 'right' },
  chevron: { fontSize: 20, lineHeight: 24 },
  // 底部操作区：左右出血到屏幕边（抵消弹窗的 20 页边距），上沿一条细线
  footer: { marginHorizontal: -20, paddingHorizontal: 20, paddingTop: 12, paddingBottom: 30, borderTopWidth: StyleSheet.hairlineWidth, flexDirection: 'row', gap: 10 },
  footerStacked: { flexDirection: 'column' },
  ask: { height: 48, borderRadius: 24, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 24 },
  askGrow: { flex: 1, minWidth: 0 },
  // 次级：描边、不填色（这一排只有「问 AI」是实心的）
  roleplay: { borderWidth: 1, paddingHorizontal: 20 },
  askText: { fontSize: 15.5, lineHeight: 22, fontWeight: '600' },
});
