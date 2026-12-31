/** 图鉴顶部状态条：整理中 / 没整理完 / 出错 / 版本不一致，已有内容始终可见。 */
import { useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';

import { PRO_FALLBACK_LIMIT } from '../lib/ai/blockedFallback';
import type { Theme } from '../lib/settings/styles';

export const CODEX_ERROR_COLOR = '#d9534f';

/** 整理中的说明：开始了就一直整理，只有按「停止」才停。 */
export const CODEX_BUSY_HINT = '离开这本书也接着整理，要停按「停止」。切到别的 App 或锁屏会暂停，回来自动接着整理。';

export interface CodexStatusBarProps {
  theme: Theme;
  busy: boolean;
  progress: {
    done: number;
    total: number;
    phase?: 'summarize' | 'extract' | 'polish';
    /** 按章数的进度，从已存档的位置数起（润色阶段没有）。ratio = 进度条用的总进度（梳理和整理交替做，只增不减）。 */
    chapters?: { done: number; total: number; ratio?: number };
  } | null;
  error: string | null;
  complete: boolean;
  hasReadChapters: boolean;
  pendingChapters: number;
  currentChapterLabel: string;
  versionMismatch: boolean;
  /** 抽取时没整理全的章（标题）。不传 = 没有。 */
  missedChapters?: string[];
  /**
   * 挡章兜底：skipped = 小结没做出来的章（标题）；proCount / proUsd = 换 DeepSeek Pro 做成了几章、大约多花多少；
   * capHit = 换 Pro 的次数到过上限。不传 = 没有。
   */
  fallbackNote?: { skipped: string[]; proCount: number; proUsd: number; capHit?: boolean };
  /** 图鉴还是空的：页面中间已经有「开始整理」，这里就不再摆一个做同一件事的按钮。 */
  suppressCompletePrompt?: boolean;
  onComplete: () => void;
  onRebuild: () => void;
  onCancel: () => void;
}

export function CodexStatusBar(p: CodexStatusBarProps) {
  const { theme, busy, progress, error, complete, hasReadChapters, pendingChapters, currentChapterLabel, versionMismatch } = p;
  const [confirmingRebuild, setConfirmingRebuild] = useState(false);

  const verb =
    progress?.phase === 'polish' ? '正在润色人物简介' : progress?.phase === 'summarize' ? '正在梳理已读章节' : '正在整理人物和设定';
  // 有按章数的进度就用它：「已整理 x / 共 y 章」，x 从已经存好的位置数起，不是每次从 0。
  const ch = progress?.phase !== 'polish' && progress?.chapters && progress.chapters.total > 0 ? progress.chapters : null;
  const counted = progress?.phase === 'summarize' ? '已梳理' : '已整理';
  const progressText = !progress
    ? `${verb}…`
    : ch
      ? `${verb} · ${counted} ${ch.done} / 共 ${ch.total} 章`
      : `${verb} ${progress.done}/${progress.total}…`;
  const ratio = ch
    ? Math.min(1, Math.max(0, ch.ratio ?? ch.done / ch.total))
    : progress && progress.total > 0
      ? Math.min(1, Math.max(0, progress.done / progress.total))
      : null;
  const showComplete = !complete && !busy && !error && hasReadChapters && !p.suppressCompletePrompt;
  const missed = p.missedChapters ?? [];
  const MISSED_SHOWN = 3;
  const missedText =
    missed.length > 0
      ? `有 ${missed.length} 章的人物和设定没整理全：${missed.slice(0, MISSED_SHOWN).join('、')}${missed.length > MISSED_SHOWN ? ' 等' : ''}。重建图鉴会再试一次（消耗 API）。`
      : null;
  // 挡章兜底：只说「没整理出来」，不说原因——有的是被审核挡的，有的本来就没有剧情（上架通知、卷末感言）。
  const note = p.fallbackNote;
  const skipped = note?.skipped ?? [];
  const skippedText =
    skipped.length > 0
      ? `有 ${skipped.length} 章没整理出来：${skipped.slice(0, MISSED_SHOWN).join('、')}${skipped.length > MISSED_SHOWN ? ' 等' : ''}。` +
        (note?.capHit ? `换用 DeepSeek Pro 的次数到了上限（${PRO_FALLBACK_LIMIT} 次），后面的没再换。` : '') +
        '重建图鉴会再试一次（消耗 API）。'
      : null;
  // 都做出来了、只是有的章换了 Pro：说一声多花了多少，不带重建按钮。
  const proText =
    !skippedText && note && note.proCount > 0
      ? `有 ${note.proCount} 章换用 DeepSeek Pro 整理，多花${note.proUsd < 0.01 ? '不到 $0.01' : `约 $${note.proUsd.toFixed(2)}`}。`
      : null;

  return (
    <View style={styles.wrap}>
      {busy && (
        <View testID="codex-busy" style={[styles.box, { borderColor: theme.border }]}>
          <View style={[styles.track, { backgroundColor: theme.border }]}>
            <View
              testID="codex-progress-fill"
              style={{
                width: ratio !== null ? `${Math.round(ratio * 100)}%` : '35%',
                height: '100%',
                backgroundColor: theme.accent,
                opacity: ratio !== null ? 1 : 0.6,
              }}
            />
          </View>
          <View style={styles.row}>
            <View style={styles.flexText}>
              <Text testID="codex-progress" style={[styles.main, { color: theme.text }]}>
                {progressText}
              </Text>
              <Text testID="codex-busy-hint" style={[styles.sub, { color: theme.subtle }]}>
                {CODEX_BUSY_HINT}
              </Text>
            </View>
            <Pressable testID="codex-cancel" onPress={p.onCancel} hitSlop={8} style={({ pressed }) => [styles.textBtn, { opacity: pressed ? 0.6 : 1 }]}>
              <Text style={[styles.textBtnLabel, { color: theme.subtle }]}>停止</Text>
            </Pressable>
          </View>
        </View>
      )}

      {error && (
        <View style={[styles.box, { borderColor: CODEX_ERROR_COLOR }]}>
          <View style={styles.row}>
            <Text testID="codex-error" style={[styles.flexText, styles.main, { color: CODEX_ERROR_COLOR }]}>{error}</Text>
            {!busy && (
              <Pressable testID="codex-retry" onPress={p.onComplete} hitSlop={8} style={({ pressed }) => [styles.pill, { borderColor: CODEX_ERROR_COLOR, opacity: pressed ? 0.6 : 1 }]}>
                <Text style={[styles.pillLabel, { color: CODEX_ERROR_COLOR }]}>重试</Text>
              </Pressable>
            )}
          </View>
        </View>
      )}

      {showComplete && (
        <View style={[styles.box, { borderColor: theme.border }]}>
          <Text style={[styles.sub, { color: theme.subtle, marginBottom: 12 }]}>
            {pendingChapters > 0 ? `还有 ${pendingChapters} 章已读内容没整理` : '还有已读内容没整理'}
          </Text>
          <Pressable testID="codex-complete" onPress={p.onComplete} style={({ pressed }) => [styles.pill, styles.pillWide, { borderColor: theme.accent, opacity: pressed ? 0.6 : 1 }]}>
            <Text style={[styles.pillLabel, { color: theme.accent }]}>整理到当前进度（{currentChapterLabel}）</Text>
          </Pressable>
        </View>
      )}

      {proText && !busy && (
        <View style={styles.rebuildWrap}>
          <Text testID="codex-pro-note" style={[styles.sub, { color: theme.subtle }]}>
            {proText}
          </Text>
        </View>
      )}

      {(versionMismatch || missedText || skippedText) && !busy && (
        <View style={styles.rebuildWrap}>
          {versionMismatch && (
            <Text testID="codex-version-hint" style={[styles.sub, { color: theme.subtle }]}>
              图鉴是用旧的模型/提示词整理的。重建会把已读章节重新梳理、重新整理一遍（消耗 API，几百章的长篇约十来分钟）。
            </Text>
          )}
          {missedText && (
            <Text testID="codex-missed" style={[styles.sub, { color: theme.subtle }]}>
              {missedText}
            </Text>
          )}
          {skippedText && (
            <Text testID="codex-skipped" style={[styles.sub, { color: theme.subtle }]}>
              {skippedText}
            </Text>
          )}
          {confirmingRebuild ? (
            <View style={styles.row}>
              <Pressable
                testID="codex-rebuild-confirm"
                onPress={() => { setConfirmingRebuild(false); p.onRebuild(); }}
                style={({ pressed }) => [styles.pill, { borderColor: theme.accent, opacity: pressed ? 0.6 : 1 }]}
              >
                <Text style={[styles.pillLabel, { color: theme.accent }]}>确认重建</Text>
              </Pressable>
              <Pressable testID="codex-rebuild-cancel" onPress={() => setConfirmingRebuild(false)} style={({ pressed }) => [styles.textBtn, { opacity: pressed ? 0.6 : 1 }]}>
                <Text style={[styles.textBtnLabel, { color: theme.subtle }]}>算了</Text>
              </Pressable>
            </View>
          ) : (
            <Pressable testID="codex-rebuild" onPress={() => setConfirmingRebuild(true)} style={({ pressed }) => [styles.textBtn, { opacity: pressed ? 0.6 : 1 }]}>
              <Text style={[styles.textBtnLabel, { color: theme.subtle }]}>重建图鉴</Text>
            </Pressable>
          )}
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { gap: 8, marginBottom: 8 },
  box: { borderWidth: StyleSheet.hairlineWidth, borderRadius: 12, paddingVertical: 12, paddingHorizontal: 16 },
  track: { height: 3, borderRadius: 2, overflow: 'hidden', marginBottom: 12 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  flexText: { flex: 1, flexShrink: 1 },
  main: { fontSize: 13, lineHeight: 19 },
  sub: { fontSize: 13, lineHeight: 19 },
  textBtn: { minHeight: 44, minWidth: 44, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 6 },
  textBtnLabel: { fontSize: 13, lineHeight: 19, fontWeight: '600' },
  pill: { minHeight: 44, borderWidth: StyleSheet.hairlineWidth, borderRadius: 22, paddingHorizontal: 16, alignItems: 'center', justifyContent: 'center' },
  pillWide: { alignSelf: 'stretch' },
  pillLabel: { fontSize: 13, lineHeight: 19, fontWeight: '600' },
  rebuildWrap: { paddingHorizontal: 4 },
});
