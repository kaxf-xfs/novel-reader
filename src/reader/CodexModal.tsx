/** 已读图鉴 Modal：状态条 + 人物/世界观/关系三个 tab + 人物卡（带返回栈）。
 * 纪律：本组件及其子组件只接收调用方已用 codexForCutoff 过滤过的 codex，不持有 cutoff。 */
import { useMemo, useRef, useState } from 'react';
import { ActivityIndicator, Modal, Pressable, StyleSheet, Text, View } from 'react-native';

import type { Character, Codex } from '../lib/ai/codex';
import { EdgeBackSwipe } from '../components/EdgeBackSwipe';
import { resolveTheme } from '../lib/settings/styles';
import { useSettings } from '../settings/SettingsContext';
import { CodexCharacterCard } from './CodexCharacterCard';
import { CodexCharacterList } from './CodexCharacterList';
import { CodexStatusBar, type CodexStatusBarProps } from './CodexStatusBar';
import { CodexTermsTab, type TermFilter } from './CodexTermsTab';
import { RelationRoster } from './RelationRoster';

type CodexTab = 'characters' | 'terms' | 'graph';

export interface CodexModalProps {
  visible: boolean;
  onClose: () => void;
  configured: boolean;
  consented: boolean;
  onOpenSettings: () => void;
  onConsent: () => void;
  codex: Codex;
  complete: boolean;
  versionMismatch: boolean;
  currentChapterLabel: string;
  busy: boolean;
  progress: CodexStatusBarProps['progress'];
  error: string | null;
  onComplete: () => void;
  onRebuild: () => void;
  onCancel: () => void;
  /** 默认 true。false = 本地缓存还在读，显示加载占位。 */
  loaded?: boolean;
  /** 默认 true。false = 读者还在第一章，没有已读完的章节。 */
  hasReadChapters?: boolean;
  /** 默认 0。还有多少章已读内容没整理进图鉴。 */
  pendingChapters?: number;
  /** 默认 []。抽取时没整理全的章（标题）。 */
  missedChapters?: string[];
  /** 挡章兜底那一行小字（哪几章没整理出来、几章换了 Pro）。不传 = 没有。 */
  fallbackNote?: CodexStatusBarProps['fallbackNote'];
  /** 默认 []。「本章出场」的人物 canonical 名。 */
  presentNames?: string[];
  /** 人物卡上的「问 AI」；未传就不显示按钮。 */
  onAskAbout?: (name: string) => void;
  /** 人物卡上的「和 TA 入戏」；未传就不显示按钮。 */
  onRoleplay?: (name: string) => void;
}

const NO_NAMES: string[] = [];

