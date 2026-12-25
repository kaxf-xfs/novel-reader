/**
 * AI 写作功能区的根：提供连接 / 记忆上下文，管理功能区内部的页面栈。
 * 整个功能区对外只有这一个组件；网络和落盘从 `services` 注入。
 */

import { useCallback, type ReactNode } from 'react';
import { StyleSheet, View } from 'react-native';

import { DirectHomeScreen } from './screens/DirectHomeScreen';
import { DirectPlayScreen } from './screens/DirectPlayScreen';
import { HomeScreen } from './screens/HomeScreen';
import { SavesScreen } from './screens/SavesScreen';
import { StoryScreen } from './screens/StoryScreen';
import { Stack, type Route } from './Stack';
import { SHELL } from './theme';
import { PaletteProvider } from './ui';
import { WriterProvider, useWriter, type WriterServices } from './WriterContext';

interface WriterRootProps {
  services: WriterServices;
  /** 页面栈深度变化（1 = 在功能区首页）。外面据此收起底部 tab 栏。 */
  onDepthChange?: (depth: number) => void;
  /** 预览 / 测试用：直接从某个页面开始。 */
  initialRoute?: Route;
}

export function WriterRoot({ services, onDepthChange, initialRoute }: WriterRootProps) {
  const render = useCallback((route: Route) => {
    switch (route.name) {
      case 'home':
        return <HomeScreen />;
      case 'saves':
        return <SavesScreen novel={route.novel} />;
      case 'story':
        return <StoryScreen ctx={route.ctx} novelName={route.novelName} sessionName={route.sessionName} />;
      case 'directHome':
        return <DirectHomeScreen />;
      case 'direct':
        return <DirectPlayScreen id={route.id} cardName={route.cardName} opening={route.opening} />;
      default:
        return null;
    }
  }, []);

  return (
    <WriterProvider services={services}>
      <PaletteProvider value={SHELL}>
        <WhenReady>
          <Stack initial={initialRoute ?? { name: 'home' }} render={render} onDepthChange={onDepthChange} />
        </WhenReady>
      </PaletteProvider>
    </WriterProvider>
  );
}

/** 地址配置和本地记忆从磁盘读出来之前先不渲染页面（就一两帧），页面里就不用到处判断「读好了没」。 */
function WhenReady({ children }: { children: ReactNode }) {
  const { ready } = useWriter();
  return ready ? <>{children}</> : <View style={styles.blank} />;
}

const styles = StyleSheet.create({
  blank: { flex: 1, backgroundColor: SHELL.bg },
});
