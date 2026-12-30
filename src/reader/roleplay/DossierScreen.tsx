/**
 * 入戏 · 人物小传页：让读者看到这个人是怎么被「立」起来的。
 *
 * 只读本机存着的小传：这一档钉着哪一份就看哪一份；还没钉（没说过话）就按这场戏的时间点取，
 * 和写的时候同一个门（pickDossier）。打开这一页不发请求；还没立过就说明什么时候会立。
 *
 * 底部「重立小传」是读者自己点的：提示词升级之后，老存档还停在旧小传上，点它按同一个时间点重立一份。
 */
import { useEffect, useState } from 'react';
import { Alert, ScrollView, StyleSheet, Text, View } from 'react-native';

import type { ChapterRecord } from '../../lib/import/repository';
import { DOSSIER_PROMPT_VERSION, DOSSIER_SECTIONS, pickDossier, type Dossier } from '../../lib/roleplay/dossier';
import type { ReadPos } from '../../lib/roleplay/position';
import type { RoleplayStore } from '../../lib/roleplay/store';
import type { ReaderStyles } from '../../lib/settings/styles';
import { dialogueColor } from '../../lib/typeset/palette';
import { GUTTER, insets, space, type } from '../../writer/theme';
import { Button, NavBar, Skeleton, StateView, usePalette } from '../../writer/ui';
import { Avatar } from '../CodexAvatar';
import { chapterTitleAt } from './stageText';

interface DossierScreenProps {
  store: RoleplayStore;
  bookId: string;
  chapters: ChapterRecord[];
  /** 对方的名字。 */
  target: string;
  /** 立传时侧重写了和谁的关系：读者代入的是书里的人就是他的名字，否则为空。 */
  focus: string;
  /** 这场戏的时间点。 */
  at: ReadPos;
  /** 这一档钉着的那份小传（编号）；还没钉就不传。 */
  pinnedId?: string;
  rs: ReaderStyles;
  /** 眼下正在给这个人立传。 */
  building?: boolean;
  /** 读者确认了要重立（不传就不出按钮）。 */
  onRebuild?: () => void;
  /** 正在写别的，这会儿不能重立。 */
  rebuildDisabled?: boolean;
  onBack: () => void;
  /** 截图预览用：直接给一份小传，不读存档。 */
  preset?: Dossier | null;
}

export function DossierScreen({ store, bookId, chapters, target, focus, at, pinnedId, rs, building, onRebuild, rebuildDisabled, onBack, preset }: DossierScreenProps) {
  const p = usePalette();
  // undefined = 还在读；null = 没立过
  const [dossier, setDossier] = useState<Dossier | null | undefined>(preset);
  const [scrolled, setScrolled] = useState(false);
  useEffect(() => {
    if (preset !== undefined) return;
    let alive = true;
    void (async () => {
      let found = pinnedId ? await store.loadDossier(bookId, pinnedId) : null;
      if (!found || found.name !== target) {
        const meta = pickDossier(await store.listDossiers(bookId), target, focus, at);
        found = meta ? await store.loadDossier(bookId, meta.id) : null;
      }
      if (alive) setDossier(found);
    })();
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [store, bookId, target, focus, building, pinnedId, at.chapterIdx, at.blockIdx]);

  const bodyStyle = [styles.body, { color: p.text, fontFamily: rs.paragraph.fontFamily }];
  const atChapter = dossier ? chapters[dossier.at.chapterIdx]?.title ?? '' : '';
  const outdated = !!dossier && dossier.promptVersion !== DOSSIER_PROMPT_VERSION;

  const confirmRebuild = () => {
    if (!onRebuild) return;
    Alert.alert(
      dossier ? `重立${target}的小传？` : `现在给${target}立小传？`,
      `会按这场戏的时间点（${chapterTitleAt(chapters, at.chapterIdx)}）翻一遍那时读过的章节，${focus ? `${target}和${focus}各立一份` : '立一份'}，大约一分钟，花一次立传的钱。` +
        (dossier ? '立好之后这一档就用新的，原来那份不再用。' : ''),
      [
        { text: '不了', style: 'cancel' },
        { text: dossier ? '重立' : '立', onPress: onRebuild },
      ],
    );
  };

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
          contentContainerStyle={[styles.content, !onRebuild && styles.contentNoFooter]}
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
            {outdated ? '这一份是用早先的办法立的，重立一份会更准。' : ''}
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

      {/* 重立放在底部（拇指够得着）；还在读、正在立的时候也留着位置，按钮转圈 */}
      {!!onRebuild && dossier !== undefined && (
        <View style={[styles.footer, { backgroundColor: p.bg, borderTopColor: p.hair }]}>
          <Text style={[styles.footerHint, { color: p.muted }]} testID="rp-dossier-rebuild-hint">
            {building
              ? '正在立，大约一分钟。可以先回去，立好了这里会换成新的。'
              : rebuildDisabled
                ? '正在写，写完再来重立。'
                : dossier
                  ? '觉得不像 TA，或者这一份立得早了，可以按同一个时间点重立一份。'
                  : '不想等到开口时再立，可以现在就立。'}
          </Text>
          <Button
            label={dossier ? '重立小传' : '现在就立'}
            kind="secondary"
            icon="refresh"
            loading={!!building}
            disabled={!!rebuildDisabled && !building}
            onPress={confirmRebuild}
            testID="rp-dossier-rebuild"
          />
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  loading: { paddingHorizontal: GUTTER, paddingTop: space.xxl },
  state: { flex: 1, justifyContent: 'center', paddingBottom: 120 },
  content: { paddingHorizontal: GUTTER, paddingTop: space.md, paddingBottom: space.xxl },
  contentNoFooter: { paddingBottom: insets.bottom + space.xxl },
  footer: { paddingHorizontal: GUTTER, paddingTop: space.md, paddingBottom: insets.bottom, borderTopWidth: StyleSheet.hairlineWidth },
  footerHint: { ...type.caption, lineHeight: 17, marginBottom: 10, textAlign: 'center' },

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
