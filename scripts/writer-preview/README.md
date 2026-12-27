# AI 写作功能区的预览和验证工具（开发用，不进 App 包）

不上真机也能看界面、验逻辑。三样东西：

| 工具 | 干什么 | 会不会碰真后端 |
|---|---|---|
| `scripts/writer-preview/` | 用假后端把功能区各界面、各状态摆出来，无头浏览器按 390×844 截图 | 不会 |
| `scripts/writer-e2e/readonly.ts` | 拿真 ai-writer 的数据走一遍读取和状态推断，只发 GET | 只读 |
| `scripts/writer-e2e/run.ts` | 新建一个「测试·手机端」存档，真写一章、出一批卡，中途故意掐两次线 | **会触发生成、花钱**（一章约几美分） |

## 准备

预览要的三个包不写进 `package.json`（App 本身不用它们），临时装：

```bash
npm i --no-save react-native-web@^0.21 react-dom@19.2.3 esbuild
```

不想动项目的 `node_modules`（例如 worktree 里的 `node_modules` 是指向主仓库的链接）：装到临时目录，打包时用 `PREVIEW_DEPS` 指过去（不要装 react，只能用项目自己那一份）：

```bash
mkdir -p /tmp/wp-deps && cd /tmp/wp-deps && echo '{"private":true}' > package.json
npm i --legacy-peer-deps react-native-web@^0.21 react-dom@19.2.3 esbuild
PREVIEW_DEPS=/tmp/wp-deps/node_modules node scripts/writer-preview/build.mjs <临时目录>/preview
```

## 界面预览 + 截图

```bash
node scripts/writer-preview/build.mjs <临时目录>/preview          # 打包
node scripts/writer-preview/shoot.mjs <临时目录>/preview <截图目录>  # 全部场景
node scripts/writer-preview/shoot.mjs <临时目录>/preview <截图目录> 08-story 12-story   # 只截名字里带这些的
```

- 场景表在 `shoot.mjs` 的 `SHOTS`：`scene=`（哪个界面 / 状态）、`theme=`（阅读主题）、`font=`、`do=`（进场后自动做的动作：`click:<testID>`、`show:<testID>`（把这个元素滚进屏幕，首页这类没有列表 testID 的页面用）、`end`、`top`、`pos:<像素>`、`wait:<毫秒>`、`hold:<假后端停在哪一步之前>`、`tap`（点屏幕正中那块正文，像读者点出底栏））。另有 `sname=`（换存档名，看顶栏截断）、`w=375&h=667`（换一台手机的尺寸，默认 390×844）、`long=1`（章节写成真实长度，七十多段）、`real=1`（首页书名换成电脑上真在写的几本，用来看定稿封面）、`step=<毫秒>`（假后端每一步的间隔）、`lag=<毫秒>`（每个 GET 晚这么久回，模拟隧道）、`mvcp=1`（见下一节）。
- 想自己点着看：浏览器打开 `<临时目录>/preview/index.html?scene=home&anim=1`（`anim=1` 保留动画；截图时动画是一步到位的，因为无头浏览器里帧走得慢）。
- 截图用独立的浏览器配置目录、静音、无窗口。机器忙时一张可能要等一两分钟；用 `SHOT_TIMEOUT_MS` 调单张超时。**被强行中断后如果后面每张都卡住**，多半是留下了占着配置目录的浏览器进程，结束掉命令行里带 `writer-preview-chrome-profile` 的 `chrome.exe` 即可。
- 预览里的字体是这台电脑上最接近的替身（没有苹方和 Songti SC），只用来看版面，字形以真机为准。

## 滚动回归：章末往下翻行动卡会不会被拉回

```bash
node scripts/writer-preview/jump-repro.mjs <临时目录>/preview
```

用无头 Chrome（远程调试协议，无窗口、静音）按真机操作走三条路径：新档写完第一章后往下翻卡片、第二次进存档回到上次位置后往下滑、点开一张卡再往下滑。每条打印读者滑到哪、最后停在哪、中间有没有「程序发起的滚动」和「自动修正」；被拉走超过 40px 就以退出码 1 结束。

网页本身不实现 `maintainVisibleContentPosition`，`mvcp-emu.ts` 照 RN 源码（`RCTScrollViewComponentView.mm`）模拟 iOS 上它的行为，只在列表组件真的传了这个属性时生效。它是模型不是真机：网页里虚拟列表的 onLayout 只在尺寸变化时触发，修正量和真机不同，只用来看「有没有、在什么时候」。

## 只读验证

```bash
npx esbuild scripts/writer-e2e/readonly.ts --bundle --platform=node --outfile=<临时目录>/ro.cjs
node <临时目录>/ro.cjs http://localhost:3000 12     # 每本书看最近 12 个存档
```

输出只有数量和状态（各状态的存档数、章节数、取回的行动卡数、直写解析成功的轮数），不打印正文。脚本里有保险：发出任何非 GET 请求会直接报错。

## 端到端（会花钱）

```bash
npx esbuild scripts/writer-e2e/run.ts --bundle --platform=node --outfile=<临时目录>/e2e.cjs
node <临时目录>/e2e.cjs http://localhost:3000 <novelId> <报告输出.json>
```

它验证的是整套设计最要紧的一条假设：**手机断线后，后台照常把活干完，手机靠对账能接上**。写正文写到一半掐线一次，出卡刚开始再掐一次，最后换一个全新的控制器实例（相当于杀掉 App 重开）看能不能回到正确的状态。每一步的检查结果写进报告 JSON。只动它自己新建的存档，不会自己删。
