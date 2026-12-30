# 2026-12-30 入戏「左边缘右滑」测试偶发失败：查清了，是测试写法的问题

分支 `agent/ux-flake-hunt`（基于 main `c850428`），未 push、未合并。只改了一个测试文件。

## 结论

- **不是 App 的 bug，也不是 ux-swipe 引入的**。浮层收起的整条链路（`onBack` → 返回栈 → `setSheet(null)` → 收起动画 → 卸载）每一步都正常，真机上不受影响。
- 根因在测试的等待写法：`await waitFor(() => expect(u.queryByTestId('rp-more-sheet')).toBeNull())`。浮层还在的时候这句断言会失败，jest 为了拼报错信息要把这个节点连着的整棵 fiber 树打印一遍，**一次 2.5 秒左右（机器忙时 4～5 秒），而且是同步的**，这期间所有定时器都被堵住——收起动画的完成回调本该 16ms 回来，实际被拖到 5 秒之后。`waitFor` 查两次就逼近 8 秒的上限，机器一忙就超时。
- ux-swipe 只是让它更容易挂：树变大了一点，单次打印从约 2.5 秒涨到约 2.8 秒（见下面「和 ux-swipe 的关系」），本来就贴着线，再重一点就过线。这条从 12-27 起就偶发挂，是同一个原因。
- 改法：等「消失」改用 `expect(...).not.toBeOnTheScreen()`，失败一次只要 7ms。改完那两条测试从 15 秒、11 秒降到 1.7 秒、1 秒。

## 复现方式和失败日志

机器闲的时候单跑不挂（main 上连跑 6 次全过，4 份并行跑 3 轮也全过），但那两条测试已经慢得不正常：

```
√ 新开一档 → 首页；存档页里：「更多」浮层 → 收起，小传 → 存档页，存档页 → 首页 (15523 ms)
√ 番外里「自己写一句」的浮层开着：右滑先收起它 (11132 ms)
```

把原测试复制 12 份、`npx jest <12 份> --ci --maxWorkers=12` 一起跑：**12 份全挂**（11 份挂在「更多」浮层，1 份挂在「自己写一句」浮层）。原样输出：

```
● 左边缘右滑：一层一层退，最外层才关 › 新开一档 → 首页；存档页里：「更多」浮层 → 收起，小传 → 存档页，存档页 → 首页

  expect(received).toBeNull()

  Received: {"_fiber": {"_debugHookTypes": null, "_debugInfo": null, "_debugNeedsRemount": false, "_debugOwner": [FiberNode], "_debugStack": [Error: react-stack-top-frame], ...

     95 |     expect(await u.findByTestId('rp-more-sheet')).toBeTruthy();
     96 |     edgeBack(u);
  >  97 |     await waitFor(() => expect(u.queryByTestId('rp-more-sheet')).toBeNull());
        |                  ^
     98 |     expect(u.getByTestId('rp-session-chat')).toBeTruthy();

    at Object.<anonymous> (src/reader/roleplay/__tests__/ZzOrigB.test.tsx:97:18)
```

（`ZzOrig*.test.tsx` 是为了并行临时复制的副本，已删。）

## 根因是怎么查出来的

1. 在临时测试里给 `NativeAnimatedModule.startAnimatingNode`（jest 里是个假的：16ms 后回调 `finished: true`）加时间戳：

   ```
   [3449] sheet open; edgeBack
   [3491] native start 18 57 frames 0      ← 收起动画发出去了，链路前半截没问题
   [3491] edgeBack returned
   [8574] native end 18                    ← 16ms 的回调，5 秒后才到
   [13963] sheet gone                      ← 又过了 5 秒
   ```

   动画发出去了、回调也是 `finished: true`，只是到得太晚：事件循环被堵了两回，每回 5 秒。

2. 直接量各种写法在「浮层还在」时失败一次要多久：

   | 写法 | 一次 | 报错信息长度 |
   |---|---|---|
   | `expect(queryByTestId(x)).toBeNull()` | **2630 ms** | 748 字（打印完又被截短） |
   | `expect(queryByTestId(x)).not.toBeOnTheScreen()` | 7 ms | 174 字 |
   | `expect(queryByTestId(x) === null).toBe(true)` | 6 ms | 85 字 |

   `queryByTestId` 返回的是 `ReactTestInstance`，里面挂着 `_fiber`；jest 的 `toBeNull` 报错时用 pretty-format 把它当普通对象一层层展开，顺着 fiber 的父子兄弟指针和 props 走遍整棵树。

