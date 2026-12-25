/**
 * App 最外层的两个 tab：书架 | 创作。
 *
 * 书架是原来的 LibraryScreen，原样放进来（不改它）；创作是 AI 写作功能区。
 * 两个 tab 的内容都保持挂载（切回来滚动位置还在）；创作 tab 第一次点开才挂载，
 * 不点就完全不碰网络。功能区里往深处走（进存档、读章节）时 tab 栏滑下去让出整屏。
 */

import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { Animated, Easing, StyleSheet, Text, View } from 'react-native';

import { Icon, type IconName } from './icons';
import { SHELL, TAB_HEIGHT, insets } from './theme';
import { NATIVE_DRIVER, Tap } from './ui';
import type { WriterServices } from './WriterContext';
import { WriterRoot } from './WriterRoot';

type TabId = 'library' | 'writer';

const TABS: ReadonlyArray<{ id: TabId; label: string; icon: IconName }> = [
  { id: 'library', label: '书架', icon: 'book' },
  { id: 'writer', label: '创作', icon: 'quill' },
];

const BAR_HEIGHT = TAB_HEIGHT + insets.bottom;

interface HomeTabsProps {
  library: ReactNode;
  services: WriterServices;
  initialTab?: TabId;
}

export function HomeTabs({ library, services, initialTab = 'library' }: HomeTabsProps) {
  const [tab, setTab] = useState<TabId>(initialTab);
  const [writerMounted, setWriterMounted] = useState(initialTab === 'writer');
  const [depth, setDepth] = useState(1);
  const hide = useRef(new Animated.Value(0)).current;
  const hidden = tab === 'writer' && depth > 1;

  useEffect(() => {
    Animated.timing(hide, {
      toValue: hidden ? 1 : 0,
      duration: 300,
      easing: Easing.bezier(0.22, 0.8, 0.26, 1),
      useNativeDriver: NATIVE_DRIVER,
    }).start();
  }, [hidden, hide]);

  const select = useCallback((id: TabId) => {
    if (id === 'writer') setWriterMounted(true);
    setTab(id);
  }, []);

  return (
    <View style={styles.root}>
      <View style={[styles.page, styles.libraryPage, tab !== 'library' && styles.off]} pointerEvents={tab === 'library' ? 'auto' : 'none'}>
        {library}
      </View>
      {writerMounted && (
        <View style={[styles.page, tab !== 'writer' && styles.off]} pointerEvents={tab === 'writer' ? 'auto' : 'none'}>
          <WriterRoot services={services} onDepthChange={setDepth} />
        </View>
      )}

      <Animated.View
        style={[styles.bar, { transform: [{ translateY: hide.interpolate({ inputRange: [0, 1], outputRange: [0, BAR_HEIGHT + 8] }) }] }]}
        pointerEvents={hidden ? 'none' : 'auto'}
        accessibilityRole="tablist"
      >
        {TABS.map((t) => {
          const active = tab === t.id;
          const color = active ? SHELL.accent : SHELL.faint;
          return (
            <Tap key={t.id} onPress={() => select(t.id)} style={styles.tab} scale={0.94} accessibilityRole="tab" accessibilityState={{ selected: active }} accessibilityLabel={t.label} testID={`tab-${t.id}`}>
              <Icon name={t.icon} size={23} color={color} strokeWidth={active ? 1.9 : 1.6} />
              <Text style={[styles.tabLabel, { color }, active && styles.tabLabelActive]}>{t.label}</Text>
            </Tap>
          );
        })}
      </Animated.View>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: SHELL.bg },
  page: { position: 'absolute', left: 0, right: 0, top: 0, bottom: 0 },
  // 书架页面不知道有 tab 栏：在外面给它让出位置
  libraryPage: { bottom: BAR_HEIGHT },
  off: { opacity: 0 },
  bar: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    height: BAR_HEIGHT,
    paddingBottom: insets.bottom,
    flexDirection: 'row',
    backgroundColor: SHELL.bg,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: SHELL.outline,
  },
  tab: { flex: 1, height: TAB_HEIGHT, alignItems: 'center', justifyContent: 'center', gap: 2 },
  tabLabel: { fontSize: 10.5, fontWeight: '500', letterSpacing: 0.5 },
  tabLabelActive: { fontWeight: '700' },
});
