/**
 * 入戏 · 首页：两张入口卡（对话 / 番外）+ 这本书的存档。
 *
 * 纯视图：存档列表由外面读好了传进来（null = 还在读）。打开这一页不发任何请求。
 */
import { Alert, ScrollView, StyleSheet, Text, View } from 'react-native';

import type { Theme } from '../../lib/settings/styles';
import type { RoleplayMode, SessionMeta } from '../../lib/roleplay/types';
import { formatWhen } from '../../lib/writer/format';
import { Icon, type IconName } from '../../writer/icons';
import { GUTTER, HIT, insets, radius, space, type } from '../../writer/theme';
import { IconButton, NavBar, Notice, SectionLabel, Skeleton, Tap, usePalette } from '../../writer/ui';
import { Avatar } from '../CodexAvatar';
import { ScopeLine } from './parts';

export const MODE_LABEL: Record<RoleplayMode, string> = { chat: '对话', story: '番外' };

const ENTRIES: { mode: RoleplayMode; icon: IconName; title: string; hint: string }[] = [
  { mode: 'chat', icon: 'chat', title: '对话', hint: '和 TA 面对面说话' },
  { mode: 'story', icon: 'quill', title: '番外', hint: '写一段书里没写的' },
];

export interface RoleplayHomeProps {
  chapterLabel: string;
  /** 阅读主题（头像字标用）。 */
  theme: Theme;
  /** 章名（存档行写明这场戏停在哪一章）。 */
  chapterTitle: (chapterIdx: number) => string;
  /** 这本书的存档；null = 还在读。 */
  sessions: SessionMeta[] | null;
  /** 点了但读不出来的那一档。 */
  brokenId: string | null;
  onNew: (mode: RoleplayMode) => void;
  onOpen: (meta: SessionMeta) => void;
  /** 读者已经在确认框里点了「删除」。 */
  onDelete: (meta: SessionMeta) => void;
  onClose: () => void;
  now?: () => number;
}

/** 删存档前问一句（首页的列表、存档页的「更多」共用这一句）。 */
export function confirmDelete(target: string, mode: RoleplayMode, onYes: () => void): void {
  Alert.alert('删除这一档？', `和${target}的这场${MODE_LABEL[mode]}会被删掉，找不回来。`, [
    { text: '不删', style: 'cancel' },
    { text: '删除', style: 'destructive', onPress: onYes },
  ]);
}

