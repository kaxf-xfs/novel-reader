# 创作区章节页顶栏：本章字数 + 本章阅读进度

> **12-26 晚已改版**：单独的一行「本章 N 字 · 已读 N%」按用户意见并进了导航栏副标题（「存档 · 第 n 章 · N 字 · N%」），细进度条挪到导航栏底边；下面「顶栏多一行」的描述已过时，现状见 `2026-12-26-story-nav.md`。字数、进度的算法没变。

2026-12-26 · 分支 `agent/nr-story-header`（worktree）· 没有 push，没有合并，没有发 OTA，没有改 `D:/Games/ai-writer`，没有加原生模块（全部 JS，能走 OTA）

## 结论

- 创作区章节页（`StoryScreen`）顶栏的书名 / 存档 · 第几章下面加了一行：左边「**本章 3,412 字**」，右边「**已读 44%**」，下面一条 2pt 细进度条（主色填充）。配色跟阅读主题走（字用顶栏副标题同一档 `palette.muted`，进度条用 `palette.accent`），和阅读区的百分比风格一致。375pt 宽度也排得下（见截图 63）。
- **本章字数**：按中文习惯只数汉字、英文字母和数字（含全角），不算空白、标点、Markdown 符号和表情。改的是写作区共用的 `countChars`，所以章名下面那一行、目录、进度卡、旧版直写里的字数也一起统一成这个数（顶栏的数和章名下面的数一定对得上）。章节字数包含首行章名（和章名下面那一行同一个数）。
- **本章阅读进度**：纯函数 `chapterReadPercent`。正文顶部贴到屏幕顶 = 0%；往下滚线性增长；正文最后一行滚到屏幕底 = 100%，再往下翻章末行动卡区域保持 100%（行动卡、进度卡、待审面板等收尾区不算正文）；一章短到一屏放得下直接算 100%。切章后清空旧位置从 0% 重新算。
- **不改滚动行为**：顶栏那一行在 FlatList 外面，百分比的状态只放在 `StoryMeta` 小组件里（父组件通过 ref 更新），滚动中不会让整个 StoryScreen / FlatList 重画；列表仍然没有 `maintainVisibleContentPosition`，没有新增任何自动滚动。
- **验证**：`npx tsc --noEmit` 无错；全量 `npx jest` **102 个文件通过、1 个跳过（缺 `reference/` 真实小说样本的那几个）；1141 个用例通过、98 个跳过、0 失败**。新增 2 个测试文件 + 1 个改过的测试文件（见「测试」）。界面截了 3 张主图 + 3 张补充图。**真机没验**（见末尾「结论范围」）。

## 改了什么

| 文件 | 改动 |
|---|---|
| `src/lib/writer/chapterProgress.ts`（新） | `chapterReadPercent`（进度计算）、`storyGroups` / `groupKeyOf`（把故事页列表项按章分组，`intent` 走项跳过） |
| `src/lib/writer/markdown.ts` | `countChars` 改成「汉字 + 字母数字」计数；新增字符判定（基本汉字、扩展 A / B～F、兼容汉字、〇、半角/全角字母数字） |
| `src/writer/ui.tsx` | `NavBar` 加可选 `meta` 行（在标题 / 副标题下面，整条导航栏高度随内容长高；其他没传 `meta` 的页面外观不变，只是把原来的一行拆成外层 + 固定 44pt 的 `navRow`） |
| `src/writer/screens/StoryScreen.tsx` | 顶栏 `meta` 一行（`StoryMeta`：本章字数 / 已读百分比 / 细进度条）；量列表项位置（`CellRendererComponent`）；按章分组和当前章；滚动 / 布局 / 流式长度变化时重算进度；切章重算；`onViewableItemsChanged` 同步当前章分组 |
| `src/lib/writer/__tests__/chapterProgress.test.ts`（新） | 进度纯函数 + 分组的单测（10 个） |
| `src/lib/writer/__tests__/options-markdown.test.ts` | 补 `countChars` 的标点 / 字母数字 / 全角 / 表情 / 空值用例 |
| `src/writer/__tests__/story-header.test.tsx`（新） | 顶栏集成测试 4 个：顶部→一半→底部、切章重算、长章读前文的估算过渡、流式草稿在顶上时字数跟着走 |
| `scripts/writer-preview/entry.tsx`、`shoot.mjs`、`build.mjs`、`README.md` | 预览工具：加 `pos:<像素>` 动作；加 `60/61/62-story-header-*` 三个场景；`build.mjs` 给封面图加 dataurl loader（主仓库 12-25 加了封面图，原预览打包会因 .jpg 报错）；README 补 `pos` 说明 |

