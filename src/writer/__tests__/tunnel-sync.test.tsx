import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { Text } from 'react-native';

import { InMemorySettingsGateway } from '../../lib/settings/store';
import { SettingsProvider } from '../../settings/SettingsContext';
import { TUNNEL_AUTO_ID, sanitizeWriterConfig, type WriterServer } from '../../lib/writer/config';
import { createFakeTransport } from '../../lib/writer/testing/fakeTransport';
import { MockBackend } from '../../lib/writer/testing/mockBackend';
import { HomeTabs } from '../HomeTabs';
import { WriterProvider, useWriter, type WriterServices } from '../WriterContext';

const LAN: WriterServer = { id: 'a', label: '家里（局域网）', url: 'http://10.0.0.1:3000' };
const MANUAL: WriterServer = { id: 'm', label: '我手加的', url: 'https://mine.example.com' };
const LONG = { timeout: 8000 };
const NEW_URL = 'https://new.opentunnel.xyz';

function setup(servers: WriterServer[]) {
  const backend = new MockBackend({ stepMs: 0, chunkChars: 40 });
  const configGateway = new InMemorySettingsGateway();
  void configGateway.write(JSON.stringify(sanitizeWriterConfig({ servers })));
  const services: WriterServices = {
    transport: createFakeTransport(backend.handler),
    configGateway,
    memoryGateway: new InMemorySettingsGateway(),
    checkInternet: async () => true,
    retryDelaysMs: [0, 0],
  };
  return { backend, services, configGateway };
}

function renderTabs(services: WriterServices) {
  return render(
    <SettingsProvider gateway={new InMemorySettingsGateway()}>
      <HomeTabs library={<Text>书架内容</Text>} services={services} />
    </SettingsProvider>,
  );
}

async function savedServers(gw: InMemorySettingsGateway): Promise<WriterServer[]> {
  return JSON.parse((await gw.read()) ?? '{}').servers ?? [];
}

const endpointsCalls = (b: MockBackend) => b.log.filter((r) => r.path === '/api/mobile/endpoints');

async function openWriter(services: WriterServices) {
  renderTabs(services);
  fireEvent.press(screen.getByTestId('tab-writer'));
  expect(await screen.findByText('江山美人赋', {}, LONG)).toBeTruthy();
}

describe('隧道地址自动同步', () => {
  it('经局域网连上：取 endpoints，配置里多出自动那条并落盘', async () => {
    const { backend, services, configGateway } = setup([LAN]);
    backend.tunnelUrl = NEW_URL;
    await openWriter(services);
    await waitFor(async () => {
      const list = await savedServers(configGateway);
      expect(list.map((s) => s.url)).toEqual([LAN.url, NEW_URL]);
    }, LONG);
    const auto = (await savedServers(configGateway))[1];
    expect(auto).toMatchObject({ id: TUNNEL_AUTO_ID, label: '外面（隧道·自动）' });
    expect(endpointsCalls(backend).length).toBe(1);
  });

  it('已有旧的自动条目：换成新地址；用户手加的隧道地址原样保留', async () => {
    const { backend, services, configGateway } = setup([
      LAN,
      { id: TUNNEL_AUTO_ID, label: '外面（隧道·自动）', url: 'https://old.opentunnel.xyz' },
      MANUAL,
    ]);
    backend.tunnelUrl = NEW_URL;
    await openWriter(services);
    await waitFor(async () => {
      expect((await savedServers(configGateway)).map((s) => s.url)).toEqual([LAN.url, NEW_URL, MANUAL.url]);
    }, LONG);
    const list = await savedServers(configGateway);
    expect(list[1].id).toBe(TUNNEL_AUTO_ID);
    expect(list[2]).toMatchObject(MANUAL);
  });

  it.each([
    ['404', { endpointsStatus: 404 }],
    ['500', { endpointsStatus: 500 }],
    ['连不上', { endpointsStatus: 0 }],
    ['返回 null', { tunnelUrl: null }],
    ['返回的不是 https', { tunnelUrl: 'http://x.opentunnel.xyz' }],
  ])('接口%s：配置不变，首页照常列出小说，没有报错', async (_, patch) => {
    const { backend, services, configGateway } = setup([LAN]);
    Object.assign(backend, patch);
    const before = await configGateway.read();
    await openWriter(services);
    await waitFor(() => expect(endpointsCalls(backend).length).toBe(1), LONG);
    await act(async () => {
      await new Promise((r) => setTimeout(r, 30));
    });
    expect((await savedServers(configGateway)).map((s) => s.url)).toEqual([LAN.url]);
    expect(JSON.parse((await configGateway.read()) ?? '{}').servers).toEqual(JSON.parse(before ?? '{}').servers);
    expect(screen.queryByText('没连上')).toBeNull();
    expect(screen.queryByText('电脑没回应')).toBeNull();
  });

  it('只配置了隧道地址（不是局域网）：不去取 endpoints', async () => {
    const { backend, services } = setup([MANUAL]);
    backend.tunnelUrl = NEW_URL;
    await openWriter(services);
    await act(async () => {
      await new Promise((r) => setTimeout(r, 30));
    });
    expect(endpointsCalls(backend)).toHaveLength(0);
  });

  it('同一次运行里重复连上，局域网地址 10 分钟内只取一次', async () => {
    const { backend, services } = setup([LAN]);
    backend.tunnelUrl = null;
    let checkFn: (() => Promise<boolean>) | null = null;
    function Probe() {
      checkFn = useWriter().check;
      return <Text>probe</Text>;
    }
    render(
      <WriterProvider services={services}>
        <Probe />
      </WriterProvider>,
    );
    await waitFor(() => expect(checkFn).not.toBeNull());
    await act(async () => {
      await new Promise((r) => setTimeout(r, 10));
    });
    for (let i = 0; i < 3; i += 1) {
      await act(async () => {
        expect(await checkFn!()).toBe(true);
      });
    }
    await act(async () => {
      await new Promise((r) => setTimeout(r, 30));
    });
    expect(endpointsCalls(backend)).toHaveLength(1);
  });
});
