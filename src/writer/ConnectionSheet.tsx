/**
 * 「连接写作电脑」浮层：管理后端地址（可以存几条：家里的局域网地址、外面的隧道地址），
 * 每条地址实时显示通不通、多快。
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, ScrollView, StyleSheet, Text, View } from 'react-native';

import {
  MAX_SERVERS,
  defaultServerLabel,
  displayHost,
  isPrivateUrl,
  newServerId,
  normalizeServerUrl,
  type WriterServer,
} from '../lib/writer/config';
import { describeError, toWriterError } from '../lib/writer/errors';
import { Icon } from './icons';
import { radius, space, type } from './theme';
import { Button, Field, Sheet, Tap, usePalette } from './ui';
import { useWriter } from './WriterContext';

type Probe = { state: 'checking' } | { state: 'ok'; ms: number } | { state: 'fail'; reason: string };

interface ConnectionSheetProps {
  visible: boolean;
  onClose: () => void;
}

export function ConnectionSheet({ visible, onClose }: ConnectionSheetProps) {
  const p = usePalette();
  const { config, setConfig, client, check } = useWriter();
  const [draft, setDraft] = useState('');
  const [draftError, setDraftError] = useState<string | null>(null);
  const [probes, setProbes] = useState<Record<string, Probe>>({});
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  const probe = useCallback(
    async (server: WriterServer) => {
      setProbes((m) => ({ ...m, [server.id]: { state: 'checking' } }));
      let result: Probe;
      try {
        result = { state: 'ok', ms: await client.probe(server.url) };
      } catch (e) {
        result = { state: 'fail', reason: describeError(toWriterError(e)).title };
      }
      if (alive.current) setProbes((m) => ({ ...m, [server.id]: result }));
    },
    [client],
  );

  // 打开时把每条地址探一遍
  useEffect(() => {
    if (!visible) return;
    setDraftError(null);
    for (const s of config.servers) void probe(s);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visible]);

  const add = () => {
    const r = normalizeServerUrl(draft);
    if (!r.ok) {
      setDraftError(r.reason);
      return;
    }
    if (config.servers.some((s) => s.url === r.url)) {
      setDraftError('这条地址已经在列表里了');
      return;
    }
    const server: WriterServer = { id: newServerId(), label: defaultServerLabel(r.url), url: r.url };
    setConfig({ ...config, servers: [...config.servers, server] });
    setDraft('');
    setDraftError(null);
    void probe(server).then(() => check());
  };

  const remove = (id: string) => {
    setConfig({ ...config, servers: config.servers.filter((s) => s.id !== id), lastGoodId: config.lastGoodId === id ? null : config.lastGoodId });
    void check();
  };

  const full = config.servers.length >= MAX_SERVERS;
  const hasPublic = config.servers.some((s) => !isPrivateUrl(s.url));

  return (
    <Sheet visible={visible} onClose={onClose} title="连接写作电脑" testID="connection-sheet">
      <ScrollView keyboardShouldPersistTaps="handled" showsVerticalScrollIndicator={false} bounces={false}>
        <Text style={[styles.lead, { color: p.muted }]}>
          写小说的服务跑在家里的电脑上。在家填局域网地址，出门填隧道地址；两条都留着，会自动走通的那条。
        </Text>

        {config.servers.length > 0 && (
          <View style={[styles.list, { backgroundColor: p.surface, borderColor: p.hair }]}>
            {config.servers.map((s, i) => {
              const pr = probes[s.id];
              return (
                <View key={s.id} style={[styles.row, i > 0 && { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: p.hair }]}>
                  <View style={styles.rowStatus}>
                    {!pr || pr.state === 'checking' ? (
                      <ActivityIndicator size="small" color={p.faint} />
                    ) : (
                      <View style={[styles.dot, { backgroundColor: pr.state === 'ok' ? p.accent : p.danger }]} />
                    )}
                  </View>
                  <View style={styles.rowText}>
                    <Text style={[styles.rowHost, { color: p.text }]} numberOfLines={1} ellipsizeMode="middle">
                      {displayHost(s.url)}
                    </Text>
                    <Text style={[styles.rowMeta, { color: pr?.state === 'fail' ? p.danger : p.muted }]} numberOfLines={1}>
                      {s.label || defaultServerLabel(s.url)}
                      {pr?.state === 'ok' ? ` · 通了${pr.ms >= 1 ? `，${Math.round(pr.ms)} 毫秒` : ''}` :pr?.state === 'fail' ? ` · ${pr.reason}` : ' · 正在试…'}
                    </Text>
                  </View>
                  <Tap onPress={() => remove(s.id)} accessibilityLabel={`删除地址 ${displayHost(s.url)}`} style={styles.rowRemove} scale={0.9} testID={`remove-${i}`}>
                    <Icon name="close" size={16} color={p.faint} />
                  </Tap>
                </View>
              );
            })}
          </View>
        )}

        {!full && (
          <View style={styles.addBlock}>
            <View style={styles.addRow}>
              <Field
                testID="server-input"
                value={draft}
                onChangeText={(t) => {
                  setDraft(t);
                  if (draftError) setDraftError(null);
                }}
                placeholder={config.servers.length === 0 ? '例如 192.168.1.10:3000' : '再加一条地址'}
                autoCapitalize="none"
                autoCorrect={false}
                keyboardType="url"
                returnKeyType="done"
                onSubmitEditing={add}
                invalid={!!draftError}
                style={styles.addField}
              />
              <Button label="添加" onPress={add} size="md" disabled={!draft.trim()} style={styles.addButton} testID="server-add" />
            </View>
            {!!draftError && <Text style={[styles.error, { color: p.danger }]}>{draftError}</Text>}
          </View>
        )}

        {config.servers.length > 0 && (
          <Button
            label="重新检测"
            icon="refresh"
            kind="secondary"
            size="md"
            style={styles.recheck}
            onPress={() => {
              for (const s of config.servers) void probe(s);
              void check();
            }}
          />
        )}

        <Text style={[styles.footnote, { color: p.faint }]}>
          {hasPublic
            ? '隧道地址没有密码，谁拿到都能打开你的写作服务。不用的时候把隧道关掉，地址别发给别人。'
            : '电脑要开着，并且 ai-writer 在运行（默认端口 3000）。'}
        </Text>
      </ScrollView>
    </Sheet>
  );
}

const styles = StyleSheet.create({
  lead: { ...type.callout, marginBottom: space.lg },
  list: { borderRadius: radius.md, borderWidth: StyleSheet.hairlineWidth, marginBottom: space.md, overflow: 'hidden' },
  row: { flexDirection: 'row', alignItems: 'center', minHeight: 60, paddingLeft: space.md },
  rowStatus: { width: 24, alignItems: 'center' },
  dot: { width: 8, height: 8, borderRadius: 4 },
  rowText: { flex: 1, minWidth: 0, marginLeft: space.sm, paddingVertical: space.sm },
  rowHost: { fontSize: 15, lineHeight: 20, fontWeight: '500', fontVariant: ['tabular-nums'] },
  rowMeta: { ...type.caption, marginTop: 2 },
  rowRemove: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  addBlock: { marginBottom: space.md },
  addRow: { flexDirection: 'row', gap: space.sm, alignItems: 'center' },
  addField: { flex: 1 },
  addButton: { minHeight: 48 },
  error: { ...type.footnote, marginTop: 6, marginLeft: 2 },
  recheck: { alignSelf: 'flex-start', marginBottom: space.md },
  footnote: { ...type.caption, lineHeight: 18, marginTop: space.xs, marginBottom: space.sm },
});