export function CodexModal(props: CodexModalProps) {
  const {
    visible, onClose, configured, consented, onOpenSettings, onConsent,
    codex, complete, versionMismatch, currentChapterLabel, busy, progress, error,
    onComplete, onRebuild, onCancel,
    loaded = true, hasReadChapters = true, pendingChapters = 0, missedChapters = NO_NAMES, presentNames = NO_NAMES, onAskAbout, onRoleplay,
  } = props;
  const { settings } = useSettings();
  const theme = resolveTheme(settings.themeId);
  const [tab, setTab] = useState<CodexTab>('characters');
  /** 人物卡返回栈（存名字，codex 变了也能重新查到最新数据）。 */
  const [stack, setStack] = useState<string[]>([]);
  const [charQuery, setCharQuery] = useState('');
  const [termQuery, setTermQuery] = useState('');
  const [termCategory, setTermCategory] = useState<TermFilter>('all');

  /** 人物列表的滚动位置：进人物卡再返回时恢复。 */
  const listOffset = useRef(0);
  const byName = useMemo(() => new Map(codex.characters.map((c) => [c.name, c])), [codex.characters]);
  const current = stack.length ? byName.get(stack[stack.length - 1]) : undefined;

  const openCharacter = (name: string) => {
    if (!byName.has(name)) return;
    setTab('characters');
    setStack((s) => (s[s.length - 1] === name ? s : [...s, name]));
  };
  const openFromList = (c: Character) => setStack([c.name]);
  const openFromRoster = (name: string) => {
    if (!byName.has(name)) return;
    setTab('characters');
    setStack([name]);
  };
  const back = () => setStack((s) => s.slice(0, -1));

  const globalEmpty = codex.characters.length === 0 && codex.terms.length === 0;

  /** 没有内容可展示时的占位；有内容返回 null。 */
  const placeholder = () => {
    if (!loaded) {
      return (
        <View testID="codex-loading" style={styles.center}>
          <ActivityIndicator color={theme.accent} />
          <Text style={[styles.hint, { color: theme.subtle }]}>正在读取图鉴…</Text>
        </View>
      );
    }
    if (!hasReadChapters) {
      return (
        <View testID="codex-empty-no-chapters" style={styles.center}>
          <Text style={[styles.emptyTitle, { color: theme.text }]}>还没读完一章</Text>
          <Text style={[styles.hint, { color: theme.subtle }]}>读完第一章，这里就会开始出现人物和设定</Text>
        </View>
      );
    }
    if (globalEmpty && busy) {
      return (
        <View testID="codex-empty-busy" style={styles.center}>
          <Text style={[styles.emptyTitle, { color: theme.text }]}>正在第一次整理…</Text>
          <Text style={[styles.hint, { color: theme.subtle }]}>整理出的人物和设定会陆续出现在这里</Text>
        </View>
      );
    }
    if (globalEmpty) {
      return (
        <View testID="codex-empty-fresh" style={styles.center}>
          <Text style={[styles.emptyTitle, { color: theme.text }]}>还没有整理过这本书</Text>
          <Text style={[styles.hint, { color: theme.subtle }]}>
            AI 会从你已读过的章节里整理出人物、设定和人物关系，只用已读内容，不会剧透。
          </Text>
          {!error && (
            <Pressable testID="codex-empty-start" onPress={onComplete} style={({ pressed }) => [styles.primary, { backgroundColor: theme.accent, opacity: pressed ? 0.6 : 1 }]}>
              <Text style={[styles.primaryText, { color: theme.background }]}>开始整理</Text>
            </Pressable>
          )}
        </View>
      );
    }
    return null;
  };

  const body = () => {
    if (!configured) {
      return (
        <View testID="codex-need-config" style={styles.center}>
          <Text style={[styles.emptyTitle, { color: theme.text }]}>还没配置 AI</Text>
          <Text style={[styles.hint, { color: theme.subtle }]}>填入 API Key 并打开「启用」开关即可开始。</Text>
          <Pressable testID="codex-open-settings" onPress={onOpenSettings} style={({ pressed }) => [styles.primary, { backgroundColor: theme.accent, opacity: pressed ? 0.6 : 1 }]}>
            <Text style={[styles.primaryText, { color: theme.background }]}>去设置</Text>
          </Pressable>
        </View>
      );
    }
    if (!consented) {
      return (
        <View testID="codex-consent-gate" style={styles.center}>
          <Text style={[styles.hint, { color: theme.subtle }]}>
            生成图鉴会把「已读」内容的摘要发送到你配置的服务。仅发送到当前阅读进度为止的内容。
          </Text>
          <Pressable testID="codex-consent" onPress={onConsent} style={({ pressed }) => [styles.primary, { backgroundColor: theme.accent, opacity: pressed ? 0.6 : 1 }]}>
            <Text style={[styles.primaryText, { color: theme.background }]}>同意并继续</Text>
          </Pressable>
        </View>
      );
    }

    const empty = placeholder();
    return (
      <View style={styles.flex}>
        <CodexStatusBar
          theme={theme}
          busy={busy}
          progress={progress}
          error={error}
          complete={complete}
          hasReadChapters={hasReadChapters}
          pendingChapters={pendingChapters}
          currentChapterLabel={currentChapterLabel}
          versionMismatch={versionMismatch}
          missedChapters={missedChapters}
          fallbackNote={props.fallbackNote}
          suppressCompletePrompt={globalEmpty}
          onComplete={onComplete}
          onRebuild={onRebuild}
          onCancel={onCancel}
        />
        {empty ?? (
          <View style={styles.flex}>
            <View style={styles.tabs}>
              {([['characters', '人物'], ['terms', '世界观'], ['graph', '关系']] as const).map(([t, label]) => (
                <Pressable
                  key={t}
                  testID={`codex-tab-${t}`}
                  onPress={() => { setTab(t); setStack([]); listOffset.current = 0; }}
                  hitSlop={4}
                  style={({ pressed }) => [styles.tab, { backgroundColor: tab === t ? theme.accent : `${theme.subtle}1f`, opacity: pressed ? 0.6 : 1 }]}
                >
                  <Text style={[styles.tabText, { color: tab === t ? theme.background : theme.subtle }]}>{label}</Text>
                </Pressable>
              ))}
            </View>

            <View style={styles.flex}>
              {tab === 'characters' && !current && (
                codex.characters.length === 0 ? (
                  <Text testID="codex-empty-characters" style={[styles.hint, styles.pad, { color: theme.subtle }]}>
                    还没有整理出人物，读到更多内容后会出现在这里。
                  </Text>
                ) : (
                  <CodexCharacterList
                    characters={codex.characters}
                    relations={codex.relations}
                    presentNames={presentNames}
                    query={charQuery}
                    onQueryChange={setCharQuery}
                    theme={theme}
                    onSelect={openFromList}
                    initialOffset={listOffset.current}
                    onScrollOffset={(y) => { listOffset.current = y; }}
                  />
                )
              )}
              {tab === 'characters' && current && (
                <CodexCharacterCard
                  character={current}
                  characters={codex.characters}
                  relations={codex.relations}
                  theme={theme}
                  onBack={back}
                  onSelectCharacter={openCharacter}
                  onAskAbout={onAskAbout}
                  onRoleplay={onRoleplay}
                />
              )}
              {tab === 'terms' && (
                codex.terms.length === 0 ? (
                  <Text testID="codex-empty-terms" style={[styles.hint, styles.pad, { color: theme.subtle }]}>
                    还没有整理出世界观词条，读到更多内容后会出现在这里。
                  </Text>
                ) : (
                  <CodexTermsTab
                    terms={codex.terms}
                    query={termQuery}
                    onQueryChange={setTermQuery}
                    category={termCategory}
                    onCategoryChange={setTermCategory}
                    theme={theme}
                  />
                )
              )}
              {tab === 'graph' && (
                <View testID="codex-tab-graph-body" style={styles.flex}>
                  <RelationRoster characters={codex.characters} relations={codex.relations} onSelectCharacter={openFromRoster} />
                </View>
              )}
            </View>
          </View>
        )}
      </View>
    );
  };

  // 左缘右滑：在人物卡上先退回人物列表，在列表上才关掉整个图鉴（和页面内的返回栈一致）。
  const handleEdgeBack = () => {
    if (stack.length > 0) back();
    else onClose();
  };

  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
      <EdgeBackSwipe onBack={handleEdgeBack} enabled={visible} stayAfterBack={stack.length > 0}>
        <View testID="codex-modal" style={[styles.sheet, { backgroundColor: theme.background }]}>
          <View style={styles.header}>
            <Text style={[styles.title, { color: theme.heading }]}>已读图鉴</Text>
            <Pressable testID="codex-close" onPress={onClose} hitSlop={10} style={({ pressed }) => [styles.close, { opacity: pressed ? 0.6 : 1 }]}>
              <Text style={[styles.closeText, { color: theme.subtle }]}>关闭</Text>
            </Pressable>
          </View>
          {body()}
        </View>
      </EdgeBackSwipe>
    </Modal>
  );
}

