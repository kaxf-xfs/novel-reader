/** 2026-12-25 追加 4：「创作」首页的书默认按最近活动排。 */

import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { Text } from 'react-native';

import { InMemorySettingsGateway } from '../../lib/settings/store';
import { sanitizeWriterConfig } from '../../lib/writer/config';
import { createFakeTransport } from '../../lib/writer/testing/fakeTransport';
import { MockBackend } from '../../lib/writer/testing/mockBackend';
import { SettingsProvider } from '../../settings/SettingsContext';
import { HomeTabs } from '../HomeTabs';
import type { WriterServices } from '../WriterContext';

const LONG = { timeout: 8000 };

function setup(memory: object) {
  const backend = new MockBackend({
    stepMs: 0,
    novels: [
      { id: 'n1', name: '最早建的', createdAt: '2026-01-01T00:00:00Z' },
      { id: 'n2', name: '最近建的', createdAt: '2026-06-01T00:00:00Z' },
      { id: 'n3', name: '中间建的', createdAt: '2026-03-01T00:00:00Z' },
    ],
  });
  const configGateway = new InMemorySettingsGateway();
  void configGateway.write(JSON.stringify(sanitizeWriterConfig({ servers: [{ id: 'a', label: '家里（局域网）', url: 'http://10.0.0.1:3000' }] })));
  const memoryGateway = new InMemorySettingsGateway();
  void memoryGateway.write(JSON.stringify(memory));
  const services: WriterServices = { transport: createFakeTransport(backend.handler), configGateway, memoryGateway, checkInternet: async () => true, retryDelaysMs: [0, 0] };
  return { backend, services };
}

function renderTabs(services: WriterServices) {
  return render(
    <SettingsProvider gateway={new InMemorySettingsGateway()}>
      <HomeTabs library={<Text>书架</Text>} services={services} />
    </SettingsProvider>,
  );
}

const order = () => screen.getAllByTestId(/^novel-n\d$/).map((el) => el.props.testID);

describe('「创作」首页的书按最近活动排（追加 4）', () => {
  it('没在手机上动过：按电脑上建书的时间，新的在前', async () => {
    const { services } = setup({ v: 1, saves: {}, direct: {} });
    renderTabs(services);
    fireEvent.press(screen.getByTestId('tab-writer'));
    await screen.findByTestId('novel-n1', {}, LONG);
    expect(order()).toEqual(['novel-n2', 'novel-n3', 'novel-n1']);
  });

  it('手机上最近打开 / 写过的那本排最上面', async () => {
    const now = Date.now();
    const save = (novelId: string, openedAt: number, activeAt = 0) => ({
      novelId,
      sessionId: 's',
      novelName: '',
      sessionName: '存档 #1',
      openedAt,
      activeAt,
      chapterCount: 1,
      lastTitle: '',
      status: 'choose',
      intent: null,
      memo: null,
      reading: null,
    });
    const { services } = setup({ v: 1, direct: {}, saves: { 'n1/s': save('n1', now - 60_000), 'n3/s': save('n3', now - 3_600_000, now - 30_000) } });
    renderTabs(services);
    fireEvent.press(screen.getByTestId('tab-writer'));
    await screen.findByTestId('novel-n1', {}, LONG);
    await waitFor(() => expect(order()).toEqual(['novel-n3', 'novel-n1', 'novel-n2']));
  });
});
