import { InMemorySettingsGateway } from '../../settings/store';
import {
  defaultServerLabel,
  displayHost,
  HOME_LAN_SERVER,
  loadWriterConfig,
  normalizeServerUrl,
  orderedServers,
  sanitizeWriterConfig,
  saveWriterConfig,
  MAX_SERVERS,
} from '../config';

describe('normalizeServerUrl', () => {
  it('内网地址没写协议时补 http', () => {
    expect(normalizeServerUrl('192.168.50.10:3000')).toEqual({ ok: true, url: 'http://192.168.50.10:3000' });
    expect(normalizeServerUrl('localhost:3000')).toEqual({ ok: true, url: 'http://localhost:3000' });
    expect(normalizeServerUrl('10.0.0.5:3000/')).toEqual({ ok: true, url: 'http://10.0.0.5:3000' });
    expect(normalizeServerUrl('my-pc.local:3000')).toEqual({ ok: true, url: 'http://my-pc.local:3000' });
  });

  it('公网域名没写协议时补 https', () => {
    expect(normalizeServerUrl('abc-123.kimaki.xyz')).toEqual({ ok: true, url: 'https://abc-123.kimaki.xyz' });
  });

  it('去掉结尾斜杠、路径、查询串，并把主机名转小写', () => {
    expect(normalizeServerUrl(' HTTPS://Abc.Example.com/direct?x=1#top ')).toEqual({ ok: true, url: 'https://abc.example.com' });
    expect(normalizeServerUrl('http://192.168.1.2:3000///')).toEqual({ ok: true, url: 'http://192.168.1.2:3000' });
  });

  it('认中文输入法打出来的全角冒号和句号', () => {
    expect(normalizeServerUrl('192。168。1。2：3000')).toEqual({ ok: true, url: 'http://192.168.1.2:3000' });
  });

  it('空的、乱写的、带账号密码的、端口越界的都拒绝，并说明原因', () => {
    for (const bad of ['', '   ', 'ftp://x.com', 'http://', 'http://user:pw@x.com', 'x.com:99999', 'http://a_b', '：：']) {
      const r = normalizeServerUrl(bad);
      expect(r.ok).toBe(false);
      if (!r.ok) expect(r.reason.length).toBeGreaterThan(0);
    }
  });
});

describe('标签和显示', () => {
  it('按内外网给默认名字', () => {
    expect(defaultServerLabel('http://192.168.1.2:3000')).toBe('家里（局域网）');
    expect(defaultServerLabel('https://abc.kimaki.xyz')).toBe('外面（隧道）');
  });
  it('显示时去掉协议', () => {
    expect(displayHost('https://abc.kimaki.xyz')).toBe('abc.kimaki.xyz');
  });
});

describe('sanitizeWriterConfig', () => {
  it('丢掉坏地址和重复地址，保留顺序', () => {
    const c = sanitizeWriterConfig({
      servers: [
        { id: 'a', label: '家', url: '192.168.1.2:3000' },
        { id: 'b', label: '', url: 'ftp://nope' },
        { id: 'c', label: '重复', url: 'http://192.168.1.2:3000/' },
        { id: 'd', label: '隧道', url: 'https://t.example.com' },
      ],
      lastGoodId: 'd',
    });
    expect(c.servers.map((s) => s.id)).toEqual(['a', 'd']);
    expect(c.servers[0].url).toBe('http://192.168.1.2:3000');
    expect(c.lastGoodId).toBe('d');
  });

  it('lastGoodId 指向不存在的地址时清掉', () => {
    expect(sanitizeWriterConfig({ servers: [], lastGoodId: 'x' }).lastGoodId).toBeNull();
  });

  it('对垃圾输入不抛错', () => {
    expect(sanitizeWriterConfig(null)).toEqual({ servers: [], lastGoodId: null });
    expect(sanitizeWriterConfig({ servers: 'oops' as never })).toEqual({ servers: [], lastGoodId: null });
    expect(sanitizeWriterConfig({ servers: [null, 3, {}] as never })).toEqual({ servers: [], lastGoodId: null });
  });

  it('最多保留 MAX_SERVERS 条', () => {
    const servers = Array.from({ length: 10 }, (_, i) => ({ id: `s${i}`, label: '', url: `http://10.0.0.${i + 1}:3000` }));
    expect(sanitizeWriterConfig({ servers }).servers).toHaveLength(MAX_SERVERS);
  });
});

describe('orderedServers', () => {
  it('上次连通的排最前', () => {
    const c = sanitizeWriterConfig({
      servers: [
        { id: 'a', label: '', url: 'http://10.0.0.1:3000' },
        { id: 'b', label: '', url: 'https://t.example.com' },
      ],
      lastGoodId: 'b',
    });
    expect(orderedServers(c).map((s) => s.id)).toEqual(['b', 'a']);
  });
});

describe('读写', () => {
  it('存了再读是同一份', async () => {
    const g = new InMemorySettingsGateway();
    const c = sanitizeWriterConfig({ servers: [{ id: 'a', label: '家', url: 'http://10.0.0.1:3000' }], lastGoodId: 'a' });
    await saveWriterConfig(g, c);
    expect(await loadWriterConfig(g)).toEqual(c);
  });

  it('读到坏数据或读盘报错时回到默认配置（只有家里的局域网地址）', async () => {
    const g = new InMemorySettingsGateway();
    await g.write('{not json');
    expect(await loadWriterConfig(g)).toEqual({ servers: [HOME_LAN_SERVER], lastGoodId: null });
    const broken = { read: async () => { throw new Error('disk'); }, write: async () => {} };
    expect(await loadWriterConfig(broken)).toEqual({ servers: [HOME_LAN_SERVER], lastGoodId: null });
  });
});
