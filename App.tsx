import { useCallback, useMemo, useState } from 'react';
import { StatusBar } from 'expo-status-bar';
import { StyleSheet, View } from 'react-native';
import { useFonts } from 'expo-font';

import { SqliteBookRepository } from './src/lib/import/sqliteRepository';
import { ExpoFileGateway } from './src/lib/import/expoFileGateway';
import { ExpoSettingsGateway } from './src/lib/settings/expoSettingsGateway';
import { CANGER_FONT_FAMILY } from './src/lib/settings/styles';
import { SettingsProvider } from './src/settings/SettingsContext';
import { AiConfigProvider } from './src/settings/AiConfigContext';
import { LibraryScreen } from './src/screens/LibraryScreen';
import { ReaderScreen } from './src/screens/ReaderScreen';
import { StatsScreen } from './src/screens/StatsScreen';
import { HomeTabs } from './src/writer/HomeTabs';
import { createDeviceServices } from './src/writer/deviceServices';
import { GATEWAY_WRITE_METHODS, REPO_WRITE_METHODS, notifyOnWrite } from './src/lib/sync/dataChanged';
import { createDeviceReaderSync } from './src/lib/sync/deviceSync';
import { ReaderSyncProvider } from './src/settings/ReaderSyncContext';

type Screen = { name: 'library' } | { name: 'reader'; bookId: string } | { name: 'stats' };

export default function App() {
  const [screen, setScreen] = useState<Screen>({ name: 'library' });

  // 仓耳今楷 is loaded at runtime (not embedded natively) so it ships via OTA.
  // Loading is non-blocking: until it's ready, text using this family falls
  // back to the system font, then re-renders once loaded.
  useFonts({ [CANGER_FONT_FAMILY]: require('./assets/fonts/CangEr-JinKai04.ttf') });

  // Single long-lived instances, shared across the app.
  // 书库和两份设置都包了一层「写完喊一声」（notifyOnWrite）：数据同步靠它知道该往电脑推了
  const rawRepo = useMemo(() => new SqliteBookRepository(), []);
  const repo = useMemo(() => notifyOnWrite(rawRepo, REPO_WRITE_METHODS, 'repo'), [rawRepo]);
  const fs = useMemo(() => new ExpoFileGateway(), []);
  const settingsGateway = useMemo(() => notifyOnWrite(new ExpoSettingsGateway(), GATEWAY_WRITE_METHODS, 'settings'), []);
  const aiGateway = useMemo(() => notifyOnWrite(new ExpoSettingsGateway('ai-config.json'), GATEWAY_WRITE_METHODS, 'ai-config'), []);
  // AI 写作功能区（「创作」tab）：网络和落盘的实现从这里注入
  const writerServices = useMemo(() => createDeviceServices(), []);
  // 数据同步：手机上的读书数据自动推到电脑（地址用「创作」那份，见 src/lib/sync）
  const readerSync = useMemo(
    () =>
      createDeviceReaderSync({
        repo: rawRepo,
        settingsGateway,
        aiGateway,
        writerConfigGateway: writerServices.configGateway,
        transport: writerServices.transport,
        stateGateway: new ExpoSettingsGateway('reader-sync-state.json'),
      }),
    [rawRepo, settingsGateway, aiGateway, writerServices],
  );

  const openBook = useCallback((bookId: string) => {
    setScreen({ name: 'reader', bookId });
  }, []);

  const backToLibrary = useCallback(() => {
    setScreen({ name: 'library' });
  }, []);

  const openStats = useCallback(() => {
    setScreen({ name: 'stats' });
  }, []);

  return (
    <ReaderSyncProvider sync={readerSync}>
      <SettingsProvider gateway={settingsGateway}>
        <AiConfigProvider gateway={aiGateway}>
          <View style={styles.container}>
            <StatusBar style="dark" />
            {screen.name === 'library' ? (
              <HomeTabs
                library={<LibraryScreen repo={repo} fs={fs} onOpenBook={openBook} onOpenStats={openStats} />}
                services={writerServices}
              />
            ) : screen.name === 'reader' ? (
              <ReaderScreen repo={repo} fs={fs} bookId={screen.bookId} onBack={backToLibrary} />
            ) : (
              <StatsScreen repo={repo} onBack={backToLibrary} />
            )}
          </View>
        </AiConfigProvider>
      </SettingsProvider>
    </ReaderSyncProvider>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: '#15171c',
  },
});
