# 图鉴离线重跑（codex-audit）

用 esbuild 把 `src/lib/ai` 的生产代码原样打包，在整本样本书上真跑一遍，产出图鉴 JSON，拿去对照原文审。不抄提示词，调模型的参数照 `ReaderScreen.tsx` 里那三个适配器（小结 1600 token、抽取 16000、润色 2000；超时都是 `chatComplete` 默认的 60 秒）。

`build` 走的就是线上「重建图鉴」那条路（2026-12-30 起）：直接调 `ensureCodex`（`autoOn`），由它按批（40 章）先备这一批的章小结（带前面几批整理出的人物背景）、再抽取，最后润色。输出目录是空的 → 没有旧图鉴 → `strict`，等价于 `forceRebuild`。加 `--prewarm 1` 才会像旧版那样先一口气把小结做完（不带人物背景，并发 `--sum-concurrency`，默认 10），只在要对比「有没有背景」时用。

⚠️ 会把样本书正文发到模型服务（默认 DeepSeek，key 读 `D:/Games/API_KEY.txt` 的 deepseek 行，不回显）。产出写到 `--out` 指定的目录，不要放进仓库。

## 用法（Git Bash，仓库根目录）

```bash
BOOK="reference/example_novels/无职转生：剑，魔法帽与恋爱系统.txt"
OUT=/d/Games/ai-writer/tmp/codex-audit-out/mushoku

node scripts/codex-audit/run.mjs toc     --book "$BOOK"                         # 看章节索引（索引序号 ≠ 书里的章号）
node scripts/codex-audit/run.mjs build   --book "$BOOK" --chapters 320 --out $OUT   # 章小结 + 图鉴；断了重跑会接着做
node scripts/codex-audit/run.mjs inspect --out $OUT                             # 生成 codex-readable.md
node scripts/codex-audit/run.mjs dump    --book "$BOOK" --chapters 467 --to $OUT/book-utf8.txt
node scripts/codex-audit/run.mjs variant --variant C --book "$BOOK" --chapters 320 --from $OUT --out ${OUT}-varC
```

依赖：esbuild 借用 `scripts/ui-preview/node_modules`；在没装依赖的 worktree 里跑时，默认去 `D:/Games/novel-reader` 找（`CODEX_AUDIT_REPO` 可改）。

## 产出

| 文件 | 内容 |
|---|---|
| `summaries.json` | 章小结（`level 0`）和弧小结（`level 1`），`idx` 是章节索引序号 |
| `codex.json` | 图鉴（人物 / 设定 / 关系），未按阅读进度过滤 |
| `codex-calls.json` | 每次抽取 / 润色的请求和模型原始输出、`finishReason`——定位「错在哪一步」靠它 |
| `codex-readable.md` | 人物（按重要度）、设定、关系、悬空关系、界面分组（`buildGroupedRoster`）、入戏笔记（`codexNotes`） |
| `codex-calls.json` 里的 `out` / `ms` | 这次请求的输出 token 和用时（看 16000 的余量、离 60 秒超时多远） |
| `usage.json` | token、花费、用时，按小结 / 抽取 / 润色分开；`errors` 是超时、断网这类失败后重试的次数（线上没有这层重试，这里只为长跑不断） |
| `usage-log.json` | 每次请求的明细；断了重跑时接着记账 |

章小结并发和 App 里一样是 4（`ensureCodex` 自己定的）。2026-12-30 修复后的重跑结果见 `docs/reports/2026-12-30-codex-fix-verify.md`。

## 录像重放（`replay-merge`，不调模型、零花费）

改合并规则（`codexMerge.ts`）或抽取的清洗（`codexExtract.ts`）之后，先拿录好的回包重放一遍再上线：

```bash
V=/d/Games/ai-writer/tmp/codex-fix-verify-20261230      # 三本书的录像：mushoku / fanren / motian
node scripts/codex-audit/run.mjs replay-merge --out $V/motian
node scripts/codex-audit/run.mjs replay-merge --out $V/motian --show "孙师兄,辛师弟" --save /tmp/motian-replay.json
```

