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
| `library-<主题>-local` | 书架（续读布局）：三本「电脑自动画的封面」（图 + 叠书名，其中一本书名很长）+ 一本定稿封面 + 一本占位 |
| `library-<主题>-localcards` | 同上，卡片布局 |
| `aierror-<主题>` | 问书面板出错卡（返回的是网页），「详情」已展开 |
| `aierror-<主题>-bad` | 同上，「返回的内容无法识别」+ 流式 / 普通请求两段诊断 |
| `aisettings-<主题>[-fallback\|-page]` | AI 设置，已点过「测试连接」：正常 / 流式失败改用整段 / 地址是网页 |
| `codexbar-<主题>[-pro\|-cap\|-both]` | 图鉴顶部状态条的挡章兜底那一行：有章没整理出来 / 只有换 Pro 做成的 / 换 Pro 到了上限 / 再加上抽取没整理全的 |
| `aisync-<主题>[-fail\|-busy\|-never]` | AI 设置滚到底的「数据同步」一节：刚同步成功 / 没同步上 / 正在同步 / 还没同步过 |

### 「入戏」的场景（`roleplayScenes.tsx`）

都是用摆好的状态直接渲染，不发请求。示例文字是为截图现写的一本不存在的书。

| 场景 | 看什么 |
|---|---|
| `readerbar-<主题>` / `readerbar-<主题>-ai` | 阅读页 + 两行底栏（功能行 5 个）；`-ai` 再点开「AI」，看问书面板顶栏的「入戏」入口。配 `SIZE=320x568` / `SIZE=375x667` 量窄屏 |
| `readerbar-<主题>-thumb*` | 单手手势进行到一半（按住拖、不松手，走 App 里真实的手势代码）：`thumbai` 问书面板顶部往下拖，`thumbset` 排版面板往下拖，`thumbjump` 进度面板往下拖，`thumbtoc` 目录从右边缘往左划，`thumbbook` 书签（不拖，看底部那一行）；`thumbaiedge` / `thumbsetedge` / `thumbjumpedge` 问书、排版、进度面板从右边缘往左划 |
| `rpcard-<主题>` / `rpcard-<主题>-long` | 人物卡底部的「问 AI」+「和 TA 入戏」；`long` 是名字很长时改成上下排 |
| `rpgate-<主题>` / `rpgate-<主题>-config` | 没同意外发 / 没配置 AI 时的引导 |
| `rphome-<主题>` | 首页，有存档。`-empty` 没有存档，`-loading` 读取中，`-broken` 有一档读不出来 |
| `rpnew-<主题>` | 新开一档（对话，已选对方）。`-blank` 什么都没选，`-story` 番外 + 由头灵感，`-ideas` 正在想由头（先立传），`-custom` 自己设一个人物，`-customtidy` 同上、滚到设定框下的「整理一下」，`-customtidied` 设定刚整理过（出「撤销」），`-customtidying` 正在整理，`-when` 挑时间点的那一页（从哪里起），`-early` 挑了更早的一章之后 |
| `rpchat-<主题>` | 对话页，聊了几轮。`-empty` 空档，`-dossier` 正在立传，`-thinking` 等对方开口，`-writing` 正在出字，`-error` 出错，`-stopped` 被停下，`-cut` 锁屏 / 切走时断了（接着写 / 重写），`-notice`「换一个写法」没换成，`-more`「更多」菜单，`-ask` 读远了再点开旧存档（顶上问要不要让 TA 知道后来的事），`-askmore` 同上、点开「更多」，`-preparing` 正在备小传（重立 / 挪时间点） |
| `rpstory-<主题>` | 番外页，正文开头。`-cards` 行动卡展开一张，`-writing` 正在写，`-dossier` 正在翻原文，`-cardsbusy` 正在出卡，`-nocards` 卡没出成，`-error` 这一段没写成，`-cut` 写到一半断了（接着写 / 从头重写），`-compose` 自己写一句，`-edit` 修改一张卡 |
| `rpdossier-<主题>` / `rpdossier-<主题>-none` | 人物小传页 / 还没立过 |

要加新场景：在 `entry.tsx` 的 `App()` 里加一个 `case`（入戏的加在 `roleplayScenes.tsx`）。示例文字请自己写，
不要贴真实小说的内容（截图会进仓库）。

## 几个坑

- 截图用的是无头浏览器的「虚拟时间」，弹簧动画和很短的淡入在里面经常走不完（底部浮层停在
  屏幕外、淡入的面板还是透明的）。`roleplayScenes.tsx` 开头把弹簧和 300ms 以内的过渡改成
  一步到位（对整个预览包生效；呼吸的圆点、骨架这类长的循环动画不受影响）。
- 网页里的弹层会自动聚焦第一个按钮并画出焦点框（手机上没有），截图前先 `blur()`。
- 用到原生模块的地方（电量、状态栏、文件系统、svg）在 `stubs/` 里有替身；svg 的替身直接画成
  浏览器自己的 `<svg>`，图标和关系图在截图里看得见。新界面引了
  别的原生模块时，照样子加一个替身，再到 `build.mjs` 的 `alias` 里登记。
- 动画在预览里一步到位（无头浏览器帧走得慢，不然会截到「升起到一半」）；想看动画，浏览器里打开 `index.html?anim=1#reader-dark-bar`。
- 预览窗口的可视高度比 844 小一截，「按屏幕高度决定要不要滚动」的逻辑在这里会比真机
  更容易触发。
- 模拟手势（`touchDragHold`）：无头浏览器的窗口有最小宽度（实测 491），比 390 的页面宽，App 读到的「屏宽」是窗口宽，
  所以右边缘起手按窗口宽度算；react-native-web 不认 `shadowOpacity`，边缘返回时页面的阴影会画成一条实心黑边，
  `thumb*` 场景用 CSS 换回 iOS 上的淡影。
- 问书面板的消息有 JS 驱动的浮入动画，无头浏览器的虚拟时间里常常停在透明度 0、截出来一片空白；
  `aierror` 场景用一段 CSS 把它定格到终点。新场景遇到「DOM 里有、截图里没有」先查动画。
- 这个目录不在 `tsc` 的检查范围内（`tsconfig.json` 的 `exclude`），也不参与 App 打包。
