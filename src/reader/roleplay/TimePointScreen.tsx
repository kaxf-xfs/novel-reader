/**
 * 入戏 · 从哪里起：给新开的这场戏挑一个时间点——对方只知道书里到这里为止的事。
 *
 * 三种挑法，从上到下：
 *  - 眼下：读者现在读到的地方（默认）。
 *  - 立过小传的地方：这两个人以前在这些位置立过小传，挑了直接用，不用等。
 *  - 读过的任意一章：算「读完这一章的时候」；那里没有小传，开始后会先立一份（约一分钟）。
 *
 * 上限是读者读到过的最远的地方（furthest），再往后的章不列出来——没读过的内容不许进任何请求。
 * 纯视图：不读文件、不发请求，选了什么交给外面去算。盖在「新开一档」上面，左边缘右滑 / 返回键退回去。
 */
import { useMemo } from 'react';
import { FlatList, StyleSheet, Text, View } from 'react-native';

import type { ChapterRecord } from '../../lib/import/repository';
import type { DossierMeta } from '../../lib/roleplay/dossier';
import { samePos, type ReadPos } from '../../lib/roleplay/position';
import { Icon } from '../../writer/icons';
import { GUTTER, HIT, insets, space, type } from '../../writer/theme';
import { NavBar, SectionLabel, Tap, usePalette } from '../../writer/ui';
import { chapterTitleAt } from './stageText';

/** 读者挑的时间点。now = 跟着眼下；point = 一份立过的小传的位置；chapter = 读完某一章的时候。 */
export type When =
  | { kind: 'now' }
  | { kind: 'point'; at: ReadPos }
  /** whole：at 正好是这一章的最后一段，这一章整章读完了（图鉴、读书笔记给到这一章）。 */
  | { kind: 'chapter'; at: ReadPos; whole?: boolean };

export type WhenChoice = { kind: 'now' } | { kind: 'point'; at: ReadPos } | { kind: 'chapter'; chapterIdx: number };

interface TimePointScreenProps {
  chapters: ChapterRecord[];
  /** 读者眼下读到的位置。 */
  now: ReadPos;
  /** 读到过的最远的位置（可选的上限）。 */
  furthest: ReadPos;
  selected: When;
  /** 对方的名字（没选人时为空，这时不列「立过小传的地方」）。 */
  target: string;
  /** 这两个人立过小传的位置：已经筛过（不超过 furthest）、从后往前排好。 */
  points: DossierMeta[];
  onPick: (choice: WhenChoice) => void;
  onBack: () => void;
}

type Row =
  | { key: string; kind: 'lead'; text: string }
  | { key: string; kind: 'label'; text: string }
  | { key: string; kind: 'pick'; title: string; sub: string; on: boolean; choice: WhenChoice; testID: string };

/** 小传立在一章里的哪儿：只看到章名的不说段数。 */
function pointSub(at: ReadPos): string {
  return at.blockIdx > 0 ? `读到这一章第 ${at.blockIdx} 段时立的小传，直接用，不用等` : '刚翻到这一章时立的小传，直接用，不用等';
}

export function TimePointScreen({ chapters, now, furthest, selected, target, points, onPick, onBack }: TimePointScreenProps) {
  const p = usePalette();
  const rows = useMemo<Row[]>(() => {
    const out: Row[] = [
      { key: 'lead', kind: 'lead', text: `${target || 'TA'}只知道书里到这个时间点为止的事，之后的一概不知。定下之后这场戏一直停在这里，不跟着你往后读而变。` },
      {
        key: 'now',
        kind: 'pick',
        title: `眼下 · ${chapterTitleAt(chapters, now.chapterIdx)}`,
        sub: '你现在读到的地方',
        on: selected.kind === 'now',
        choice: { kind: 'now' },
        testID: 'rp-when-now',
      },
    ];
    if (points.length > 0) {
      out.push({ key: 'l-points', kind: 'label', text: '立过小传的地方' });
      for (const m of points) {
        out.push({
          key: `p-${m.id}`,
          kind: 'pick',
          title: `${chapterTitleAt(chapters, m.at.chapterIdx)} · 已立档`,
          sub: pointSub(m.at),
          on: selected.kind === 'point' && samePos(selected.at, m.at),
          choice: { kind: 'point', at: m.at },
          testID: `rp-when-point-${m.at.chapterIdx}-${m.at.blockIdx}`,
        });
      }
    }
    out.push({ key: 'l-chapters', kind: 'label', text: '读过的章节' });
    const last = Math.min(furthest.chapterIdx, chapters.length - 1);
    for (let c = last; c >= 0; c--) {
      // 最远的地方就是眼下：上面「眼下」那一行已经是它，不重复列
      if (c === furthest.chapterIdx && samePos(furthest, now)) continue;
      out.push({
        key: `c-${c}`,
        kind: 'pick',
        title: chapterTitleAt(chapters, c),
        sub: c === furthest.chapterIdx ? '你读到过的最远的地方' : '读完这一章的时候',
        on: selected.kind === 'chapter' && selected.at.chapterIdx === c,
        choice: { kind: 'chapter', chapterIdx: c },
        testID: `rp-when-chapter-${c}`,
      });
    }
    return out;
  }, [chapters, now, furthest, selected, target, points]);

  return (
    <View style={[styles.root, { backgroundColor: p.bg }]} testID="rp-when-screen">
      <NavBar title="从哪里起" onBack={onBack} bordered />
      <FlatList
        data={rows}
        keyExtractor={(r) => r.key}
        contentContainerStyle={styles.content}
        showsVerticalScrollIndicator={false}
        keyboardShouldPersistTaps="handled"
        initialNumToRender={18}
        testID="rp-when-list"
        renderItem={({ item }) => {
          if (item.kind === 'lead') return <Text style={[styles.lead, { color: p.muted }]}>{item.text}</Text>;
          if (item.kind === 'label') return <SectionLabel style={styles.label}>{item.text}</SectionLabel>;
          return (
            <Tap
              onPress={() => onPick(item.choice)}
              scale={1}
              style={[styles.row, { borderBottomColor: p.hair }]}
              testID={item.testID}
              accessibilityLabel={`${item.title}，${item.sub}`}
              accessibilityState={{ selected: item.on }}
            >
              <View style={styles.rowText}>
                <Text style={[styles.rowTitle, { color: item.on ? p.accent : p.heading }]} numberOfLines={1}>
                  {item.title}
                </Text>
                <Text style={[styles.rowSub, { color: p.muted }]} numberOfLines={1}>
                  {item.sub}
                </Text>
              </View>
              {item.on && <Icon name="check" size={18} color={p.accent} />}
            </Tap>
          );
        }}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  content: { paddingHorizontal: GUTTER, paddingTop: space.md, paddingBottom: insets.bottom + space.xxl },
  lead: { ...type.footnote, lineHeight: 19, marginBottom: space.sm },
  label: { marginTop: space.xl, marginBottom: space.xs },
  row: { flexDirection: 'row', alignItems: 'center', gap: space.md, minHeight: HIT + 14, paddingVertical: 10, borderBottomWidth: StyleSheet.hairlineWidth },
  rowText: { flex: 1, minWidth: 0 },
  rowTitle: { fontSize: 15.5, lineHeight: 22, fontWeight: '500' },
  rowSub: { ...type.caption, marginTop: 2 },
});