const styles = StyleSheet.create({
  sheet: { flex: 1, paddingHorizontal: 20, paddingTop: 50 },
  flex: { flex: 1 },
  header: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 8 },
  title: { fontSize: 20, lineHeight: 28, fontWeight: '700' },
  close: { minHeight: 44, minWidth: 44, alignItems: 'flex-end', justifyContent: 'center' },
  closeText: { fontSize: 15, lineHeight: 24, fontWeight: '600' },
  center: { alignItems: 'center', justifyContent: 'center', paddingVertical: 48, paddingHorizontal: 20, gap: 8 },
  pad: { paddingTop: 40 },
  emptyTitle: { fontSize: 15, lineHeight: 24, fontWeight: '600', textAlign: 'center' },
  hint: { fontSize: 13, lineHeight: 19, textAlign: 'center' },
  tabs: { flexDirection: 'row', gap: 8, marginBottom: 12 },
  tab: { minHeight: 36, paddingHorizontal: 16, borderRadius: 18, alignItems: 'center', justifyContent: 'center' },
  tabText: { fontSize: 13, lineHeight: 19, fontWeight: '600' },
  primary: { borderRadius: 24, minHeight: 48, paddingHorizontal: 28, alignItems: 'center', justifyContent: 'center', marginTop: 16 },
  primaryText: { fontSize: 15, lineHeight: 24, fontWeight: '700' },
});
