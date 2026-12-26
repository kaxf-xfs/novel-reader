// 把 entry.tsx 连同 src/ 里的界面代码打成一个网页用的 bundle（out/bundle.js）。
// react-native 换成 react-native-web；用到的几个原生模块换成 stubs/ 里的替身。
import { build } from 'esbuild';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const nm = (p) => path.join(here, 'node_modules', p);
const stub = (f) => path.join(here, 'stubs', f);

await build({
  entryPoints: [path.join(here, 'entry.tsx')],
  bundle: true,
  outfile: path.join(here, 'out', 'bundle.js'),
  platform: 'browser',
  jsx: 'automatic',
  define: { 'process.env.NODE_ENV': '"development"', __DEV__: 'true', global: 'globalThis' },
  resolveExtensions: ['.web.tsx', '.web.ts', '.web.js', '.tsx', '.ts', '.js', '.json'],
  // 书封面等图片内联成 data URL：预览只加载 index.html + bundle.js 两个文件，省得管资源路径。
  loader: { '.jpg': 'dataurl', '.jpeg': 'dataurl', '.png': 'dataurl' },
  alias: {
    'react-native': nm('react-native-web'),
    // react 必须和 react-dom 是同一份，所以都指到这个目录自己装的那一份。
    react: nm('react'),
    'react-dom': nm('react-dom'),
    buffer: nm('buffer'),
    'expo-battery': stub('expo-battery.ts'),
    'expo-status-bar': stub('expo-status-bar.tsx'),
    'expo-file-system': stub('expo-file-system.ts'),
    'expo-document-picker': stub('expo-document-picker.ts'),
    'react-native-svg': stub('react-native-svg.tsx'),
  },
  logLevel: 'warning',
});
console.log('built → out/bundle.js');
