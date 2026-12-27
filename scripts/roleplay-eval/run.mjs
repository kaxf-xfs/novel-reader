// 入戏（和书中人物对话 / 写番外）的真模型实测。
//
// 和 ai-eval 不同：这里不抄提示词，而是用 esbuild 把 src/lib/roleplay 的生产代码直接打包来跑，
// 所以测到的就是线上那一套（选段、立传、提示词、流式退回整段）。
//
// ⚠️ 会把样本书的正文发到你配置的模型服务；只用你自己的 key；产出写在 out/（已 gitignore）。
//
// 用法（Git Bash，仓库根目录）：
//   node scripts/roleplay-eval/run.mjs <场景> [--quality fast|fine] [--tag 名字] [--book 路径] [--fresh]
//   node scripts/roleplay-eval/run.mjs list          # 列出场景
//   node scripts/roleplay-eval/run.mjs cost          # 看累计花费
//
// 依赖：esbuild 借用 scripts/ui-preview/node_modules 里那一份（先在那个目录 npm install 一次）。
import { existsSync, mkdirSync, rmSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const esbuildPath = path.join(here, '..', 'ui-preview', 'node_modules', 'esbuild', 'lib', 'main.js');
if (!existsSync(esbuildPath)) {
  console.error('找不到 esbuild：先到 scripts/ui-preview 里跑一次 npm install。');
  process.exit(1);
}
const { build } = await import(pathToFileURL(esbuildPath).href);
const outDir = path.join(here, 'out');
mkdirSync(outDir, { recursive: true });
// 每次运行各打各的包：可以几个场景并着跑。
const outfile = path.join(outDir, `eval.bundle.${process.pid}.mjs`);
await build({
  entryPoints: [path.join(here, 'entry.ts')],
  bundle: true,
  platform: 'node',
  format: 'esm',
  outfile,
  logLevel: 'warning',
});
const mod = await import(`${pathToFileURL(outfile).href}?t=${Date.now()}`);
try {
  await mod.main(process.argv.slice(2), { here, outDir });
} finally {
  rmSync(outfile, { force: true });
}
