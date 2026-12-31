// 「已读图鉴」离线重跑：把 src/lib/ai 的生产代码（ensureSummaries → ensureCodex：抽取 → 合并 → 润色）
// 直接打包来跑，产出 codex JSON 供对照原文审。不抄提示词，测到的就是线上那一套。
//
// ⚠️ 会把样本书的正文发到你配置的模型服务（默认 DeepSeek）；只用你自己的 key；产出写到 --out 指定的目录。
//
// 用法（Git Bash，仓库根目录）：
//   node scripts/codex-audit/run.mjs build   --book <txt> --chapters 300 --out <目录>   # 章小结 + 图鉴
//   node scripts/codex-audit/run.mjs toc     --book <txt>                               # 只看章节索引
//   node scripts/codex-audit/run.mjs inspect --out <目录>                               # 图鉴 → 可读文本（含分组、入戏笔记）
//   node scripts/codex-audit/run.mjs dump    --book <txt> --chapters 300 --to <文件>    # 原文按索引分章导成 UTF-8，核对时检索用
//   node scripts/codex-audit/run.mjs variant --variant A|B|C --book <txt> --chapters 300 --from <基线目录> --out <目录>
//                                                                                        # 改法对比：复用基线的章小结，只重跑抽取 + 合并
//   node scripts/codex-audit/run.mjs replay-merge --out <目录> [--show 名字1,名字2] [--save <文件>] [--block 15] [--batch 5]
//                                                                                        # 不调模型：用现行代码把录下的抽取回包重新合并，和 codex.json 比
// 详见同目录 README.md。
//
// 依赖：esbuild 借用 scripts/ui-preview/node_modules 里那一份；在 worktree 里跑时用
// CODEX_AUDIT_REPO 指向装过依赖的主仓库（默认 D:/Games/novel-reader）。
import { existsSync, mkdirSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const depRepo = process.env.CODEX_AUDIT_REPO ?? 'D:/Games/novel-reader';
const candidates = [
  path.join(here, '..', 'ui-preview', 'node_modules', 'esbuild', 'lib', 'main.js'),
  path.join(depRepo, 'scripts', 'ui-preview', 'node_modules', 'esbuild', 'lib', 'main.js'),
];
const esbuildPath = candidates.find((p) => existsSync(p));
if (!esbuildPath) {
  console.error('找不到 esbuild：先到 scripts/ui-preview 里跑一次 npm install。');
  process.exit(1);
}
const { build } = await import(pathToFileURL(esbuildPath).href);
const tmpDir = path.join(os.tmpdir(), 'codex-audit-bundle');
mkdirSync(tmpDir, { recursive: true });
const outfile = path.join(tmpDir, `audit.bundle.${process.pid}.mjs`);
await build({
  // 默认打包 entry.ts；CODEX_AUDIT_ENTRY=blocked.ts 换成挡章兜底的实测（见该文件开头）。
  entryPoints: [path.join(here, process.env.CODEX_AUDIT_ENTRY ?? 'entry.ts')],
  bundle: true,
  platform: 'node',
  format: 'esm',
  outfile,
  logLevel: 'error',
  // iconv-lite 等 CJS 依赖里有 require('buffer')，ESM 包里要自己给一个 require。
  banner: { js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);" },
  nodePaths: [path.join(here, '..', '..', 'node_modules'), path.join(depRepo, 'node_modules')],
});
const mod = await import(`${pathToFileURL(outfile).href}?t=${Date.now()}`);
try {
  await mod.main(process.argv.slice(2));
} finally {
  rmSync(outfile, { force: true });
}