- 读 `--out` 目录里的 `summaries.json` 和 `codex-calls.json`（每条 `kind: extract` 的 `content` 是模型原始输出），按 `--block` 章一块（默认 15；`codex-fix-verify-20261230` 的录像是这个大小，`codex-fix-verify2-20261230` 的录像是 8 章一块，要带 `--block 8`）、`--batch` 块一批（默认 5，一批共用名册）喂给现行的 `extractCodex → mergeCodex`，再和同目录的 `codex.json` 比。回包按请求里的小结正文对号，对不上就报错，不会去调模型。
- 打印：人物 / 设定 / 关系条数（左是 `codex.json`，右是重放）；原来有现在没有的人物（并进了谁）；多出来的人物；别名或经历条数变了的人物。`--show` 点名看几个人现在的别名和经历（没有这一条时会说它是谁的别名），`--save` 把重放出的图鉴存成 JSON（改之前、改之后各存一份就能直接比）。
- 测到的是「现行合并规则遇到这批真实回包会怎样」。回包是录制时的名册和块大小（15）下生成的，测不到提示词、块大小改动的效果；重放不跑润色，`codex.json` 里的简介不在比较范围内。

## 变体（改法对比，不改 `src/`）

复用基线目录里的章小结，只重跑抽取和合并，不跑润色：

- **A**：抽取输出上限 1600 → 8000，别的不动。
- **B**：A + 抽取提示词后面加约束（别名只收专名、关系用固定词表并带说明和方向、只收人）+ 进合并前机械清洗。提示词和清洗都在 chat 包装里做，`ensureCodex` / `mergeCodex` 仍是生产代码。
- **C**：B + 合并认人规则原型（`alignResult`：名字精确优先，别名只在独属一人时才当钥匙，别名撞别人的不收）+ 同一对人同类关系只留最新（`latestRelations`）。编排照 `ensureCodex` 重写在脚本里。

### pilot：用现行 `src/` 代码只重跑抽取（2026-12-30 第二轮先验加的）

A / B / C 是在脚本里改提示词；`pilot` 不改，提示词、清洗、原句核对、名册都是 `src/lib/ai` 现在的样子，所以改了抽取代码想先验时用它：

```bash
V=/d/Games/ai-writer/tmp/codex-fix-verify2-20261230      # 有 summaries.json 的基线目录
O=/d/Games/ai-writer/tmp/atlas-extract-pilot-20261230
node scripts/codex-audit/run.mjs variant --variant pilot --chapters 320 --from $V/mushoku --out $O/mushoku              # 块 8（线上）
node scripts/codex-audit/run.mjs variant --variant pilot --chapters 320 --block 15 --from $V/mushoku --out $O/mushoku-b15
node scripts/codex-audit/run.mjs variant --variant pilot --replay 1 --chapters 320 --from $O/mushoku --out $O/mushoku   # 零花费重放
node scripts/codex-audit/run.mjs bg-f3 --codex $O/mushoku/codex.json --at 120,200,321
```

