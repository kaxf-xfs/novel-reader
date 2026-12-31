/**
 * 本地封面在设备上的落盘：`<documentDirectory>/covers/`，用 expo-file-system 57 的新接口
 * （File / Directory / Paths；下载是 `File.downloadFileAsync(url, file, { headers, idempotent })`）。
 * 能不能解码交给 RN 的 `Image.getSize`（读得出宽高就算能解）。
 */

import { Image } from 'react-native';
import { Directory, File, Paths } from 'expo-file-system';

import type { CoverFiles } from './localCovers';

export const COVERS_DIR = 'covers';
/** 等 Image.getSize 的最长时间：超过就当解不开（不能让一张坏图把下载卡死）。 */
const DECODE_TIMEOUT_MS = 10_000;

function dir(): Directory {
  return new Directory(Paths.document, COVERS_DIR);
}

function ensureDir(): Directory {
  const d = dir();
  if (!d.exists) d.create({ intermediates: true });
  return d;
}

function fileOf(name: string): File {
  return new File(dir(), name);
}

export function createExpoCoverFiles(decodeTimeoutMs: number = DECODE_TIMEOUT_MS): CoverFiles {
  return {
    async list() {
      const d = dir();
      if (!d.exists) return [];
      const names: string[] = [];
      for (const entry of d.list()) {
        if (entry instanceof File) names.push(entry.name);
      }
      return names;
    },

    uri: (name) => fileOf(name).uri,

    async download(url, headers, name) {
      ensureDir();
      const file = await File.downloadFileAsync(url, fileOf(name), { headers, idempotent: true });
      return file.size ?? 0;
    },

    canDecode(name) {
      const uri = fileOf(name).uri;
      return new Promise<boolean>((resolve) => {
        let done = false;
        const finish = (ok: boolean) => {
          if (done) return;
          done = true;
          clearTimeout(timer);
          resolve(ok);
        };
        const timer = setTimeout(() => finish(false), decodeTimeoutMs);
        try {
          Image.getSize(
            uri,
            (width, height) => finish(width > 0 && height > 0),
            () => finish(false),
          );
        } catch {
          finish(false);
        }
      });
    },

    async rename(from, to) {
      const target = fileOf(to);
      if (target.exists) target.delete();
      fileOf(from).rename(to);
    },

    async remove(name) {
      const file = fileOf(name);
      if (file.exists) file.delete();
    },
  };
}