export function RoleplayHome({ chapterLabel, chapterTitle, theme, sessions, brokenId, onNew, onOpen, onDelete, onClose, now = Date.now }: RoleplayHomeProps) {
  const p = usePalette();
  return (
    <View style={styles.root} testID="rp-home">
      <NavBar
        title="入戏"
        meta={<ScopeLine lead="只用读过的内容" chapter={chapterLabel} testID="rp-scope" />}
        right={<IconButton icon="close" label="关闭" onPress={onClose} testID="rp-close" />}
      />
      <ScrollView style={styles.root} contentContainerStyle={styles.content} showsVerticalScrollIndicator={false}>
        <View style={styles.entries}>
          {ENTRIES.map((e) => (
            <Tap
              key={e.mode}
              onPress={() => onNew(e.mode)}
              testID={`rp-entry-${e.mode}`}
              accessibilityLabel={`${e.title}：${e.hint}`}
              style={[styles.entry, { backgroundColor: p.surface, borderColor: p.outline }]}
            >
              <View style={[styles.entryIcon, { backgroundColor: p.accentSoft }]}>
                <Icon name={e.icon} size={20} color={p.accent} />
              </View>
              <Text style={[styles.entryTitle, { color: p.heading }]}>{e.title}</Text>
              <Text style={[styles.entryHint, { color: p.muted }]}>{e.hint}</Text>
            </Tap>
          ))}
        </View>

        <SectionLabel style={styles.sectionLabel}>接着来</SectionLabel>

        {sessions === null && (
          <View testID="rp-sessions-loading">
            {[62, 48, 70].map((w, i) => (
              <View key={i} style={styles.row}>
                <Skeleton width={44} height={44} style={styles.skeletonAvatar} />
                <View style={styles.rowText}>
                  <Skeleton width={`${w}%`} height={14} />
                  <Skeleton width="88%" height={12} style={{ marginTop: 10 }} />
                </View>
              </View>
            ))}
          </View>
        )}

        {sessions !== null && sessions.length === 0 && (
          <View style={styles.empty} testID="rp-sessions-empty">
            <Text style={[styles.emptyTitle, { color: p.heading }]}>还没有存档</Text>
            <Text style={[styles.emptyHint, { color: p.muted }]}>从上面挑一种玩法开始。聊过、写过的都会留在这里，随时回来接着来。</Text>
          </View>
        )}

        {sessions !== null &&
          sessions.map((m, i) => (
            <View key={m.id}>
              <View style={[styles.row, i > 0 && { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: p.hair }]}>
                <Tap
                  onPress={() => onOpen(m)}
                  scale={1}
                  style={styles.rowMain}
                  testID={`rp-save-${m.id}`}
                  accessibilityLabel={`${MODE_LABEL[m.mode]}：${m.target}，你是${m.persona.name}，停在${chapterTitle(m.at.chapterIdx)}。接着来`}
                >
                  <Avatar name={m.target} theme={theme} size={44} />
                  <View style={styles.rowText}>
                    <View style={styles.rowHead}>
                      <Text style={[styles.rowTitle, { color: p.heading }]} numberOfLines={1}>
                        {m.target}
                        <Text style={[styles.rowPersona, { color: p.muted }]}>{` · 你是${m.persona.name}`}</Text>
                      </Text>
                      <View style={[styles.tag, { borderColor: p.outline }]}>
                        <Text style={[styles.tagText, { color: p.muted }]}>{MODE_LABEL[m.mode]}</Text>
                      </View>
                    </View>
                    <Text style={[styles.rowPreview, { color: p.muted }]} numberOfLines={1}>
                      {m.preview || '还没写出东西'}
                    </Text>
                    <Text style={[styles.rowWhen, { color: p.faint }]} numberOfLines={1}>
                      {[m.rounds > 0 ? `${m.rounds} ${m.mode === 'chat' ? '轮' : '段'}` : '', formatWhen(m.updatedAt, now())].filter(Boolean).join(' · ')}
                    </Text>
                    {/* 这场戏停在书里哪儿：章名单独一行，长了从尾巴省略，不挤掉轮数和时间 */}
                    <Text style={[styles.rowWhen, { color: p.faint }]} numberOfLines={1} testID={`rp-save-at-${m.id}`}>
                      {`停在 ${chapterTitle(m.at.chapterIdx)}`}
                    </Text>
                  </View>
                </Tap>
                <IconButton
                  icon="trash"
                  label={`删除和${m.target}的这一档`}
                  color={p.faint}
                  onPress={() => confirmDelete(m.target, m.mode, () => onDelete(m))}
                  testID={`rp-save-delete-${m.id}`}
                />
              </View>
              {brokenId === m.id && (
                <Notice
                  tone="error"
                  title="这一档读不出来了"
                  hint="存档文件可能坏了，没法接着来。留着也打不开，可以删掉它。"
                  action={{ label: '删掉这一档', onPress: () => confirmDelete(m.target, m.mode, () => onDelete(m)) }}
                  style={styles.broken}
                />
              )}
            </View>
          ))}
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  content: { paddingHorizontal: GUTTER, paddingTop: space.md, paddingBottom: insets.bottom + space.xxl },

  entries: { flexDirection: 'row', gap: space.md },
  entry: { flex: 1, borderRadius: radius.lg, borderWidth: 1, paddingHorizontal: space.lg, paddingTop: space.lg, paddingBottom: 18 },
  entryIcon: { width: 40, height: 40, borderRadius: 20, alignItems: 'center', justifyContent: 'center', marginBottom: 14 },
  entryTitle: { ...type.title },
  entryHint: { ...type.footnote, marginTop: 4 },

  sectionLabel: { marginTop: space.xxxl, marginBottom: space.xs },

  row: { flexDirection: 'row', alignItems: 'center', minHeight: 92 },
  rowMain: { flex: 1, minWidth: 0, flexDirection: 'row', alignItems: 'center', gap: space.md, paddingVertical: space.md, minHeight: HIT },
  rowText: { flex: 1, minWidth: 0 },
  rowHead: { flexDirection: 'row', alignItems: 'center', gap: space.sm },
  rowTitle: { fontSize: 15.5, lineHeight: 22, fontWeight: '600', flexShrink: 1 },
  rowPersona: { fontSize: 13.5, fontWeight: '400' },
  tag: { borderWidth: StyleSheet.hairlineWidth, borderRadius: 5, paddingHorizontal: 5, height: 18, justifyContent: 'center' },
  tagText: { fontSize: 11, lineHeight: 14, fontWeight: '500' },
  rowPreview: { ...type.footnote, marginTop: 3 },
  rowWhen: { ...type.caption, marginTop: 3 },
  skeletonAvatar: { borderRadius: 22, marginRight: space.md },

  empty: { paddingVertical: space.xxl },
  emptyTitle: { ...type.headline },
  emptyHint: { ...type.callout, lineHeight: 21, marginTop: 6 },

  broken: { marginBottom: space.md },
});
