# 入戏（和书中人物对话 / 写番外）的真模型实测

单测用假的模型服务，只能验管道：未读内容有没有外发、存档对不对、流式不通会不会退回整段。
**写出来的东西像不像这个人、够不够色、有没有编造没读到的情节**，只能真调模型、自己读。

这个工具不抄提示词：`run.mjs` 用 esbuild 把 `src/lib/roleplay/` 的生产代码直接打包来跑，
所以测到的就是线上那一套（原文选段、立小传、提示词、流式退回整段、出行动卡）。

> ⚠️ 会把样本书的正文发到你配置的模型服务；只用你自己的 key。
> 产出（小传、对话、番外全文、每次请求的原始内容）写在 `out/`，已 gitignore。

## 用法（Git Bash，仓库根目录）

```bash
node scripts/roleplay-eval/run.mjs list                       # 有哪些场景
node scripts/roleplay-eval/run.mjs chat-after                 # 对话，默认快档
node scripts/roleplay-eval/run.mjs story-foot --quality fine  # 番外，精档，两段 + 行动卡
node scripts/roleplay-eval/run.mjs chat-after --at "第二集 帝都篇 第一章:5"   # 换一个阅读位置
node scripts/roleplay-eval/run.mjs chat-after --dossier-only --store 新标签   # 只立小传
node scripts/roleplay-eval/run.mjs story-foot --ideas         # 顺带出几个由头灵感
node scripts/roleplay-eval/run.mjs cost                       # 累计花了多少
```

- `--quality fast|fine`：文笔档（对话默认快、番外默认精），和 App 里的开关是同一个。
- `--store 标签`：小传存在 `out/store/<标签>/`，同一个标签下重跑不用重立。改了立传提示词就换个标签，或加 `--fresh`。
- `--tag 名字`：产出文件名的前缀，方便留几版对比。
- `--book 路径`：换样本书（UTF-8 的 txt）。默认是 `D:/Games/ai-writer/docs/《风月大陆》.txt`，也可以用环境变量 `RP_EVAL_BOOK`。
- key：默认读 `D:/Games/API_KEY.txt` 里 `Deepseek(latest):` 那一行（可用 `DEEPSEEK_KEY_FILE` 换文件）。**不会打印，也不会写进产出。**
- 依赖：esbuild 借用 `scripts/ui-preview/node_modules` 里那一份，先在那个目录 `npm install` 一次。

场景写在 `entry.ts` 的 `SCENARIOS` 里：读到哪、对方是谁、读者代入谁（书里的人或自己设的）、读者依次说的话
（`@open` = 请对方先开口；番外里 `@card:N` = 点第 N 张行动卡）。

## 每次跑完看什么

终端会打印每一轮的字数、出第一个字的等待、总用时，每次请求的 token 数和按标价估的花费，以及
**防剧透自查**：场景里列的「读者还没读到的词」，在这次发出去的所有请求和全部产出里都不该出现
（会先确认这些词在已读范围里确实没出现过）。它只能抓「点名的词」，抓不到模型自己编出来的后续——那要读。

读产出时照这几条挑：

1. **像不像**：称呼、口头的腔调、脾气，对着小传和原文看。
2. **事实**：已经发生的事有没有说错、装作不知道；读者没读到的事有没有冒出来；读到的地方正悬着的事，有没有替书编结果。
3. **色不色**：读者动了手，有没有写出摸到了什么、那里什么样；是不是用「那处」「那东西」糊弄；要她做的事有没有真做起来。
4. **番外**：由头点的那件事是不是这一段的正事（还是沾一下就去做别的）；末尾是不是自己写到了睡下、离开；读者只走了一步（比如两人碰面），正文有没有替读者走到用强、关系翻转（`story-roommate` 第二段专测这个）；镜头有没有钻进对方心里。
5. **行动卡**：四张是不是四件不同的事；有没有把对方的反应、结果预先写死。

## 实测定下来的事（2026-12，《风月大陆》第二章）

| | 模型 | 等待 | 一次花费 |
|---|---|---|---|
| 立小传 | Pro + 低强度思考 | 约 50 秒（两个人并着立） | 每人约 $0.006–0.01 |
| 对话 · 快 | Flash + 思考 | 1–2 秒出字，3–6 秒写完 | 约 $0.0002（缓存命中后） |
| 对话 · 精 | Pro + 低强度思考 | 5–18 秒出字 | 约 $0.002 |
| 番外 · 快 | Flash + 思考 | 约 40 秒一段 | 约 $0.002 |
| 番外 · 精 | Pro + 高强度思考 | 60–100 秒一段 | 约 $0.01 |
| 行动卡 | Pro，不思考（12-27 起，之前 Flash） | 约 5–10 秒 | 约 $0.002 |

改 `engine.ts` 的 `resolveModel` 或 `prompts.ts` 之后，至少把 `chat-after` 和 `story-foot` 各跑一遍再读一遍。