- 复用 `--from` 的章小结，不做小结、不润色。编排照 `ensureCodex`（`--block` 章一块、5 块一批、一批共用名册），调模型的参数照线上抽取（16000 / 0.2 / json_object / 60 秒）。花费超过 `--max-usd`（默认 0.15）就停。
- 除了 `codex.json`、`codex-calls.json`、`usage.json`，多写 `rejected.json`（原句核对没过、没收的亲属 / 夫妻 / 恋人，带原因和模型给的出处）和 `identity-cut.json`（被去掉亲属说法的身份）。
- `--replay 1`：不调模型，拿 `--out` 目录里录下的回包按整份请求对号，用现行代码重新清洗、核对、合并。只改了核对 / 清洗规则（没改提示词、名册）时用它重算。名册由人物表生成，核对只动关系和身份，所以重放和实跑逐条一致；改了会影响人物表的规则就对不上号，会报错。
- `build --skip-empty 1`（2026-12-30 第二轮实跑加的）：成人向的书（《春秋风华录》）有些章节会被 DeepSeek 的内容审核挡成空回复，线上遇到会停在那一章。带上这个参数：小结被挡 3 次就写一句占位小结接着跑；抽取被挡就当成「截断」交给生产代码对半拆，拆到一章还被挡的进 `missedIdx`。被挡的请求记在 `skipped-summaries.json`。
- `build` 不写 `rejected.json`。要看没收了什么，把它的 `codex-calls.json` 拷到新目录用 `variant --variant pilot --replay 1` 重放；`build` 中途断过、续跑过的，名册批次和从头跑不一样，加 `--loose 1`（整份请求对不上时只按小结正文对号），带过 `--skip-empty` 的重放时也带上。重放完和 `build` 的 `codex.json` 比一下关系是不是逐条一样。
- `build` 有单实例锁和停线（2026-12-30 加）：启动时在 `--out` 目录写 `build.pid`，里面记的进程还活着就拒绝启动（第二轮实跑误以为进程卡死又起了一个，两个各记各的账，多花约 $0.05）；正常结束或报错退出会删掉它，被强杀留下的旧文件下次启动时发现进程不在了会自动接手。每次请求前把账加一遍：这个目录 `usage.json` 的累计 + `--budget-dirs a,b` 点名的别的目录（几本书共用一条停线时用），到了 `--max-usd`（默认 0.3）就停、不再发请求。日志停住不等于进程死了，先用 `tasklist` 看。
- `pilot` 的 `--direction on|off|name`（2026-12-30 加）：代码判方向（`src/lib/ai/rankDirection.ts`，只动上下级 / 主仆 / 师徒）开（默认，线上的样子）、关（对照）、加可选的第 5 条。对调过的条目写在 `direction-fixed.json`（`from` / `to` 是对调之后的，`rule` 是 A / B / C / E）。
- `dir-fix --codex <codex.json> [--save <文件>] [--name-hint 1]`：没有录像的图鉴（如 v3 基线）直接逐条套方向规则，打印对调了哪些，再过一遍合并的去重（两向都有的只留最早）。零花费。
- `bg-f3`：离线打出章小结背景。线上 `summaryBackground` 已按 F3 算（2026-12-30 第二轮 B2：身份不带亲属字眼、亲属词按哪一层关系比、夫妻一行）；同时打印当初预览用的原型，它比线上少两处保守（平辈不看方向写反、不认否定字眼），「没写的」一行靠它列。
- 注意：v4 起亲属 / 夫妻 / 恋人没有 `evidence` 就不收，所以拿 v3 的录像（`codex-fix-verify*-20261230`）跑 `replay-merge`，这三类关系会全部被丢掉——要看 v3 录像请用 v3 的代码。

结果见 `docs/reports/2026-12-30-atlas-extract-pilot.md`。

### direction.py：逐对比方向（零花费，2026-12-30 加）

随机抽 20 条量不出方向回退（样本里上下级、主仆太少），改成逐对比：基线和新版里同一对人都有的上下级 / 主仆 / 师徒，方向变了没有。改了抽取提示词之后拿它当门槛（复审 `docs/reports/2026-12-30-atlas-extract-pilot-review.md` §2.3：两边都有的上下级 / 主仆，新版写反 ≤ 1 对；凡人最灵敏）。

```bash
export PYTHONIOENCODING=utf-8
P=/d/Games/ai-writer/tmp/atlas-extract-pilot-20261230
python scripts/codex-audit/direction.py $P/_baseline/fanren.json $P/fanren/codex.json            # 汇总表 + 方向不一样的每一对
python scripts/codex-audit/direction.py $P/_baseline/fanren.json $P/fanren/codex.json --quiet    # 只要汇总表
```

- 两边的人按名字、独属一人的别名、带间隔号全名的头一段对号。
- 机械能定的：两边都有几对、方向一样、新版两向都写。**「写反 / 改对」是按说明里的字眼猜谁是上级**（「受…差遣」「听命」「弟子与门主」「甲为乙上级」），猜不出的进「要人看」；明细里每对都打印两边的说明，数字要对着明细看一眼再用。师徒的说明常常两头都能用（「魔术老师」），多半落在「要人看」。
- 只出现在一边的对没法这样比。

## 两个小分析脚本（Python，读 `D:/Games/ai-writer/tmp/codex-audit-out/<目录名>/`）

```bash
export PYTHONIOENCODING=utf-8
python scripts/codex-audit/replay.py mushoku              # 按生产的认人规则重放合并：哪一块、谁经由哪个别名并进了谁；哪些章的抽取被丢
python scripts/codex-audit/metrics.py mushoku mushoku-varC  # 机械指标对比：人物 / 关系数、kind 种数、自环、悬空、重名
```

2026-12-30 两本书的结果和结论见 `D:/Games/ai-writer/tmp/codex-audit-20261230.md`。原型的已知不足：`latestRelations` 会让后来平淡的一条顶掉早先要紧的一条；认人之后字段仍交给生产 `mergeCodex`，它的别名「子串只留长的」去重照旧生效。
