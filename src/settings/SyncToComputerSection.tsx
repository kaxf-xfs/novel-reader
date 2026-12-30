/**
 * 设置页里的「同步到电脑」一节：一个按钮 + 一句最近同步的情况。
 *
 * 平时是自动推的（回到前台、数据变了），这里是手动入口，也是看「到底推上没有」的地方。
 * 没接同步（没有 Provider）时整节不画。
 */

import { useEffect, useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from 'react-native';

import { formatRelativeTime } from '../lib/library/time';
import type { SyncStatus } from '../lib/sync/syncManager';
import type { Theme } from '../lib/settings/styles';
import { useReaderSync } from './ReaderSyncContext';

export function formatBytes(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

/** 最近同步的情况，一两句人话。 */
export function syncStatusText(status: SyncStatus, now: number = Date.now()): { line: string; failed: boolean } {
  const okPart =
    status.lastSuccessAt !== null
      ? [
          `${formatRelativeTime(status.lastSuccessAt, now)}同步成功`,
          status.lastBytes !== null ? formatBytes(status.lastBytes) : '',
          status.lastVia === 'lan' ? '走家里局域网' : status.lastVia === 'tunnel' ? '走隧道' : '',
        ]
          .filter(Boolean)
          .join(' · ')
      : '';
  // 正在推：按钮上已经写着「正在同步…」，这一行说上一次的情况
  if (status.syncing) return { line: okPart ? `上一次：${okPart}` : '正在把数据推到电脑，数据多的话要等一会儿。', failed: false };
  if (status.lastError) {
    const when = status.lastAttemptAt !== null ? `（${formatRelativeTime(status.lastAttemptAt, now)}）` : '';
    const tail = status.lastSuccessAt !== null ? `上次成功：${formatRelativeTime(status.lastSuccessAt, now)}。` : '';
    return { line: `没同步上：${status.lastError}${when}。稍后会自动再试。${tail}`, failed: true };
  }
  if (okPart) return { line: okPart, failed: false };
  return { line: '还没同步过。连得上电脑时会自动同步。', failed: false };
}

export function SyncToComputerSection({ theme }: { theme: Theme }) {
  const sync = useReaderSync();
  // 「3 分钟前」要跟着时间走
  const [, tick] = useState(0);
  useEffect(() => {
    if (!sync) return undefined;
    const id = setInterval(() => tick((n) => n + 1), 30_000);
    return () => clearInterval(id);
  }, [sync]);

  if (!sync) return null;
  const { status, syncNow } = sync;
  const text = syncStatusText(status);

  return (
    <View testID="sync-section" style={[styles.section, { borderTopColor: theme.border }]}>
      <Text style={[styles.heading, { color: theme.subtle }]}>数据同步</Text>
      <Text style={[styles.note, { color: theme.subtle }]}>
        阅读进度、书签、图鉴、小结、问书和入戏记录会自动推到家里的电脑（不含书的正文和 API Key）。
      </Text>
      <View style={styles.row}>
        <Pressable
          testID="sync-now"
          accessibilityRole="button"
          accessibilityState={{ disabled: status.syncing, busy: status.syncing }}
          disabled={status.syncing}
          onPress={() => {
            void syncNow();
          }}
          style={({ pressed }) => [styles.button, { borderColor: theme.accent }, (pressed || status.syncing) && styles.pressed]}
        >
          <Text style={[styles.buttonText, { color: theme.accent }]}>{status.syncing ? '正在同步…' : '同步到电脑'}</Text>
        </Pressable>
        {status.syncing && <ActivityIndicator size="small" color={theme.subtle} />}
      </View>
      <Text testID="sync-status" style={[styles.status, { color: text.failed ? theme.text : theme.subtle }]}>
        {text.line}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  section: { marginTop: 24, paddingTop: 4, borderTopWidth: StyleSheet.hairlineWidth },
  heading: { fontSize: 12.5, fontWeight: '600', marginTop: 12, marginBottom: 6 },
  note: { fontSize: 12, lineHeight: 18 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 12, marginTop: 12 },
  button: { borderWidth: 1, borderRadius: 10, paddingHorizontal: 16, paddingVertical: 9, minHeight: 40, justifyContent: 'center' },
  buttonText: { fontSize: 14.5, fontWeight: '600' },
  pressed: { opacity: 0.55 },
  status: { fontSize: 12, lineHeight: 18, marginTop: 10 },
});
