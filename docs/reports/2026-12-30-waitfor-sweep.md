# 「等元素消失」的测试写法全仓库统一修掉（2026-12-30）

接 `docs/reports/2026-12-30-roleplay-layers-flake.md`：那份报告查清了 `waitFor(() => expect(queryBy…()).toBeNull())` 在元素还在时，jest 为拼报错信息会同步打印整棵 fiber 树（2.5~5 秒），把定时器堵死，导致偶发超时。这次把全仓库剩下的同类写法都换成 `not.toBeOnTheScreen()`。

## 改了什么

只改测试文件，11 个文件、29 处，全部是 `waitFor(() => expect(…queryBy…(…)).toBeNull())` → `waitFor(() => expect(…queryBy…(…)).not.toBeOnTheScreen())`，超时参数（`LONG`、`{ timeout: 10000 }`）原样保留。每个文件第一处上面加了一行说明，指回根因报告。

| 文件 | 处数 |
| --- | --- |
| `src/components/__tests__/edgeBackSweep.test.tsx` | 3 |
| `src/reader/roleplay/__tests__/RoleplayModal.test.tsx` | 3 |
| `src/reader/roleplay/__tests__/RoleplayProgress.test.tsx` | 3 |
| `src/screens/__tests__/LibraryScreen.test.tsx`（含 long-press 删书那条） | 2 |
| `src/screens/__tests__/ReaderScreen.ai.test.tsx` | 4 |
| `src/screens/__tests__/ReaderScreen.nextlevel.test.tsx` | 2 |
| `src/screens/__tests__/ReaderScreen.roleplay.test.tsx` | 1 |
| `src/screens/__tests__/ReaderScreen.test.tsx` | 3 |
| `src/writer/__tests__/story-jump.test.tsx` | 1 |
| `src/writer/__tests__/story-nav.test.tsx` | 4 |
| `src/writer/__tests__/writer-ui.test.tsx`（含挂过一次的 :408） | 3 |

搜过、判断不用动的：

- `waitFor(() => expect(checkFn).not.toBeNull())`（`tunnel-sync.test.tsx:125`）、`waitFor(() => expect(onChange).not.toBeNull())`（`RoleplayLayers.test.tsx:254`）：等的是普通变量，不是屏幕上的节点。
- 跨行的 `waitFor(() => { … })` / `waitFor(async () => { … })` 共二十来处：全是等存储落盘、等 mock 被调用，没有等消失的。
- `toBeFalsy()`、`toHaveLength(0)`、`not.toBeTruthy()`、`toThrow()`、`waitForElementToBeRemoved` 这几种等消失的变体：仓库里在 `waitFor` 里一处都没有。
- 不在 `waitFor` 里的一次性 `expect(queryBy…()).toBeNull()`：按任务要求没动（它只判一次，过了就不打印）。

改完后 `git grep -nE "waitFor\(.*\.toBeNull\(\)" -- src` 只剩上面两条 `not.toBeNull()` 和 RoleplayLayers 里的注释。

## 验证

- `npx tsc --noEmit`：通过。
- 改到的 11 个套件单独跑 2 遍（`npx jest --ci --maxWorkers=3 <11 个文件>`）：两遍都是 11 套件 / 193 条全过。
- 全量 `npx jest --maxWorkers=3 --ci` 跑 2 遍：

| 遍 | 套件 | 条数 | 用时 |
| --- | --- | --- | --- |
| 1 | 137 过，1 跳过（共 138） | 1834 过，98 跳过（共 1932） | 152 秒 |
| 2 | 137 过，1 跳过（共 138） | 1834 过，98 跳过（共 1932） | 171 秒 |

两遍都没有失败、没有超时，LibraryScreen long-press 删书和 writer-ui 那条也都过了。跳过的 1 个套件 / 98 条是要真实小说样本的那批（`reference/example_novels` 不进 git，worktree 里没有），和这次改动无关。

## 剩下的风险

- **只跑了 4 遍（改到的 2 遍 + 全量 2 遍），都是这台机器、3 个 worker。** 老 flake 本来就是偶发的，4 遍全过说明不了「再也不挂」，只能说没看到。没有像 RoleplayLayers 那次一样做 12 份并行的压力跑。
- **`waitFor` 里用 `getBy…` 等东西出现的写法没查。** `getBy…` 找不到时抛的错也带渲染树，理论上可能有同样的拖慢；没量过耗时，这次也没动（任务只管等消失）。
- **没有防回潮的检查。** 以后新写的测试还可能写回 `toBeNull()`，现在只靠每个文件里那行注释提醒。要堵死可以加一条扫描测试文件的测试或 lint 规则，这次没做。
- LibraryScreen long-press 删书的老 flake「很可能是它」仍然只是推断：这次没复现到它挂，也就没法证明是这个原因修好的。

## 结论范围

- 结论只覆盖 `src/` 下测试文件里「`waitFor` 里对 `queryBy…` 结果断言 `toBeNull()`」这一种写法，已全部改掉（29 处）。
- 验证只到：tsc 通过、改到的套件 2 遍全过、全量 2 遍全过（本机，`--maxWorkers=3`）。没有在 CI 上跑，没有做高并发压力跑。
- 没动任何生产代码，没改 `.gitignore`，没 push。
