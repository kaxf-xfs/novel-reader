# 界面预览：不上手机，先看一眼

Windows 上跑不了 iOS 模拟器。这套脚本把阅读器的界面打成网页（react-native-web），
用无头浏览器按 390×844 的手机尺寸截图。改了界面，两分钟内能看到大概的样子。

**它能看的**：布局、间距、文字会不会被截断、配色、各主题下的对比。
**它看不了的**：字体（这里是微软雅黑，手机上是苹方或仓耳今楷）、滚动手感、手势。
这些仍然要在真机上确认。

## 用法（Git Bash）

```bash
cd scripts/ui-preview
npm install          # 只需一次，约 27 MB，装在本目录的 node_modules（已 gitignore）
node build.mjs       # 打包 → out/bundle.js
./shot.sh reader-dark settings-dark atlas-dark   # → out/<场景>.png
SIZE=375x667 ./shot.sh reader-dark-bar           # 换一台手机的尺寸 → out/reader-dark-bar@375x667.png
```

无头浏览器不出声、不弹窗。默认用 `C:\Program Files\Google\Chrome`，换别的用
`CHROME=/path/to/chrome ./shot.sh ...`。

## 场景

写法是 `场景-主题[-参数]`，主题是 `dark / black / paper / warmWhite / sepia / green`。

| 场景 | 看什么 |
|---|---|
| `reader-<主题>` | 完整的阅读页（精排全开） |
| `reader-<主题>-kai` | 同上，仓耳今楷 |
| `reader-<主题>-vol` | 阅读页，从卷首开始（看卷标题的居中版式、没有章名的章） |
| `reader-<主题>-bar` | 阅读页，点了一下正文：底部工具栏呼出的样子（在第一章，「上一章」置灰） |
| `reader-<主题>-barlast` | 同上，在最后一章（「下一章」置灰） |
| `reader-<主题>-barlong` | 同上，两千多章的长书（看工具栏中间「第几章 / 共几章」最长时会不会被截，配 `SIZE=320x568`） |
| `readeroff-<主题>` | 阅读页，精排全关（做对比用） |
| `settings-<主题>` | 排版面板 |
| `jump-<主题>` | 进度面板（含「全书地图」入口） |
| `atlas-<主题>` | 全书地图，读到第四卷（会自动停在在读的那一卷） |
| `atlas-<主题>-top` | 全书地图，读到第一卷（看头部的进度和节奏） |
| `atlas-<主题>-pick` | 全书地图，预览别的章节时的底栏 |
| `atlas-<主题>-nopace` | 全书地图，还没有阅读节奏数据时 |
| `atlasflat-<主题>` | 全书地图，没有分卷的书（按整百切） |
| `library-<主题>` | 书架（续读布局）：九本定稿封面 + 一本没有封面的占位 |
| `library-<主题>-cards` | 书架（卡片布局），同上 |
| `aierror-<主题>` | 问书面板出错卡（返回的是网页），「详情」已展开 |
| `aierror-<主题>-bad` | 同上，「返回的内容无法识别」+ 流式 / 普通请求两段诊断 |
| `aisettings-<主题>[-fallback\|-page]` | AI 设置，已点过「测试连接」：正常 / 流式失败改用整段 / 地址是网页 |

要加新场景：在 `entry.tsx` 的 `App()` 里加一个 `case`。示例文字请自己写，
不要贴真实小说的内容（截图会进仓库）。

## 几个坑

- 用到原生模块的地方（电量、状态栏、文件系统）在 `stubs/` 里有替身；`react-native-svg` 的替身直接画成浏览器自己的 `<svg>`，图标看得见。新界面引了
  别的原生模块时，照样子加一个替身，再到 `build.mjs` 的 `alias` 里登记。
- 动画在预览里一步到位（无头浏览器帧走得慢，不然会截到「升起到一半」）；想看动画，浏览器里打开 `index.html?anim=1#reader-dark-bar`。
- 预览窗口的可视高度比 844 小一截，「按屏幕高度决定要不要滚动」的逻辑在这里会比真机
  更容易触发。
- 问书面板的消息有 JS 驱动的浮入动画，无头浏览器的虚拟时间里常常停在透明度 0、截出来一片空白；
  `aierror` 场景用一段 CSS 把它定格到终点。新场景遇到「DOM 里有、截图里没有」先查动画。
- 这个目录不在 `tsc` 的检查范围内（`tsconfig.json` 的 `exclude`），也不参与 App 打包。
