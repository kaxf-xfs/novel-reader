/**
 * AI 写作功能区：后端地址配置（纯数据 + 校验，不依赖 RN）。
 *
 * 用户的电脑在家里：在家走局域网地址，在外面走公网隧道地址。隧道地址每次重开
 * 都会变，所以允许存多条地址，连接时按顺序挨个试，哪条通用哪条。
 */

import type { SettingsGateway } from '../settings/store';

export interface WriterServer {
  id: string;
  /** 用户起的名字，比如「家里 Wi-Fi」「隧道」。可空。 */
  label: string;
  /** 规范化后的地址：带协议、不带结尾斜杠。 */
  url: string;
}

export interface WriterConfig {
  servers: WriterServer[];
  /** 上次连通的那条，下次优先试它。 */
  lastGoodId: string | null;
}

export const DEFAULT_WRITER_CONFIG: WriterConfig = { servers: [], lastGoodId: null };

/**
 * 用户自用：家里写作电脑的局域网地址。手机上一条地址都没有时自动填上它，
 * 打开「创作」就直接去连，不用先手填。换了电脑 / 路由器改了分配就改这里。
 */
export const HOME_LAN_URL = 'http://192.168.50.139:3000';
export const HOME_LAN_SERVER: WriterServer = { id: 'srv_home_lan', label: '家里（局域网）', url: HOME_LAN_URL };

/** 一条地址都没有时，填上家里的局域网地址。 */
export function withHomeDefault(config: WriterConfig): WriterConfig {
  return config.servers.length > 0 ? config : { servers: [{ ...HOME_LAN_SERVER }], lastGoodId: null };
}

export const MAX_SERVERS = 6;

export type UrlCheck = { ok: true; url: string } | { ok: false; reason: string };

const PRIVATE_HOST_RE =
  /^(localhost|127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|169\.254\.|\[?::1\]?|.*\.local$)/i;

/**
 * 把用户随手输的地址整理成可用的 base URL。
 * - 没写协议：内网地址补 http，其余补 https（隧道都是 https）。
 * - 去掉结尾斜杠、多余的路径、查询串。
 */