**旧版直写（`DirectPlayScreen.tsx`）没有加**：它的顶栏是「档名 + 轮数 · 模型 · 花费」，是一轮一轮的直写，没有「第几章 / 本章」这个概念，也没有读正文到章末行动卡这种结构——和章节页不是同一个顶栏，按任务说明「没有就不加」处理。

## 字数怎么算

`src/lib/writer/markdown.ts` 的 `countChars`：

- 数：`0-9 A-Z a-z`、全角 `０-９ Ａ-Ｚ ａ-ｚ`、汉字（基本区、扩展 A、扩展 B～F、兼容汉字、`〇`）。
- 不数：空白、换行、中文/英文标点（`，。！？；：、“”‘’（）《》——……·` 等）、Markdown 符号（`* # > \` _ -`）、emoji。
- display 一律走 `formatCharCount`：不到 1 万写成「3,412 字」，过万写成「4.1 万字」——和原有风格一致。
- 顶栏取的是列表里章名行（`head.chars`）上的同一个数：已存好的章节是 `countChars(chapter.body)`，正在写的草稿是 `countChars(draft.text)`（流式每来一段，草稿的 head item 和顶栏字数一起变）。章名本身算在字数里，和章名下面那一行一致。

## 进度怎么算

### 公式（`chapterReadPercent`）

输入：当前滚动位置 `scrollY`、列表可视高度 `viewportH`、本章正文起点 `bodyStart`、正文终点 `bodyEnd`（都是列表内容坐标里的 pt）。

- 正文高度 `span = bodyEnd - bodyStart`。
- `span <= viewportH`（一屏放得下）：直接 **100%**。
- 可滚范围 `maxScroll = bodyEnd - viewportH`。
- `scrollY <= bodyStart`：0%；`scrollY >= maxScroll`：100%；否则 `round((scrollY - bodyStart) / (maxScroll - bodyStart) * 100)`。
- 还没量到正文范围（刚切章、列表还没排版）返回 `null`，界面先显示 0%。

也就是说：正文顶贴屏幕顶是 0%，滚到正文最后一行贴到屏幕底是 100%；章末的 `ListFooterComponent`（行动卡 / 进度卡 / 待审面板 / 失败面板等）不算进正文长度。列表在章末时滚动位置已经超过 `maxScroll`，进度夹在 100%。

### 正文起止位置从哪来

- **起点 `bodyStart`**：本章第一项（通常是 `c{N}-head` 章名行）的 `layout.y`；第一组还没量到时用 `headerH（列表顶上「上一章」入口的高度）+ contentContainer 的 paddingTop` 兜底。
- **终点 `bodyEnd`**：
  1. 本章是列表最后一组（最新已存章节，或正在写 / 待点头的草稿）：`contentH - paddingBottom - footerH`——章末收尾面板高度直接扣掉，所以正文一写完、面板一出现就是 100%；草稿流式变长时 `contentH` 跟着变，进度跟着重算。
  2. 后面还有一章时：下一章第一项的 `layout.y`。
  3. 下一章还没排进 FlatList 窗口（长章读前文、或者在写下一章时回看上一章）：如果本章最后一个正文块已经量到了，就用它的底部；否则用 `estimateBodyHeight`——拿本章已经量到位置的段落算平均「每字多高」，乘全章字数，加上量到的章名高度和分隔线高度，估出终点。等下一章章名或最后一个段落量到后自动换成精确值。这是为了让比较长的前文章不会在上半截一直卡在 0%。

### 位置怎么量、为什么不拖慢滚动

