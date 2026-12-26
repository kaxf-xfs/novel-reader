import { MAX_SERVERS, TUNNEL_AUTO_ID, TUNNEL_AUTO_LABEL, applyTunnelUrl, type WriterConfig } from '../config';

const LAN = { id: 'a', label: '家里（局域网）', url: 'http://10.0.0.1:3000' };
const MANUAL = { id: 'm', label: '我手加的隧道', url: 'https://mine.example.com' };
const AUTO = { id: TUNNEL_AUTO_ID, label: TUNNEL_AUTO_LABEL, url: 'https://old.opentunnel.xyz' };

describe('applyTunnelUrl', () => {
  it('没有自动条目：追加到末尾，名字和 id 固定', () => {
    const cfg: WriterConfig = { servers: [LAN, MANUAL], lastGoodId: 'a' };
    const next = applyTunnelUrl(cfg, 'https://new.opentunnel.xyz');
    expect(next).toEqual({
      servers: [LAN, MANUAL, { id: TUNNEL_AUTO_ID, label: '外面（隧道·自动）', url: 'https://new.opentunnel.xyz' }],
      lastGoodId: 'a',
    });
  });

  it('地址规范化：大写、结尾斜杠、路径都会整理', () => {
    const next = applyTunnelUrl({ servers: [LAN], lastGoodId: null }, ' HTTPS://New.OpenTunnel.xyz/ ');
    expect(next?.servers[1].url).toBe('https://new.opentunnel.xyz');
  });

  it.each([null, '', '   ', 'http://x.opentunnel.xyz', 'ftp://x.com', 'https://', '不是地址'])(
    '不合格的地址 %p：不改，已有的自动条目也不删',
    (bad) => {
      const cfg: WriterConfig = { servers: [LAN, AUTO], lastGoodId: null };
      expect(applyTunnelUrl(cfg, bad as string | null)).toBeNull();
    },
  );

  it('和自动条目相同（规范化后）：不改', () => {
    const cfg: WriterConfig = { servers: [LAN, AUTO], lastGoodId: null };
    expect(applyTunnelUrl(cfg, 'https://OLD.opentunnel.xyz/')).toBeNull();
  });

  it('和用户手加的地址相同：不重复加，也不动用户那条', () => {
    const cfg: WriterConfig = { servers: [LAN, MANUAL], lastGoodId: null };
    expect(applyTunnelUrl(cfg, 'https://Mine.example.com/')).toBeNull();
  });

  it('有自动条目但地址不同：只换 url，位置和名字不变，用户手加的原样', () => {
    const cfg: WriterConfig = { servers: [LAN, AUTO, MANUAL], lastGoodId: 'a' };
    const next = applyTunnelUrl(cfg, 'https://new.opentunnel.xyz');
    expect(next?.servers).toEqual([LAN, { ...AUTO, url: 'https://new.opentunnel.xyz' }, MANUAL]);
    expect(next?.lastGoodId).toBe('a');
  });

  it('换地址时 lastGoodId 指着自动条目就清掉；指着别的不动', () => {
    const next = applyTunnelUrl({ servers: [LAN, AUTO], lastGoodId: TUNNEL_AUTO_ID }, 'https://new.opentunnel.xyz');
    expect(next?.lastGoodId).toBeNull();
  });

  it('已满 MAX_SERVERS 且没有自动条目：不加', () => {
    const servers = Array.from({ length: MAX_SERVERS }, (_, i) => ({ id: `s${i}`, label: '', url: `http://10.0.0.${i + 1}:3000` }));
    expect(applyTunnelUrl({ servers, lastGoodId: null }, 'https://new.opentunnel.xyz')).toBeNull();
  });

  it('已满但有自动条目：照样可以换', () => {
    const servers = [AUTO, ...Array.from({ length: MAX_SERVERS - 1 }, (_, i) => ({ id: `s${i}`, label: '', url: `http://10.0.0.${i + 1}:3000` }))];
    const next = applyTunnelUrl({ servers, lastGoodId: null }, 'https://new.opentunnel.xyz');
    expect(next?.servers[0].url).toBe('https://new.opentunnel.xyz');
    expect(next?.servers).toHaveLength(MAX_SERVERS);
  });

  it('不修改传入的配置对象', () => {
    const cfg: WriterConfig = { servers: [LAN, AUTO], lastGoodId: TUNNEL_AUTO_ID };
    const snapshot = JSON.stringify(cfg);
    applyTunnelUrl(cfg, 'https://new.opentunnel.xyz');
    expect(JSON.stringify(cfg)).toBe(snapshot);
  });
});
