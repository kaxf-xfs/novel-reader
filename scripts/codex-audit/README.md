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

## 变体（改法对比，不改 `src/`）

复用基线目录里的章小结，只重跑抽取和合并，不跑润色：

- **A**：抽取输出上限 1600 → 8000，别的不动。
- **B**：A + 抽取提示词后面加约束（别名只收专名、关系用固定词表并带说明和方向、只收人）+ 进合并前机械清洗。提示词和清洗都在 chat 包装里做，`ensureCodex` / `mergeCodex` 仍是生产代码。
- **C**：B + 合并认人规则原型（`alignResult`：名字精确优先，别名只在独属一人时才当钥匙，别名撞别人的不收）+ 同一对人同类关系只留最新（`latestRelations`）。编排照 `ensureCodex` 重写在脚本里。

## 两个小分析脚本（Python，读 `D:/Games/ai-writer/tmp/codex-audit-out/<目录名>/`）

```bash
export PYTHONIOENCODING=utf-8
python scripts/codex-audit/replay.py mushoku              # 按生产的认人规则重放合并：哪一块、谁经由哪个别名并进了谁；哪些章的抽取被丢
python scripts/codex-audit/metrics.py mushoku mushoku-varC  # 机械指标对比：人物 / 关系数、kind 种数、自环、悬空、重名
```

2026-12-30 两本书的结果和结论见 `D:/Games/ai-writer/tmp/codex-audit-20261230.md`。原型的已知不足：`latestRelations` 会让后来平淡的一条顶掉早先要紧的一条；认人之后字段仍交给生产 `mergeCodex`，它的别名「子串只留长的」去重照旧生效。
