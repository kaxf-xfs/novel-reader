/**
 * 入戏 · 人物小传页：让读者看到这个人是怎么被「立」起来的。
 *
 * 只读本机存着的小传，取法和写的时候同一个门（pickDossier）：立传位置不晚于读者眼下的位置。
 * 这一页不发请求；还没立过就说明什么时候会立。
 */
import { useEffect, useState } from 'react';
import { ScrollView, StyleSheet, Text, View } from 'react-native';

import type { ChapterRecord } from '../../lib/import/repository';
import { DOSSIER_SECTIONS, pickDossier, type Dossier } from '../../lib/roleplay/dossier';
import type { ReadPos } from '../../lib/roleplay/position';
import type { RoleplayStore } from '../../lib/roleplay/store';
import type { ReaderStyles } from '../../lib/settings/styles';
import { dialogueColor } from '../../lib/typeset/palette';
import { GUTTER, insets, space, type } from '../../writer/theme';
import { NavBar, Skeleton, StateView, usePalette } from '../../writer/ui';
import { Avatar } from '../CodexAvatar';

interface DossierScreenProps {
  store: RoleplayStore;
  bookId: string;
  chapters: ChapterRecord[];
  /** 对方的名字。 */
  target: string;
  /** 立传时侧重写了和谁的关系：读者代入的是书里的人就是他的名字，否则为空。 */
  focus: string;
  getPos: () => ReadPos;
  rs: ReaderStyles;
  /** 眼下正在给这个人立传。 */
  building?: boolean;
  onBack: () => void;
  /** 截图预览用：直接给一份小传，不读存档。 */
  preset?: Dossier | null;
}

export function DossierScreen({ store, bookId, chapters, target, focus, getPos, rs, building, onBack, preset }: DossierScreenProps) {
  const p = usePalette();
  // undefined = 还在读；null = 没立过
  const [dossier, setDossier] = useState<Dossier | null | undefined>(preset);
  const [scrolled, setScrolled] = useState(false);
  useEffect(() => {
    if (preset !== undefined) return;
    let alive = true;
    void store.loadDossiers(bookId).then((list) => {
      if (alive) setDossier(pickDossier(list, target, focus, getPos()));
    });
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [store, bookId, target, focus, building]);

  const bodyStyle = [styles.body, { color: p.text, fontFamily: rs.paragraph.fontFamily }];
  const atChapter = dossier ? chapters[dossier.at.chapterIdx]?.title ?? '' : '';

  return (
    <View style={[styles.root, { backgroundColor: p.bg }]} testID="rp-dossier">
      <NavBar title="人物小传" onBack={onBack} bordered={scrolled} />
      {dossier === undefined && (
        <View style={styles.loading} testID="rp-dossier-loading">
          <Skeleton width="42%" height={22} style={{ marginBottom: 28 }} />
          {[100, 92, 100, 64, 100, 80].map((w, i) => (
            <Skeleton key={i} width={`${w}%`} height={13} style={{ marginBottom: i % 3 === 2 ? 28 : 13 }} />
          ))}
        </View>
      )}

      {dossier === null && (
        <StateView
          icon="book"
          title={building ? `正在给${target}立小传` : `还没给${target}立过小传`}
          hint={
            building
              ? '立好之后回到这里就能看到。'
              : '开始第一轮时会先立：翻一遍你读过的章节里写到 TA 的地方，整理出 TA 是怎样一个人，大约一分钟。'
          }
          style={styles.state}
        />
      )}

      {dossier && (
        <ScrollView
          style={styles.root}
          contentContainerStyle={styles.content}
          showsVerticalScrollIndicator={false}
          onScroll={(e) => setScrolled(e.nativeEvent.contentOffset.y > 4)}
          scrollEventThrottle={64}
        >
          <View style={styles.head}>
            <Avatar name={dossier.name} theme={rs.theme} size={56} solid />
            <View style={styles.headText}>
              <Text style={[styles.name, { color: p.heading, fontFamily: rs.heading.fontFamily }]} numberOfLines={2}>
                {dossier.name}
              </Text>
              {!!dossier.focus && (
                <Text style={[styles.focus, { color: p.muted }]} numberOfLines={1}>
                  和{dossier.focus}之间的事写得细一些
                </Text>
              )}
            </View>
          </View>
          <Text style={[styles.source, { color: p.muted, borderColor: p.hair }]} testID="rp-dossier-source">
            按你读到 {atChapter} 时的原文整理，只用了读过的内容。
            {dossier.partial ? '这本书很长，这一次没来得及把读过的章节全翻完。' : ''}
          </Text>

          {DOSSIER_SECTIONS.map((key) => {
            if (key === '原话') {
              if (dossier.quotes.length === 0) return null;
              return (
                <View key={key} style={styles.section}>
                  <Text style={[styles.sectionLabel, { color: p.accent }]}>书里说过的话</Text>
                  <View style={[styles.quotes, { borderLeftColor: p.outline }]}>
                    {dossier.quotes.map((q, i) => (
                      <Text key={i} selectable style={[styles.quote, { color: dialogueColor(rs.theme), fontFamily: rs.paragraph.fontFamily }]}>
                        “{q}”
                      </Text>
                    ))}
                  </View>
                </View>
              );
            }
            const text = dossier.sections[key];
            if (!text) return null;
            return (
              <View key={key} style={styles.section}>
                <Text style={[styles.sectionLabel, { color: p.accent }]}>{key}</Text>
                {text
                  .split(/\n+/)
                  .map((s) => s.trim())
                  .filter(Boolean)
                  .map((para, i) => (
                    <Text key={i} selectable style={bodyStyle}>
                      {para}
                    </Text>
                  ))}
              </View>
            );
          })}
        </ScrollView>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  loading: { paddingHorizontal: GUTTER, paddingTop: space.xxl },
  state: { flex: 1, justifyContent: 'center', paddingBottom: 120 },
  content: { paddingHorizontal: GUTTER, paddingTop: space.md, paddingBottom: insets.bottom + space.xxl },

  head: { flexDirection: 'row', alignItems: 'center', gap: space.lg },
  headText: { flex: 1, minWidth: 0 },
  name: { ...type.display },
  focus: { ...type.footnote, marginTop: 2 },
  source: { ...type.footnote, lineHeight: 19, marginTop: space.lg, paddingBottom: space.lg, borderBottomWidth: StyleSheet.hairlineWidth },

  section: { marginTop: space.xxl },
  sectionLabel: { ...type.eyebrow, marginBottom: 10 },
  body: { fontSize: 15.5, lineHeight: 27, marginBottom: 6 },
  quotes: { borderLeftWidth: 2, paddingLeft: 14, gap: 8 },
  quote: { fontSize: 15.5, lineHeight: 26 },
});
