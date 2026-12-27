// 把预览入口打成一个网页用的 JS（react-native → react-native-web）。
// 依赖是临时装的，不进 package.json：npm i --no-save react-native-web react-dom esbuild
// 也可以装在别处（不动项目的 node_modules），用 PREVIEW_DEPS=<那个目录的 node_modules> 指过来，见 README。
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '../..');
const deps = process.env.PREVIEW_DEPS ? resolve(process.env.PREVIEW_DEPS) : null;
const { build } = deps ? await import(pathToFileURL(resolve(deps, 'esbuild/lib/main.js')).href) : await import('esbuild');
const out = resolve(process.argv[2] ?? resolve(here, 'dist'));
mkdirSync(out, { recursive: true });

await build({
  entryPoints: [resolve(here, 'entry.tsx')],
  bundle: true,
  outfile: resolve(out, 'preview.js'),
  platform: 'browser',
  target: 'es2020',
  jsx: 'automatic',
  sourcemap: false,
  alias: { 'react-native': 'react-native-web' },
  resolveExtensions: ['.web.tsx', '.web.ts', '.web.js', '.tsx', '.ts', '.js', '.json'],
  define: { 'process.env.NODE_ENV': '"development"', __DEV__: 'true', global: 'window' },
  // 书封面图（书架界面引到了）内联进预览包，省得管资源路径（和 scripts/ui-preview 一样）
  loader: { '.js': 'jsx', '.jpg': 'dataurl', '.jpeg': 'dataurl', '.png': 'dataurl' },
  absWorkingDir: root,
  // 外置依赖：先在那里找 react-native-web / react-dom，react 等仍用项目自己的（只能有一份 React）
  nodePaths: deps ? [deps, resolve(root, 'node_modules')] : [],
  logLevel: 'warning',
});

const font = pathToFileURL(resolve(root, 'assets/fonts/CangEr-JinKai04.ttf')).href;
const css = `
  /* iOS 上的字体在这台电脑上没有：映射到最接近的本机字体，只为预览时版面接近 */
  @font-face { font-family: 'Songti SC'; src: local('Songti SC'), local('Source Han Serif SC'), local('Noto Serif SC'), local('STSong'), local('SimSun'); }
  @font-face { font-family: 'Songti SC'; font-weight: 600 700; src: local('Songti SC Bold'), local('Source Han Serif SC SemiBold'), local('Noto Serif SC SemiBold'), local('STZhongsong'), local('SimSun'); }
  @font-face { font-family: 'CangErJinKai04'; src: url('${font}'); }
  html, body, #root { height: 100%; margin: 0; }
  body { overflow: hidden; font-family: -apple-system, 'PingFang SC', 'Microsoft YaHei UI', 'Microsoft YaHei', sans-serif; -webkit-font-smoothing: antialiased; }
  #root { display: flex; }
  ::-webkit-scrollbar { display: none; }
`;

// 真正的界面在 frame.html 里；index.html 用一个 390×844 的 iframe 把它框成手机尺寸
// （无头 Chrome 的窗口有最小宽度，直接开窗口到不了 390）。
// 地址带 ?w=375&h=667 可以换一台手机的尺寸（shoot.mjs 会按它开同样大的窗口）。
writeFileSync(
  resolve(out, 'frame.html'),
  `<!doctype html>
<html lang="zh-CN">
<head><meta charset="utf-8" /><meta name="viewport" content="width=device-width, initial-scale=1" /><style>${css}</style></head>
<body><div id="root"></div><script src="preview.js"></script></body>
</html>
`,
);
writeFileSync(
  resolve(out, 'index.html'),
  `<!doctype html>
<html><head><meta charset="utf-8" /><style>html,body{margin:0;background:#111;overflow:hidden}iframe{display:block;border:0;width:390px;height:844px}</style></head>
<body><iframe id="phone"></iframe><script>var q = new URLSearchParams(location.search), f = document.getElementById('phone'); if (Number(q.get('w')) > 0) f.style.width = Number(q.get('w')) + 'px'; if (Number(q.get('h')) > 0) f.style.height = Number(q.get('h')) + 'px'; f.src = 'frame.html' + location.search;</script></body>
</html>
`,
);
console.log('built →', out);
