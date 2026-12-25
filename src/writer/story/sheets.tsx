/**
 * 故事页的三个浮层：写一句话（自己写 / 顺着写 / 重写意见 / 换一批的方向）、目录、更多。
 */

import { useEffect, useState } from 'react';
import { FlatList, StyleSheet, Text, View } from 'react-native';

import { formatCharCount } from '../../lib/writer/format';
import { chapterContent, countChars } from '../../lib/writer/markdown';
import { SCENE_TYPE_LABELS } from '../../lib/writer/options';
import type { Chapter, SceneContinuity, SceneType } from '../../lib/writer/types';
import { GUTTER, space, type } from '../theme';
import { Button, Chip, Field, MenuRow, Sheet, Tap, ToggleRow, usePalette } from '../ui';
import { splitHeading } from './parts';

// ── 写一句话 ───────────────────────────────────────────────────────────────

export type ComposeMode = 'custom' | 'continue' | 'revise' | 'regen' | 'say';

export interface ComposeResult {
  text: string;
  sceneType?: SceneType;
  /** custom：continue / complete；continue（顺着写）：undefined 表示随它。 */
  continuity?: SceneContinuity;
}

const COPY: Record<ComposeMode, { title: string; lead: string; placeholder: string; submit: string; required: boolean }> = {
  custom: {
    title: '自己写一句',
    lead: '接下来发生什么，照你说的写。',
    placeholder: '比如：她没有回头，只把那封信留在了桌上。',
    submit: '写这一章',
    required: true,
  },
  continue: {
    title: '顺着写',
    lead: '不选卡，让故事顺着人物和眼前的场面自己往下走。想提醒它什么，可以写在下面。',
    placeholder: '想法和建议（可以不写）',
    submit: '写这一章',
    required: false,
  },
  revise: {
    title: '重写这一章',
    lead: '说说哪里不满意，它会照着改，改完再给你看。现在这一稿会留一份备份在电脑上。',
    placeholder: '比如：节奏再慢一点，结尾别急着收。',
    submit: '照这个意思重写',
    required: false,
  },
  say: {
    title: '自己写一句',
    lead: '不点选项，直接告诉它接下来怎么写。',
    placeholder: '比如：选 2，不过让她先开口。',
    submit: '发出去',
    required: true,
  },
  regen: {
    title: '换一批行动卡',
    lead: '想往哪个方向走，可以提一句；不写就是单纯换一批。可能要等一两分钟。',
    placeholder: '比如：想看她先服软',
    submit: '换一批',
    required: false,
  },
};

interface ComposeSheetProps {
  mode: ComposeMode | null;
  initialText?: string;
  onClose: () => void;
  onSubmit: (mode: ComposeMode, result: ComposeResult) => void;
}

export function ComposeSheet({ mode, initialText, onClose, onSubmit }: ComposeSheetProps) {
  const p = usePalette();
  // 关闭动画期间还要显示内容，所以记住最后一次的模式
  const [shown, setShown] = useState<ComposeMode>('custom');
  const [text, setText] = useState('');
  const [sceneType, setSceneType] = useState<SceneType | undefined>(undefined);
  const [allowEnd, setAllowEnd] = useState(false);
  const [flow, setFlow] = useState<'free' | 'continue' | 'complete'>('free');

  useEffect(() => {
    if (!mode) return;
    setShown(mode);
    setText(initialText ?? '');
    setSceneType(undefined);
    setAllowEnd(false);
    setFlow('free');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode]);

  const copy = COPY[shown];
  const canSubmit = !copy.required || text.trim().length > 0;
  const submit = () => {
    if (!canSubmit) return;
    onSubmit(shown, {
      text: text.trim(),
      sceneType,
      continuity: shown === 'custom' ? (allowEnd ? 'complete' : 'continue') : shown === 'continue' ? (flow === 'free' ? undefined : flow) : undefined,
    });
  };

  return (
    <Sheet visible={mode !== null} onClose={onClose} title={copy.title} testID="compose-sheet">
      <Text style={[styles.lead, { color: p.muted }]}>{copy.lead}</Text>
      <Field value={text} onChangeText={setText} multiline minLines={shown === 'custom' ? 4 : 3} placeholder={copy.placeholder} maxLength={2000} autoFocus={shown === 'custom' || shown === 'say'} testID="compose-input" />
      {shown === 'custom' && (
        <>
          <View style={styles.chipRow}>
            {(Object.keys(SCENE_TYPE_LABELS) as SceneType[]).map((t) => (
              <Chip key={t} label={SCENE_TYPE_LABELS[t]} selected={sceneType === t} onPress={() => setSceneType(sceneType === t ? undefined : t)} />
            ))}
          </View>
          <View style={styles.toggle}>
            <ToggleRow label="这一章可以把这场戏收尾" hint="不开的话只往前推进，不写到事后" value={allowEnd} onChange={setAllowEnd} />
          </View>
        </>
      )}
      {shown === 'continue' && (
        <View style={styles.chipRow}>
          <Chip label="随它" selected={flow === 'free'} onPress={() => setFlow('free')} />
          <Chip label="继续推进" selected={flow === 'continue'} onPress={() => setFlow('continue')} />
          <Chip label="可以收尾" selected={flow === 'complete'} onPress={() => setFlow('complete')} />
        </View>
      )}
      <Button label={copy.submit} onPress={submit} disabled={!canSubmit} style={styles.submit} testID="compose-submit" />
    </Sheet>
  );
}

