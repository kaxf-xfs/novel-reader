/**
 * 假的封面文件系统（内存里一张表）：测试用，不碰真文件、不发真请求。
 */

import type { CoverFiles } from '../localCovers';

export interface FakeDownload {
  /** 落盘多少字节。 */
  bytes?: number;
  /** 是不是一张解得开的图。 */
  decodable?: boolean;
  /** 下载直接失败（404 / 断网）。 */
  fail?: boolean;
}

export interface FakeCoverFiles extends CoverFiles {
  /** 现在目录里有哪些文件（排过序）。 */
  names(): string[];
  /** 预先放一个文件。 */
  put(name: string, decodable?: boolean): void;
  /** 每次下载的 url 和请求头。 */
  downloads: Array<{ url: string; headers: Record<string, string>; name: string }>;
}

export function createFakeCoverFiles(respond: (url: string) => FakeDownload = () => ({})): FakeCoverFiles {
  const files = new Map<string, { bytes: number; decodable: boolean }>();
  const downloads: FakeCoverFiles['downloads'] = [];
  return {
    downloads,
    names: () => Array.from(files.keys()).sort(),
    put: (name, decodable = true) => {
      files.set(name, { bytes: 200_000, decodable });
    },
    list: async () => Array.from(files.keys()),
    uri: (name) => `file:///docs/covers/${name}`,
    async download(url, headers, name) {
      downloads.push({ url, headers, name });
      const r = respond(url);
      if (r.fail) throw new Error('UnableToDownload');
      const bytes = r.bytes ?? 200_000;
      files.set(name, { bytes, decodable: r.decodable ?? true });
      return bytes;
    },
    canDecode: async (name) => files.get(name)?.decodable === true,
    async rename(from, to) {
      const f = files.get(from);
      if (!f) throw new Error('missing');
      files.delete(from);
      files.set(to, f);
    },
    async remove(name) {
      files.delete(name);
    },
  };
}