- `FlatList` 传了自定义 `CellRendererComponent`：只包一层 `View`，在 `onLayout` 里记下 `(item.key → { y, height })`，然后照常调用 FlatList 给的 `onLayout`（VirtualizedList 自己排列表用的就是同一套 cell layout 坐标，等于不改变它的度量）。`geomRef` 是 ref，不触发重画；`jumpTo` 切章时清空（旧列表的位置作废），新的一章从 0% 重新算。
- 当前章：`onViewableItemsChanged` 里除了原来的 `topChapter`，再记一个 `topGroup`（从 key 前缀取 `c<N>`）；列表数据里某一章不存在时退回第一组。`StoryMeta` 用 `key={listKey:activeGroup.key}`，切章 / 重排时整个小组件重挂，初始值就是按新章算出的百分比，不会闪旧值。
- 重算时机：`onScroll`（原有 64ms 节流里加一次纯算术）、FlatList `onLayout`（拿可视高度）、`onContentSizeChange`、`contentH` / `footer` 的 `onLayout`、每个 cell 的 `onLayout`、`activeGroup` 变化。全部只改 `StoryMeta` 内的 `pct` state（通过 `useImperativeHandle` 的 `setPercent`），`StoryScreen` 本身在这个过程里不 setState；所以滚动 / 流式期间不会连带 FlatList 重画、不引入新的回拉或卡顿。
- 顶栏那一行在 `NavBar` 的 `meta` 里，不在 FlatList 内容里：它的出现 / 内容变化不会顶动正文。进度条宽度用百分比，数字用 `tabular-nums`，字数从 `999` 变 `1,000` 时右边百分比也不会左右跳。

### 流式生成、切章

- 正在写的新章用 `c{last+1}-*` 的 key 从一开始就排在正文后面（12-25 第二轮修的那条不变）；它在列表最后一组，正文终点走 `contentH - paddingBottom - footerH`，进度卡高度变化会触发 `footer.onLayout` 重算，正文每来一批字 `onContentSizeChange` 重算。
- 字数取草稿章名行上的 `chars`（`countChars(draft.text)`），随流式更新；预览里截图 64 显示顶栏「本章 189 字」、进度「已读 100%」（滚到正在写的末尾），和进度卡上的「正在写正文 · 189 字」一致。
- 切章（目录、上一章 / 下一章、列表顶上「上一章」、「回到最新」）都走 `jumpTo`：清空 `geomRef`、`contentH`、`footerH`、`topGroup`，列表换 key 重排，顶栏按新一章重新算；「跳到章首」从 0% 开始，「回到最新末尾」落下后是 100%。

## 测试

- `npx tsc --noEmit`：退出码 0，无错误。
- `npx jest`（全仓库）：**102 passed, 1 skipped（103 files）；1141 passed, 98 skipped, 0 failed**。跳过的是要 `reference/` 真实小说样本的编码 / 导入测试（worktree 里没有样本），和这次改动无关。
- 写作模块：新增 / 改动的用例
  - `src/lib/writer/__tests__/chapterProgress.test.ts`：顶部 0、25/50/75、正文底 100、翻过行动卡仍 100、四舍五入与夹紧、一屏短章 100、未量到范围返回 null、`storyGroups` / `groupKeyOf`。
  - `src/lib/writer/__tests__/options-markdown.test.ts`：`countChars` 标点不算、英文 / 全角字母数字算、Markdown 符号不算、emoji / 空白不算、空 / undefined 为 0。
  - `src/writer/__tests__/story-header.test.tsx`（新，4 个）：
    1. 当前章字数正确；滚动从 0% → 50% → 正文底 100%，继续翻行动卡保持 100%（正文末 = contentSize − paddingBottom − footer 高）。
    2. 目录切到第 1 章后字数 / 进度按第 1 章重算、回到 0%；`onViewableItemsChanged` 滑到第 2 章后换成第 2 章的字数和进度。
    3. 读前文长章、下一章还没量到时先按已排出的段落估正文终点（不会卡在 0%），量到下一章后换成精确值。
    4. 写下一章（`holdBefore('critic')`）时把草稿章滚到顶上，顶栏字数等于草稿正文的 `countChars`，进度正常显示。
- 12-25 的回归：`story-nav.test.tsx` 12 个照旧全过（列表没有 `maintainVisibleContentPosition`；停在行动卡上刷新 / 对账不调任何滚动；写的时候进度卡不在列表里、草稿 key 就是 `c{N}-*`；出卡后「走向」留在前面；切章 / 回到最新）。

## 截图

用仓库的写作区预览（假后端 + 无头 Chrome，390×844，2 倍像素）截的。说明：仓库里的 `scripts/ui-preview` 只覆盖阅读页 / 排版 / 进度 / 全书地图 / 书架；章节页（创作区）的对应工具是 `scripts/writer-preview`，这次用它截，并给它补了 `pos:<像素>` 动作和三个场景（`shoot.mjs` 的 `60-` 到 `62-`）。字体是电脑上的替身，只看版面。