export function normalizeServerUrl(input: string): UrlCheck {
  let raw = (input ?? '').trim();
  if (!raw) return { ok: false, reason: '地址还没填' };
  // 中文输入法常见的全角符号
  raw = raw.replace(/：/g, ':').replace(/。/g, '.').replace(/／/g, '/').replace(/\s+/g, '');
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(raw)) {
    raw = `${isPrivateHost(raw.split('/')[0]) ? 'http' : 'https'}://${raw}`;
  }
  const m = /^(https?):\/\/([^/?#]+)/i.exec(raw);
  if (!m) return { ok: false, reason: '地址要以 http:// 或 https:// 开头' };
  const scheme = m[1].toLowerCase();
  const authority = m[2];
  if (authority.includes('@')) return { ok: false, reason: '地址里不要带账号密码' };
  const hostPort = /^(\[[0-9a-f:]+\]|[a-z0-9.-]+)(?::(\d{1,5}))?$/i.exec(authority);
  if (!hostPort) return { ok: false, reason: '地址格式不对，例如 192.168.1.10:3000' };
  const host = hostPort[1].toLowerCase();
  if (!host.startsWith('[') && !/[a-z0-9]/.test(host)) {
    return { ok: false, reason: '地址格式不对，例如 192.168.1.10:3000' };
  }
  const port = hostPort[2];
  if (port !== undefined && (Number(port) < 1 || Number(port) > 65535)) {
    return { ok: false, reason: '端口号不对' };
  }
  return { ok: true, url: `${scheme}://${host}${port ? `:${port}` : ''}` };
}

/** 地址是不是内网的（用于界面上给「家里」「外面」的默认名字和风险提示）。 */
export function isPrivateUrl(url: string): boolean {
  return isPrivateHost(url.replace(/^https?:\/\//i, ''));
}

/** hostPort：主机名，可以带端口。 */
function isPrivateHost(hostPort: string): boolean {
  const host = hostPort.startsWith('[') ? hostPort : hostPort.replace(/:\d*$/, '');
  return PRIVATE_HOST_RE.test(host);
}

export function defaultServerLabel(url: string): string {
  return isPrivateUrl(url) ? '家里（局域网）' : '外面（隧道）';
}

/** 显示用：去掉协议。 */
export function displayHost(url: string): string {
  return url.replace(/^https?:\/\//i, '');
}

export function sanitizeWriterConfig(patch: Partial<WriterConfig> | null | undefined): WriterConfig {
  const seen = new Set<string>();
  const servers: WriterServer[] = [];
  const list = Array.isArray(patch?.servers) ? patch!.servers : [];
  for (const s of list) {
    if (!s || typeof s !== 'object') continue;
    const check = normalizeServerUrl(typeof s.url === 'string' ? s.url : '');
    if (!check.ok || seen.has(check.url)) continue;
    seen.add(check.url);
    const id = typeof s.id === 'string' && s.id ? s.id : `srv_${servers.length}_${check.url.length}`;
    const label = typeof s.label === 'string' ? s.label.trim().slice(0, 20) : '';
    servers.push({ id, label, url: check.url });
    if (servers.length >= MAX_SERVERS) break;
  }
  const lastGoodId =
    typeof patch?.lastGoodId === 'string' && servers.some((s) => s.id === patch!.lastGoodId)
      ? patch!.lastGoodId
      : null;
  return { servers, lastGoodId };
}

/** 连接时的尝试顺序：上次连通的排最前，其余按用户排的顺序。 */
export function orderedServers(config: WriterConfig): WriterServer[] {
  const good = config.servers.find((s) => s.id === config.lastGoodId);
  return good ? [good, ...config.servers.filter((s) => s !== good)] : [...config.servers];
}

/** 电脑端告诉手机的隧道地址，手机自动维护的那一条（用户手加的地址永远不碰）。 */
export const TUNNEL_AUTO_ID = 'srv_tunnel_auto';
export const TUNNEL_AUTO_LABEL = '外面（隧道·自动）';

/**
 * 把电脑端报来的隧道地址合进配置。返回 null = 不用改。
 * 只认合法的 https 地址；已经是用户手加的某条就不重复加；
 * 已有自动条目就只换它的 url（上次连通的若正是它则清掉）；没有就追加（满了不加）。
 */
export function applyTunnelUrl(config: WriterConfig, tunnelUrl: string | null): WriterConfig | null {
  if (typeof tunnelUrl !== 'string' || !/^https:\/\//i.test(tunnelUrl.trim())) return null;
  const check = normalizeServerUrl(tunnelUrl);
  if (!check.ok || !check.url.startsWith('https://')) return null;
  const url = check.url;
  const auto = config.servers.find((s) => s.id === TUNNEL_AUTO_ID);
  if (auto?.url === url) return null;
  if (config.servers.some((s) => s.id !== TUNNEL_AUTO_ID && s.url === url)) return null;
  if (auto) {
    return {
      servers: config.servers.map((s) => (s.id === TUNNEL_AUTO_ID ? { ...s, url } : s)),
      lastGoodId: config.lastGoodId === TUNNEL_AUTO_ID ? null : config.lastGoodId,
    };
  }
  if (config.servers.length >= MAX_SERVERS) return null;
  return {
    servers: [...config.servers, { id: TUNNEL_AUTO_ID, label: TUNNEL_AUTO_LABEL, url }],
    lastGoodId: config.lastGoodId,
  };
}

export function newServerId(): string {
  return `srv_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
}

/** 读地址配置。一条地址都没有（第一次用、读坏了、全删了）时填上家里的局域网地址。 */
export async function loadWriterConfig(gateway: SettingsGateway): Promise<WriterConfig> {
  try {
    const raw = await gateway.read();
    if (!raw) return withHomeDefault(DEFAULT_WRITER_CONFIG);
    return withHomeDefault(sanitizeWriterConfig(JSON.parse(raw) as Partial<WriterConfig>));
  } catch {
    return withHomeDefault(DEFAULT_WRITER_CONFIG);
  }
}

export async function saveWriterConfig(gateway: SettingsGateway, config: WriterConfig): Promise<void> {
  await gateway.write(JSON.stringify(sanitizeWriterConfig(config)));
}