// ── 目录 ───────────────────────────────────────────────────────────────────

interface TocSheetProps {
  visible: boolean;
  chapters: Chapter[];
  /** 正在读的那一章的章号。 */
  currentNumber: number | null;
  /** 还没进列表的那一章（正在写 / 待确认）。 */
  draftLabel?: string;
  onSelect: (index: number) => void;
  onSelectDraft?: () => void;
  onClose: () => void;
}

export function TocSheet({ visible, chapters, currentNumber, draftLabel, onSelect, onSelectDraft, onClose }: TocSheetProps) {
  const p = usePalette();
  const total = chapters.reduce((n, c) => n + countChars(c.body), 0);
  return (
    <Sheet visible={visible} onClose={onClose} title="目录" flush testID="toc-sheet">
      <Text style={[styles.tocMeta, { color: p.muted }]}>
        共 {chapters.length} 章 · {formatCharCount(total)}
      </Text>
      <FlatList
        data={chapters}
        keyExtractor={(c) => String(c.number)}
        style={styles.tocList}
        initialNumToRender={16}
        renderItem={({ item, index }) => {
          const { eyebrow, lines } = splitHeading(chapterContent(item.body, item.title).heading, item.number);
          const current = item.number === currentNumber;
          return (
            <Tap onPress={() => onSelect(index)} scale={1} style={[styles.tocRow, { borderBottomColor: p.hair }]} testID={`toc-${index}`}>
              <Text style={[styles.tocNum, { color: current ? p.accent : p.faint }]}>{String(item.number).padStart(2, '0')}</Text>
              <View style={styles.tocText}>
                <Text style={[styles.tocTitle, { color: current ? p.accent : p.text }]} numberOfLines={1}>
                  {lines.join('，') || eyebrow}
                </Text>
                <Text style={[styles.tocSub, { color: p.muted }]}>{formatCharCount(countChars(item.body))}</Text>
              </View>
              {current && <Text style={[styles.tocHere, { color: p.accent }]}>在读</Text>}
            </Tap>
          );
        }}
        ListFooterComponent={
          draftLabel ? (
            <Tap onPress={onSelectDraft} scale={1} style={[styles.tocRow, { borderBottomColor: 'transparent' }]} testID="toc-draft">
              <Text style={[styles.tocNum, { color: p.faint }]}>··</Text>
              <View style={styles.tocText}>
                <Text style={[styles.tocTitle, { color: p.text }]}>{draftLabel}</Text>
              </View>
            </Tap>
          ) : null
        }
      />
    </Sheet>
  );
}

// ── 更多 ───────────────────────────────────────────────────────────────────

interface MoreSheetProps {
  visible: boolean;
  running: boolean;
  onClose: () => void;
  onTypography: () => void;
  onRefresh: () => void;
  onAbandon: () => void;
  onConnection: () => void;
}

export function MoreSheet({ visible, running, onClose, onTypography, onRefresh, onAbandon, onConnection }: MoreSheetProps) {
  return (
    <Sheet visible={visible} onClose={onClose} flush testID="more-sheet">
      <View style={styles.menu}>
        <MenuRow icon="type" label="排版" hint="字体、字号、行距、主题，和看书是同一套" onPress={onTypography} testID="more-typography" />
        <MenuRow icon="refresh" label="刷新" hint="重新向电脑问一次现在的进度" onPress={onRefresh} testID="more-refresh" />
        <MenuRow icon="link" label="连接设置" onPress={onConnection} testID="more-connection" />
        {running && <MenuRow icon="close" label="放弃这次生成" hint="不再等它，回到上一批行动卡" onPress={onAbandon} danger testID="more-abandon" />}
      </View>
    </Sheet>
  );
}

const styles = StyleSheet.create({
  lead: { ...type.callout, lineHeight: 21, marginBottom: space.lg },
  chipRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 12 },
  toggle: { marginTop: 10 },
  submit: { marginTop: space.lg, marginBottom: space.sm },

  tocMeta: { ...type.footnote, paddingHorizontal: GUTTER, marginBottom: space.sm },
  tocList: { flexGrow: 0 },
  tocRow: { flexDirection: 'row', alignItems: 'center', gap: 14, minHeight: 58, paddingHorizontal: GUTTER, borderBottomWidth: StyleSheet.hairlineWidth },
  tocNum: { fontSize: 13, fontVariant: ['tabular-nums'], letterSpacing: 1, width: 22 },
  tocText: { flex: 1, minWidth: 0 },
  tocTitle: { fontSize: 15, lineHeight: 21, fontWeight: '500' },
  tocSub: { fontSize: 12, marginTop: 2 },
  tocHere: { fontSize: 12, fontWeight: '600' },

  menu: { paddingTop: space.xs },
});
