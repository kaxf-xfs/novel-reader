/** 增量 5: AI 配置弹窗——baseUrl / key（保密）/ model / 启用 / 测试连接，本地保存 + 同意说明。 */
import { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Animated, KeyboardAvoidingView, Modal, Platform, Pressable, ScrollView, StyleSheet, Switch, Text, TextInput, View } from 'react-native';
import { EdgeBackSwipe } from '../components/EdgeBackSwipe';
import { useSheetDrag } from '../components/useSheetDrag';
import { hexToRgba } from '../lib/reader/search';

import { DEFAULT_AI_CONFIG, sanitizeAiConfig, type AiConfig } from '../lib/ai/config';
import { testAiConnection, type ConnectionTestResult } from '../lib/ai/connectionTest';
import { getStreamingFetch } from '../lib/ai/streamFetch';
import { resolveTheme } from '../lib/settings/styles';
import { useAiConfig } from './AiConfigContext';
import { useSettings } from './SettingsContext';
import { SyncToComputerSection } from './SyncToComputerSection';

const defaultTestConnection = (config: AiConfig) => testAiConnection(config, { streamFetch: getStreamingFetch() });

export function AiSettingsModal({
  visible,
  onClose,
  testConnection = defaultTestConnection,
}: {
  visible: boolean;
  onClose: () => void;
  /** 测试注入用；默认走和问书相同的请求路径。 */
  testConnection?: (config: AiConfig) => Promise<ConnectionTestResult>;
}) {
  const { settings } = useSettings();
  const theme = resolveTheme(settings.themeId);
  const { aiConfig, update } = useAiConfig();
  const drag = useSheetDrag({ visible, onDismiss: onClose });

  const [baseUrl, setBaseUrl] = useState(aiConfig.baseUrl);
  const [apiKey, setApiKey] = useState(aiConfig.apiKey);
  const [model, setModel] = useState(aiConfig.model);
  const [enabled, setEnabled] = useState(aiConfig.enabled);
  const [recapEnabled, setRecapEnabled] = useState(aiConfig.recapEnabled);
  const [recapGap, setRecapGap] = useState(String(aiConfig.recapGapDays));
  const [autoSummarize, setAutoSummarize] = useState(aiConfig.autoSummarize);
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<ConnectionTestResult | null>(null);
  const testRun = useRef(0);

  // Resync from the persisted config only on the opening edge (closed -> open),
  // not on every render where `visible` stays true. `aiConfig` gets a fresh
  // object identity whenever the provider's background load settles (e.g. its
  // initial async read resolving *while the sheet is already open and being
  // edited) — resyncing on every such change would silently wipe in-progress
  // edits out from under the user before they hit save.
  const wasVisible = useRef(false);
  useEffect(() => {
    if (visible && !wasVisible.current) {
      setBaseUrl(aiConfig.baseUrl);
      setApiKey(aiConfig.apiKey);
      setModel(aiConfig.model);
      setEnabled(aiConfig.enabled);
      setRecapEnabled(aiConfig.recapEnabled);
      setRecapGap(String(aiConfig.recapGapDays));
      setAutoSummarize(aiConfig.autoSummarize);
      setTestResult(null);
      setTesting(false);
    }
    if (!visible) testRun.current += 1; // 关掉后回来的旧结果不再显示
    wasVisible.current = visible;
  }, [visible, aiConfig]);

  const save = () => {
    const parsed = parseInt(recapGap, 10);
    const recapGapDays = Number.isNaN(parsed) ? 7 : Math.min(90, Math.max(0, parsed));
    update({ baseUrl, apiKey, model, enabled, recapEnabled, recapGapDays, autoSummarize });
    onClose();
  };

  // 用此刻填着的值测（不必先保存）。地址不是 https:// 开头时保存会被换回默认地址，测了也是白测，直接说。
  const runTest = async () => {
    if (testing) return;
    const typedUrl = baseUrl.trim().replace(/\/+$/, '');
    if (typedUrl && !/^https:\/\/.+/i.test(typedUrl)) {
      setTestResult({ ok: false, title: '服务地址要以 https:// 开头（例如 https://api.deepseek.com）。' });
      return;
    }
    const run = ++testRun.current;
    setTesting(true);
    setTestResult(null);
    const result = await testConnection(sanitizeAiConfig({ ...aiConfig, baseUrl, apiKey, model, enabled: true }));
    if (run !== testRun.current) return;
    setTestResult(result);
    setTesting(false);
  };

  const input = [styles.input, { color: theme.text, borderColor: theme.border }];

  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
      {/* 左右边缘往中间横划也关（和点遮罩一样，不保存）。 */}
      <EdgeBackSwipe onBack={onClose} enabled={visible} shadow={false} testID="ai-settings-edge-back">
      <KeyboardAvoidingView style={styles.fill} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
        <Animated.View style={[styles.backdrop, drag.backdropStyle]}>
          <Pressable testID="ai-settings-backdrop" accessibilityLabel="关闭" style={StyleSheet.absoluteFill} onPress={onClose} />
        </Animated.View>
        <Animated.View
          testID="ai-settings"
          onLayout={drag.onSheetLayout}
          style={[styles.sheet, { backgroundColor: theme.background, borderTopColor: theme.border }, drag.sheetStyle]}
        >
          {/* 把手 + 标题：往下拖关掉（和点遮罩一样，不保存）。 */}
          <View testID="ai-settings-drag-handle" style={styles.handleArea} {...drag.handlers}>
            <View style={[styles.grabber, { backgroundColor: hexToRgba(theme.subtle, 0.4) }]} />
            <Text style={[styles.title, { color: theme.heading }]}>AI 设置</Text>
          </View>
          <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={styles.scroll} {...drag.scrollProps()}>
            <Text style={[styles.label, { color: theme.subtle }]}>服务地址（OpenAI 兼容）</Text>
            <TextInput testID="ai-base-url" style={input} value={baseUrl} onChangeText={setBaseUrl}
              placeholder={DEFAULT_AI_CONFIG.baseUrl} placeholderTextColor={theme.subtle} autoCapitalize="none" autoCorrect={false} />

            <Text style={[styles.label, { color: theme.subtle }]}>API Key</Text>
            <TextInput testID="ai-api-key" style={input} value={apiKey} onChangeText={setApiKey}
              placeholder="sk-…" placeholderTextColor={theme.subtle} secureTextEntry autoCapitalize="none" autoCorrect={false} />

            <Text style={[styles.label, { color: theme.subtle }]}>模型</Text>
            <TextInput testID="ai-model" style={input} value={model} onChangeText={setModel}
              placeholder={DEFAULT_AI_CONFIG.model} placeholderTextColor={theme.subtle} autoCapitalize="none" autoCorrect={false} />

            <View style={styles.testRow}>
              <Pressable testID="ai-test-connection" accessibilityRole="button" disabled={testing} onPress={runTest}
                style={({ pressed }) => [styles.testButton, { borderColor: theme.accent }, (pressed || testing) && styles.pressed]}>
                <Text style={[styles.testButtonText, { color: theme.accent }]}>{testing ? '正在测试…' : '测试连接'}</Text>
              </Pressable>
              {testing && <ActivityIndicator size="small" color={theme.subtle} />}
            </View>
            {testResult && (
              <View testID="ai-test-result" style={styles.testResult}>
                <Text style={[styles.testTitle, { color: testResult.ok ? theme.accent : theme.text }]}>
                  {testResult.ok ? '✓ ' : ''}{testResult.title}
                </Text>
                {testResult.reply ? (
                  <Text style={[styles.testDetail, { color: theme.text }]}>模型回复：{testResult.reply}</Text>
                ) : null}
                {testResult.detail ? (
                  <Text selectable style={[styles.testDetail, { color: theme.subtle }]}>{testResult.detail}</Text>
                ) : null}
              </View>
            )}

            {/* testID lives on the row Pressable (not the bare Switch): RNTL's
                fireEvent.press resolves to an `onPress` prop, which the native
                Switch host component doesn't expose — only `onValueChange`/`onChange`.
                Wrapping the row keeps it testable and, as a bonus, lets users
                toggle by tapping the label too. */}
            <Pressable testID="ai-enable" onPress={() => setEnabled((v) => !v)} style={styles.row}>
              <Text style={[styles.label, { color: theme.text, marginBottom: 0 }]}>启用 AI 伴读</Text>
              <Switch value={enabled} onValueChange={setEnabled} />
            </Pressable>

            <Pressable testID="ai-recap-enable" onPress={() => setRecapEnabled((v) => !v)} style={styles.row}>
              <Text style={[styles.label, { color: theme.text, marginBottom: 0 }]}>久别续读时弹前情回顾</Text>
              <Switch value={recapEnabled} onValueChange={setRecapEnabled} />
            </Pressable>
            <Text style={[styles.label, { color: theme.subtle }]}>隔多少天没读才回顾</Text>
            <TextInput testID="ai-recap-gap" style={input} value={recapGap} onChangeText={setRecapGap}
              placeholder="7" placeholderTextColor={theme.subtle} keyboardType="number-pad" />

            <Pressable testID="ai-auto-summarize" onPress={() => setAutoSummarize((v) => !v)} style={styles.row}>
              <Text style={[styles.label, { color: theme.text, marginBottom: 0 }]}>自动整理已读章节（后台，消耗 API）</Text>
              <Switch value={autoSummarize} onValueChange={setAutoSummarize} />
            </Pressable>

            <Text style={[styles.note, { color: theme.subtle }]}>
              启用后，正文与章节小结会发送到你配置的 AI 服务。API Key 仅保存在本机。
            </Text>

            <Pressable testID="ai-save" onPress={save} style={[styles.save, { backgroundColor: theme.accent }]}>
              <Text style={styles.saveText}>保存</Text>
            </Pressable>

            {/* 数据同步：和上面的表单无关，不用点「保存」。没接同步时不画。 */}
            <SyncToComputerSection theme={theme} />
          </ScrollView>
        </Animated.View>
      </KeyboardAvoidingView>
      </EdgeBackSwipe>
    </Modal>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  backdrop: { flex: 1, backgroundColor: 'rgba(0,0,0,0.35)' },
  // Bottom sheet as the flex-end child of a KeyboardAvoidingView (not absolutely
  // positioned) so it lifts above the on-screen keyboard; a maxHeight + inner
  // ScrollView keep every field (incl. 保存) reachable on short screens.
  sheet: { maxHeight: '88%', borderTopLeftRadius: 18, borderTopRightRadius: 18, borderTopWidth: StyleSheet.hairlineWidth, paddingHorizontal: 22, paddingTop: 8 },
  handleArea: { marginHorizontal: -22, paddingHorizontal: 22 },
  grabber: { alignSelf: 'center', width: 36, height: 4, borderRadius: 2, marginBottom: 10 },
  scroll: { paddingBottom: 40 },
  title: { fontSize: 18, fontWeight: '700', marginBottom: 16 },
  label: { fontSize: 12.5, fontWeight: '600', marginBottom: 6, marginTop: 12 },
  input: { borderWidth: StyleSheet.hairlineWidth, borderRadius: 10, paddingHorizontal: 12, paddingVertical: 10, fontSize: 15 },
  row: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginTop: 18 },
  note: { fontSize: 12, lineHeight: 18, marginTop: 14 },
  testRow: { flexDirection: 'row', alignItems: 'center', gap: 12, marginTop: 14 },
  testButton: { borderWidth: 1, borderRadius: 10, paddingHorizontal: 16, paddingVertical: 9, minHeight: 40, justifyContent: 'center' },
  testButtonText: { fontSize: 14.5, fontWeight: '600' },
  pressed: { opacity: 0.55 },
  testResult: { marginTop: 10, gap: 4 },
  testTitle: { fontSize: 13.5, lineHeight: 20, fontWeight: '600' },
  testDetail: { fontSize: 12, lineHeight: 17 },
  save: { marginTop: 20, borderRadius: 12, paddingVertical: 13, alignItems: 'center' },
  saveText: { color: '#fff', fontSize: 15, fontWeight: '700' },
});
