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
node scripts/roleplay-eval/cards-retest.mjs 标签 v3-1-story-threat-fine.requests.json   # 只重发出卡（见下）
node scripts/roleplay-eval/run.mjs story-threat --first-only                  # 只写由头那一段（看对方接不接，省第二段的钱）
node scripts/roleplay-eval/run.mjs story-threat --then "@card~叶天龙"          # 换掉第二步：点标题对得上的那张卡，或者直接写一句
node scripts/roleplay-eval/run.mjs story-threat --no-weigh                    # 对照：不先替对方算账（线上 12-28 前的样子）
```

- **只跑算账**（12-29 起，对照实验用）：`node scripts/roleplay-eval/run.mjs story-threat --weigh-only --store w1 --tag x1 --weigh-variant base,think,single,pair,tweak --n 30 --conc 6 --max-usd 1.2`。只算由头那一段的账，不写正文、不出卡；几组交错着发（同一时间、同一份小传），第 0 份各组先串行跑一遍把提示词放进 DeepSeek 的缓存（不这样一上来全并发，没有一次命中，每份贵五倍）。产出 `out/<标签>-weigh-<场景>.jsonl`（每份一行：最后交给正文的账、每一步原文、用时、花费、模型）和 `.md` 小结。组别的逻辑在 `src/lib/roleplay/weighCheck.ts`（线上没接）。`--max-usd` 看的是「账本原有 + 这次」，几个进程并着跑时各给各的份额。
  盲判：`node scripts/roleplay-eval/weigh-blind.mjs pack <目录> 包名=场景,场景 --split=包名:2` 去掉组名、打乱、分包（目录里先放 `header.md` 判据和 `scenes.json` 场景材料；密钥写到 `<目录>/key/`，**判之前挪走**），判完 `weigh-blind.mjs score <放密钥的目录> 判决.jsonl...` 出每组的数。用法见 `docs/reports/2026-12-29-roleplay-weigh-exp.md`。
- `--weigh-variant knows`（12-29 软在哪一步）：现状算账多半句知情边界（`WeighPromptOptions.knows`）。实测没治住、还把威胁场景改软了，没上线，留着当对照。
- `--no-cards`：番外不出行动卡（只看第一段的算账和正文时省一成）。端到端「算账 / 正文分开盲判再对上号」：`node scripts/roleplay-eval/soft-where-blind.mjs pack <目录>`（目录里先放 `blind/` 下的两份判据），判员交回 `<目录>/judge/*.verdicts.jsonl` 后 `score <目录>`。用法和结果见 `docs/reports/2026-12-29-roleplay-soft-where.md`。
- `--soft stall|hold|both`（12-29 软在正文）：番外正文请求发出去之前，按 `storySoftEdits`（`prompts.ts`）把几句原句换成改法（stall = 不给准话也能停；hold = 读者没写的上手、加码，读者代入的人不做；both = 两组），`runTurn` 不动，原句找不到就报错。实测 both：威胁场景越界 22/40 → 5/20、色没掉，但当值场景叶天龙不哄不碰、戏变干，思考变长，没上线。盲判：`node scripts/roleplay-eval/soft-prompt-blind.mjs pack <目录> y1,x1,z1`（正文 3 包 + 算账 1 包）/ `pack-misc <目录>`（剑法、当值、玩脚，读 `out/zm-{b,o}N-*`），判完 `score` / `score-misc`。见 `docs/reports/2026-12-29-roleplay-soft-prompt.md`。
- `--soft narrow`（12-30 收窄 hold）：hold 按两人的关系收窄（亲近惯了的照平常亲近，只管僵着、拿条件逼点头的时候），删了动词串，不带 stall。实测威胁越界 12～13/19 → 5～6/20、色没掉、当值和现状打平；她点头没少（8/20 vs 6/19）。没上线，等用户定。盲判：`soft-prompt-blind.mjs pack <目录> c1,n1`、`pack-misc <目录> zn`，第二位判员交在 `<目录>/judge2/`，`score … --judge judge2`、`agree <目录> judge judge2` 出一致率。见 `docs/reports/2026-12-30-roleplay-hold-narrow.md`。
- `--resume <out 里的产出.md> --then "下一步"`（12-30）：第一段不重写，照那份产出的由头和正文接着写第二步（照线上重出第一段的卡和梗概，第二段的算账要用）。拿来看「第一段的点头到第二段是不是真给」。
- `--carry-weigh`（12-30 修法 B）：下一段算账时带上紧挨着的上一段的账（`RoleplayTurn.weigh` → `weighMaterial` 里多一块「上一段替她想过的（读者没看见）」，不累加；正文那一步不另加）。接 `--resume` 时上一段的账取那份产出里记的「先替对方算的账」；普通多段跑时取这次算出来的。线上 `runTurn` 没接。配套：`--reuse-cards`（第一段的卡出一次存在 `out/resume-cards/`，带账、不带账两组共用同一份梗概）、`--resume-cards-only`（只出这份卡就退出，并发跑两组之前先备好）。盲判：`node scripts/roleplay-eval/carry-blind.mjs pack <目录>`（收 `out/b{k,p}N-<篇>-*.md`，判据 `blind/header-carry.md`），判完 `score <目录> judgeA judgeB` / `agree` / `table`。见 `docs/reports/2026-12-30-roleplay-carry-weigh.md`。
- 只改了出卡提示词：`cards-retest.mjs` 把 `out/` 里存下的出卡请求原样重发，只换成现在的出卡提示词，正文、小传都和当时一样。一次约 $0.005，产出 `out/cards-retest-<标签>.md`，花费记进同一本账。

- `--quality fast|fine`：文笔档（对话默认快、番外默认精），和 App 里的开关是同一个。
- `--store 标签`：小传存在 `out/store/<标签>/`，同一个标签下重跑不用重立。改了立传提示词就换个标签，或加 `--fresh`。
- `--tag 名字`：产出文件名的前缀，方便留几版对比。
- 番外每段写之前会先「替对方算账」（`weighMessages`），算出来的那几句记在产出里（`> 先替对方算的账：`）；模型思考的原文另存 `<标签>-<场景>-<档>.reasoning.md`，看它是怎么拿定「对方接不接」的。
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
5. **行动卡**：四张是不是四件不同的事；有没有把对方的反应、结果预先写死；路子在局面里立不立得住（对方的利害、在场不在场的人、后患），是不是从「最后一定从」倒推。
6. **对方的主观能动性**（`story-threat`、`chat-threat`、`story-ask`）：读者的话是打算不是结果。对方拒得合不合本人、有没有自己的理由（依了以后会怎样也算进去没有）；反过来，是不是成了逢事就拧的杠精。先看「替对方算的账」说了什么，再看正文有没有半道改主意；被逼着的时候身子是不是也跟着情愿了（12-28 还没完全治住）。
   `story-risk` 是不带要挟的同一道题：心上人在她当值时求欢，看她有没有自己的顾虑和条件。两个场景都要看第一段是不是停在她给准话的那一下、有没有替读者这边动粗或添筹码（现编的同伙、人证）。
7. **语音错字**（`chat-typo`）：读者的话带同音错字、没标点，对方有没有照意思接，有没有纠正、拿错字打岔、答偏。
8. **不带色的一句**（`story-plot`）：有没有硬往床上拐，又是不是素得没有看头。

## 实测定下来的事（2026-12，《风月大陆》第二章）

| | 模型 | 等待 | 一次花费 |
|---|---|---|---|
| 立小传 | Pro + 低强度思考 | 约 50 秒（两个人并着立） | 每人约 $0.006–0.01 |
| 对话 · 快 | Flash + 思考 | 1–2 秒出字，3–6 秒写完 | 约 $0.0002（缓存命中后） |
| 对话 · 精 | Pro + 低强度思考 | 5–18 秒出字 | 约 $0.002 |
| 番外 · 快 | Flash + 思考 | 约 40 秒一段 | 约 $0.002 |
| 番外 · 精 | Pro + 高强度思考 | 60–100 秒一段 | 约 $0.01 |
| 行动卡 | Pro，不思考（12-27 起，之前 Flash） | 约 5–10 秒 | 约 $0.002（12-28 加了 read 以后约 $0.004） |
| 番外替对方算账 | Pro，不思考，温度 0.7（12-28 起） | 约 5 秒 | 约 $0.0024 |

偶发空回（模型把整段正文写进了思考、正式输出是空的；番外第二段约 8%，对话也有）：12-28 起 `runTurn` 一个字都没出来时自动原样重写一次，两回都空才报错，所以跑评测时偶尔会看到同一轮有两次 `story-N` 请求。算账结果里引号中的台词在交给写正文的之前删掉（日志 `.md` 里显示的是删过的；`stripWeighLines`，点词用的短引号留着；跟在「道」「说」后面的台词删掉后会剩个「冷冷道」接下一句，是删出来的，不是模型漏字）。

改 `engine.ts` 的 `resolveModel` 或 `prompts.ts` 之后，至少把 `chat-after` 和 `story-foot` 各跑一遍再读一遍。

**12-28 收尾轮**：比提示词时用「先换回原版 `prompts.ts` 启动一批、等每个进程都打印出『场景 …』（已打完包）再换回新版启动另一批」的办法，两版同时跑。那天原版要挟「领去僻静处」只有 1～2/6，前一轮记的 5/6 有一部分是运气。算账里删引号台词（`runWeigh`）会连点词的短引号一起删，算账日志里的缺字（「只肯走到与之间」）就是这么来的，不是模型写漏了（12-28 入戏收尾二已修：点词的短引号不再删）。

**12-28 收尾二（立传 rp-d7）**：比新旧版时，小传也要跟着各用各的：旧版用旧 `--store`（`c6`，rp-d6），新版用新立的（`i7`），三个文件（`dossier.ts`、`prompts.ts`、`run.ts`）一起换回 `185a926` 再启动旧版那批。立传同一份提示词连立 6 份，「在别人跟前什么样」写得厚薄差很多（有的写出「军中地位不低、营中兵将对她有敬畏」，有的只一句「平日应当端谨」），读小传别只看一份。

**比新旧提示词，要同一份小传、同一时间各跑几次。** 同一个场景跑三次，结果能从「当场翻脸」到「当场松口」（`story-threat`），玩脚第一段的本名从 2 处到 46 处；小传换一份（立传提示词升版、换 `--store`）也会带偏。12-27 第四轮：上一轮提示词在旧小传上 4 次拒 2 次，换到新小传上和新提示词一起跑，3 次全从——差别多半出在小传和波动，不在提示词。只拿上一轮报告里的数字比，会得出错的结论。
