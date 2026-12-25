/** 图鉴顶部状态条：整理中 / 没整理完 / 出错 / 版本不一致，已有内容始终可见。 */
import { useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';

import type { Theme } from '../lib/settings/styles';

export const CODEX_ERROR_COLOR = '#d9534f';

export interface CodexStatusBarProps {
  theme: Theme;
  busy: boolean;
  progress: { done: number; total: number; phase?: 'summarize' | 'extract' | 'polish' } | null;
  error: string | null;
  complete: boolean;
  hasReadChapters: boolean;
  pendingChapters: number;
  currentChapterLabel: string;
  versionMismatch: boolean;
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
  const ratio = progress && progress.total > 0 ? Math.min(1, Math.max(0, progress.done / progress.total)) : null;
  const showComplete = !complete && !busy && !error && hasReadChapters && !p.suppressCompletePrompt;

  return (
    <View style={styles.wrap}>
      {busy && (
        <View testID="codex-busy" style={[styles.box, { borderColor: theme.border }]}>
          <View style={[styles.track, { backgroundColor: theme.border }]}>
            <View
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
                {progress ? `${verb} ${progress.done}/${progress.total}…` : `${verb}…`}
              </Text>
              <Text style={[styles.sub, { color: theme.subtle }]}>可以先关掉继续看书，回来接着看</Text>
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

      {versionMismatch && !busy && (
        <View style={styles.rebuildWrap}>
          <Text style={[styles.sub, { color: theme.subtle }]}>
            图鉴是用旧的模型/提示词整理的，重建会重新整理全部已读内容（消耗 API）。
          </Text>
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