| 截图 | 内容 |
|---|---|
| `/tmp/nr-story-header/60-story-header-top.png` | 顶部：`本章 1,866 字` · `已读 0%` |
| `/tmp/nr-story-header/61-story-header-mid.png` | 读到一半：`本章 1,866 字` · `已读 42%`（长章 `long=1`，滚到 2200px） |
| `/tmp/nr-story-header/62-story-header-bottom.png` | 读到底 / 章末行动卡：`本章 1,866 字` · `已读 100%` |
| `/tmp/nr-story-header/63-se375-mid.png` | 补充：375pt 宽（iPhone SE）下顶栏三行排得下，不换行、不挤 |
| `/tmp/nr-story-header/64-writing-stream.png` | 补充：正在写新章（流式），顶栏「本章 189 字」跟进度卡上的字数一致，已读 100%（停在正在写的末尾） |
| `/tmp/nr-story-header/65-paper-mid.png` | 补充：纸白主题下顶栏配色 / 进度条 |

Windows 路径：`C:\Users\arthu\AppData\Local\Temp\nr-story-header\`（Git Bash 的 `/tmp` 就是这个目录）。截图不进仓库。

重出方法（依赖装在临时目录，见 `scripts/writer-preview/README.md`）：

```bash
PREVIEW_DEPS=<临时目录>/node_modules node scripts/writer-preview/build.mjs /tmp/nr-story-preview
node scripts/writer-preview/shoot.mjs /tmp/nr-story-preview /tmp/nr-story-header 60-story-header 61-story-header 62-story-header
```

截图里自查过：顶栏「本章 1,866 字」和章名下面那行 `1,866 字` 一致；标题、副标题、字数 / 百分比三行没有互相挤；42% 时进度条填充到约四成；100% 时整条亮起；浅色纸白主题下小字和进度条看得清。

## 没动 / 取舍 / 需要知道的

- **12-25 两轮修过的东西没动**：仍没有 `maintainVisibleContentPosition`；没有新增 `scrollToEnd` / `scrollToOffset`；顶栏在列表外面；滚动监听只多了一小段纯算术和 `StoryMeta` 局部刷新。
- **字数算法改了所有写作区的显示**：`countChars` 从「去掉空白 / Markdown 符号后的字符数（标点也算）」改成「只数汉字 + 字母数字」。所以章名下面那行、目录里的总字数 / 每章字数、进度卡「正在写正文 · N 字」、旧版直写的字数统计，数字都会比以前少（少的就是标点和符号）。这是为了让顶栏和章名下面那一行对得上，也符合任务里的中文习惯。**电脑网页端（ai-writer）的字数统计没改**，仍是旧算法（含标点），如果之后要对齐可以再改那边。
- 进度条的 2pt 高度、文档里的 `已读 N%` 文案是按现有阅读区和写作区视觉定的；如果用户希望只显示「44%」不要「已读」，改 `StoryMeta` 里一行字就行。
- 预览的 61 中用 `pos:2200` 定位到读到一半的截图；这个像素值是针对预览里 `long=1` 假数据定的，虚拟列表滚动后内容高度会重新估算，所以预览工具里另加的 `mid` 二分/小步滚在无头浏览器的虚拟时间下读数不准，最后改成了固定像素动作（只影响预览脚本，不影响 App）。

## 结论范围

**真机上没有验证过**，以下是代码 + 单元测试 + 网页预览的结论：

- iOS 真机上 `CellRendererComponent` 的 `onLayout` 是否在每个段落排版、位置变化时都按预期回报（RN 的 `onLayout` 在看板 / 真机上的实际行为和网页 ResizeObserver 不完全一样）；长章读前文时「估算终点 → 精确终点」的切换在真机上会不会被肉眼看出一次小幅跳动。
- 真机滚动的手感和 `refreshProgress` 的调用频率（每 64ms 一次算术 + 小组件 setState）会不会有任何可感知的影响；真机键盘 / 安全区（顶部刘海、底部 Home 条）下顶栏多一行后的整体高度和留白。
- 顶栏多一行在真机字体（苹方 / 仓耳今楷 / 宋体）和不同字号设置下是否仍然不换行；375pt 只在网页预览里看过，没有在真机 iPhone SE 上看过。
- 进度条在主电视 / 暗夜 / 纯黑 / 暖白 / 米黄 / 护眼六种主题下的对比度：只看过暗夜和纸白两种的截图。
- 正在写时 Auto-scroll 到末尾后顶栏从上一章切到草稿章、以及流式期间正文不断变长时百分比的实际观感（网页预览只能看静止截图）。