3. 时间线对得上：`waitFor` 第一次查（失败，堵 T 秒）→ 定时器才轮到跑，动画回调到了，但 React 的更新还没落地，到点的下一次查先跑（又失败，再堵 T 秒）→ 第三次才过。一共约 2T。T≈2.5 秒时总共 5 秒多，过得去；T 超过 4 秒就撞 8 秒上限。

所以「加了日志之后又能过」是时间上的巧合，「逐个文件换着试」看到的差别是树的大小带来的那一点点耗时差。

## 和 ux-swipe 的关系

- 「更多」浮层是 `inline`，确实不走 `writer/ui.tsx` 里 Modal + `EdgeBackSwipe` 那一支，行为上没有关系。
- 在本机把那一处包装临时去掉再量（量完已还原）：`toBeNull` 失败一次 2446～2595 ms；带着包装 2710～3016 ms。差一成左右，各只量了 2 轮 4 个数，后台还有别的任务，**这个差值在噪声边上，只能说方向一致，不能单独当证据**。
- 复审看到的「ux-swipe 上 7 次挂 5 次、旧 main 5 次全过」和这个机制不矛盾（本来就贴线，机器当时忙，再重一成就过线），但我没有在旧 main `2f3e25e` 上重跑对照。
- 能站住的说法：**毛病是测试里早就有的（12-27 起的老 flake 就是它），ux-swipe 最多是加重，不是引入；App 代码不用改。**

## 改法

`src/reader/roleplay/__tests__/RoleplayLayers.test.tsx`：加一个 `gone(query)`（`waitFor(() => expect(query()).not.toBeOnTheScreen())`），4 处「等它消失」都换成它，注释里写了为什么不能用 `toBeNull`。没有加长超时，没有动任何组件。

## 验证

| 跑了什么 | 结果 |
|---|---|
| 改之前，12 份并行 | 12 份全挂（132 条里挂 12 条） |
| 改之后，同样 12 份并行 | 132 条全过 |
| 改之后，`RoleplayLayers` 单独连跑 8 次 | 8 次全过（每次 11 条） |
| `npx jest src/reader/roleplay src/components src/writer --maxWorkers=3` | 15 个文件 216 条，挂 1 条（见下） |
| `npx tsc --noEmit` | 通过 |

挂的那 1 条是 `src/writer/__tests__/writer-ui.test.tsx:408`「换了一批行动卡」，**同一个毛病**（也是 `waitFor(() => expect(queryByTestId(...)).toBeNull())` 超时，报错也是一大坨 `_fiber`）；单独重跑这个文件 45 条全过，那一条用了 14 秒。这个文件我没动（不在这次范围里）。

## 没做的、建议接着做的

同样的写法（`waitFor` 里对查到的节点用 `toBeNull`）全仓库还有 10 个测试文件、三十来处，之前全量跑时「创作区 / 书架的慢测试超时」大概率也是它：

`edgeBackSweep`、`RoleplayModal`、`RoleplayProgress`、`LibraryScreen`、`ReaderScreen`（及 `.ai` / `.nextlevel` / `.roleplay`）、`story-jump`、`story-nav`，加上面的 `writer-ui`。

两种收法，要主 agent / 用户定：
1. 逐个换成 `not.toBeOnTheScreen()`（机械替换，改动面大但都在测试里）。
2. 在 jest 的 setup 里给 `ReactTestInstance` 加一个简短的 `toJSON`，让所有断言的报错都不再展开 fiber（一处改完全好，但是给测试库打补丁）。这条我没试过，只是按 pretty-format 的规则推的。

## 真机要验什么

不用验。这次没有改 App 代码，OTA 出去的东西一个字节都没变。

## 结论范围

- 「根因是失败断言打印 fiber 树堵住事件循环」：有时间戳日志、耗时对照表、12 份并行改前全挂 / 改后全过三样证据，本机（Windows，32 线程）实测。
- 「不是 App 的 bug」：依据是 jest 里收起动画确实发出、回调确实 `finished: true`、去掉堵塞后 100ms 内浮层就消失。真机上的动画走的是原生驱动，这次没有在真机上另测，也没有理由怀疑。
- 「ux-swipe 加重而非引入」：机制上成立；一成的耗时差只量了 4 个数，没在旧 main 上做对照，属于推断。
- 只修了 `RoleplayLayers` 这一个文件；别的文件里同样的写法还在，机器忙的时候照样可能挂。
