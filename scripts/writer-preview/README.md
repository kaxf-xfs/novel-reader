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

## 界面预览 + 截图

```bash
node scripts/writer-preview/build.mjs <临时目录>/preview          # 打包
node scripts/writer-preview/shoot.mjs <临时目录>/preview <截图目录>  # 全部场景
node scripts/writer-preview/shoot.mjs <临时目录>/preview <截图目录> 08-story 12-story   # 只截名字里带这些的
```

- 场景表在 `shoot.mjs` 的 `SHOTS`：`scene=`（哪个界面 / 状态）、`theme=`（阅读主题）、`font=`、`do=`（进场后自动做的动作：`click:<testID>`、`end`、`top`、`wait:<毫秒>`、`hold:<假后端停在哪一步之前>`）。
- 想自己点着看：浏览器打开 `<临时目录>/preview/index.html?scene=home&anim=1`（`anim=1` 保留动画；截图时动画是一步到位的，因为无头浏览器里帧走得慢）。
- 截图用独立的浏览器配置目录、静音、无窗口。机器忙时一张可能要等一两分钟；用 `SHOT_TIMEOUT_MS` 调单张超时。**被强行中断后如果后面每张都卡住**，多半是留下了占着配置目录的浏览器进程，结束掉命令行里带 `writer-preview-chrome-profile` 的 `chrome.exe` 即可。
- 预览里的字体是这台电脑上最接近的替身（没有苹方和 Songti SC），只用来看版面，字形以真机为准。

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
