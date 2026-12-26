/**
 * AI 写作功能区的共享状态：后端地址配置、接口客户端、本地记忆、连接状态。
 *
 * 网络和落盘都是注入的（设备上是 XHR + 文件；测试和预览里是假的），
 * 功能区本身不直接依赖任何原生模块。
 */

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';

import type { SettingsGateway } from '../lib/settings/store';
import { WriterApi } from '../lib/writer/api';
import { WriterCache, memoryCacheFactory, type CacheGatewayFactory } from '../lib/writer/cache';
import { WriterClient } from '../lib/writer/client';
import {
  DEFAULT_WRITER_CONFIG,
  applyTunnelUrl,
  isPrivateUrl,
  loadWriterConfig,
  sanitizeWriterConfig,
  saveWriterConfig,
  type WriterConfig,
  type WriterServer,
} from '../lib/writer/config';
import { WriterError, toWriterError } from '../lib/writer/errors';
import { WriterMemory } from '../lib/writer/memory';
import type { Transport } from '../lib/writer/transport';

export interface WriterServices {
  transport: Transport;
  configGateway: SettingsGateway;
  memoryGateway: SettingsGateway;
  /** 本地缓存的落盘（不给就只在内存里缓存，重开 App 就没了）。 */
  cacheGateway?: CacheGatewayFactory;
  /** 所有地址都不通时查「手机能不能上网」。不给就用同一个传输层去取苹果的连通检查页。 */
  checkInternet?: () => Promise<boolean>;
  /** GET 失败重试前等多久（测试里调成 0）。 */
  retryDelaysMs?: number[];
}

const TUNNEL_SYNC_INTERVAL_MS = 10 * 60_000;

export type ConnStatus = 'idle' | 'checking' | 'online' | 'offline';

export interface Connection {
  status: ConnStatus;
  server: WriterServer | null;
  error: WriterError | null;
}

interface WriterContextValue {
  config: WriterConfig;
  /** 配置已经从磁盘读出来了。 */
  ready: boolean;
  setConfig: (next: WriterConfig) => void;
  api: WriterApi;
  client: WriterClient;
  memory: WriterMemory;
  cache: WriterCache;
  conn: Connection;
  /** 探一次路。返回连没连上。 */
  check: () => Promise<boolean>;
  /** 某个请求成功 / 失败后顺手更新连接状态（不另发请求）。 */
  noteResult: (error?: unknown) => void;
}

const Ctx = createContext<WriterContextValue | null>(null);

export function WriterProvider({ services, children }: { services: WriterServices; children: ReactNode }) {
  const [config, setConfigState] = useState<WriterConfig>(DEFAULT_WRITER_CONFIG);
  const [ready, setReady] = useState(false);
  const [conn, setConn] = useState<Connection>({ status: 'idle', server: null, error: null });
  const configRef = useRef(config);
  configRef.current = config;

  const persistLastGood = useRef((_: WriterServer) => {});

  const { client, api, memory, cache } = useMemo(() => {
    const c = new WriterClient({
      transport: services.transport,
      getConfig: () => configRef.current,
      onServerResolved: (s) => persistLastGood.current(s),
      checkInternet: services.checkInternet ?? WriterClient.internetChecker(services.transport),
      retryDelaysMs: services.retryDelaysMs,
    });
    return {
      client: c,
      api: new WriterApi(c),
      memory: new WriterMemory(services.memoryGateway),
      cache: new WriterCache(services.cacheGateway ?? memoryCacheFactory()),
    };
  }, [services]);

  // 隧道地址同步：同一条局域网地址 10 分钟内只取一次，同时只许一个在飞
  const tunnelFetchedAt = useRef(new Map<string, number>());
  const tunnelInFlight = useRef(false);

  const syncTunnel = (server: WriterServer) => {
    if (!isPrivateUrl(server.url) || tunnelInFlight.current) return;
    const last = tunnelFetchedAt.current.get(server.url);
    if (last !== undefined && Date.now() - last < TUNNEL_SYNC_INTERVAL_MS) return;
    tunnelFetchedAt.current.set(server.url, Date.now());
    tunnelInFlight.current = true;
    void (async () => {
      try {
        const { tunnelUrl } = await api.getMobileEndpoints();
        const next = applyTunnelUrl(configRef.current, tunnelUrl);
        if (!next) return;
        // 和 setConfig 一样落盘，但不作废探路结果：当前的局域网连接是好的
        const clean = sanitizeWriterConfig(next);
        configRef.current = clean;
        setConfigState(clean);
        await saveWriterConfig(services.configGateway, clean);
      } catch {
        // 可有可无：任何错误都安静跳过
      } finally {
        tunnelInFlight.current = false;
      }
    })();
  };

  persistLastGood.current = (server) => {
    setConn({ status: 'online', server, error: null });
    syncTunnel(server);
    if (configRef.current.lastGoodId === server.id) return;
    const next = { ...configRef.current, lastGoodId: server.id };
    configRef.current = next;
    setConfigState(next);
    void saveWriterConfig(services.configGateway, next);
  };

  useEffect(() => {
    let cancelled = false;
    void Promise.all([loadWriterConfig(services.configGateway), memory.ready()]).then(([loaded]) => {
      if (cancelled) return;
      configRef.current = loaded;
      setConfigState(loaded);
      setReady(true);
    });
    return () => {
      cancelled = true;
    };
  }, [services, memory]);

  const check = useCallback(async () => {
    if (configRef.current.servers.length === 0) {
      setConn({ status: 'idle', server: null, error: null });
      return false;
    }
    setConn((c) => ({ ...c, status: 'checking' }));
    try {
      const server = await client.resolve(true);
      setConn({ status: 'online', server, error: null });
      return true;
    } catch (e) {
      setConn({ status: 'offline', server: null, error: toWriterError(e) });
      return false;
    }
  }, [client]);

  const setConfig = useCallback(
    (next: WriterConfig) => {
      const clean = sanitizeWriterConfig(next);
      configRef.current = clean;
      setConfigState(clean);
      client.invalidate();
      void saveWriterConfig(services.configGateway, clean);
      if (clean.servers.length === 0) setConn({ status: 'idle', server: null, error: null });
    },
    [client, services],
  );

  const noteResult = useCallback(
    (error?: unknown) => {
      if (error === undefined) {
        const server = client.activeServer;
        if (server) setConn((c) => (c.status === 'online' && c.server?.id === server.id ? c : { status: 'online', server, error: null }));
        return;
      }
      const err = toWriterError(error);
      if (err.kind === 'unreachable' || err.kind === 'timeout' || err.kind === 'service-down' || err.kind === 'not-writer') {
        setConn({ status: 'offline', server: null, error: err });
      }
    },
    [client],
  );

  const value = useMemo(
    () => ({ config, ready, setConfig, api, client, memory, cache, conn, check, noteResult }),
    [config, ready, setConfig, api, client, memory, cache, conn, check, noteResult],
  );
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useWriter(): WriterContextValue {
  const v = useContext(Ctx);
  if (!v) throw new Error('useWriter must be used within a WriterProvider');
  return v;
}
