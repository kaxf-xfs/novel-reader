# 2026-12-31 入戏 · 番外「修改 / 自己写一句」输入框：iOS 中文拼音打不进去、光标乱跳

分支 `agent/rp-input-ime`（基于 main `6c002e0`），未 push、未合并。JS-only，不用重出 ipa。

## 结论

- **根因找到了，本机能复现**：输入框是受控的（`value={text}`），而它画在 `InOverlay` → `OverlayHost` 这条「晚一拍」的通道里。每敲一个键，输入框都会先拿着**上一拍的旧文字**重渲染一次，RN 于是把旧文字写回原生输入框，紧接着又把新文字写回去。原生文字一被改写，iOS 拼音的组字（marked text）就断了，已经敲的拼音变成普通英文字母；光标也被 RN 按「离末尾多远」重摆两次。
- **改法**：输入框改成不受控（只在打开时给一次初值，当前文字记在 ref 里），拆成浮层里面的小组件 `StepForm`。打字期间 JS 不再往原生写任何文字，`StepSheet` / `InOverlay` / `OverlayHost` 也不再跟着每个键重渲染。
- **验证**：新测试用真的 RN `TextInput`，盯它发给原生的 `setTextAndSelection`。改前同一条测试抓到 3 次击键 6 次回写（每键先写旧的、再写新的）；改后 0 次。`tsc` 和 `jest src/lib/ai src/reader src/writer` 的结果见文末。
- **没验证的**：真机。本机没有 iOS 设备，「拼音能正常组字」要用户在 iPhone 上试。

## 根因（依据）

### 1. 输入框拿到的 `value` 晚一拍

`src/reader/roleplay/layers.tsx` 的 `InOverlay` 自己不画东西（返回 `null`），而是在 `useLayoutEffect` 里把 children 交给外层 `OverlayHost` 的 state 去画。所以 `StepSheet` 里 `setText` 之后：

1. 第一轮渲染：`StepSheet` 重渲染出新的 `<Field value="新">`，但它只是被交给 `InOverlay` 当 children，还没画出来。真正画在屏幕上的那个 `Field` 属于 `OverlayHost`，手里还是旧的 `value`。
2. 同一轮里，RN 的 `TextInput` 因为自己的内部状态变了（见下）也重渲染了，**这时它的 `props.value` 是旧的**。
3. 提交后 `InOverlay` 的 layout effect 才 `set(key, children)`，`OverlayHost` 再渲染一轮，输入框这才拿到新 `value`。

### 2. RN 看到「原生文字 ≠ props.value」就回写

`node_modules/react-native/Libraries/Components/TextInput/TextInput.js`（0.86.0）：

- `_onChange`（约 505–520 行）：原生报文字变了 → 调 `onChangeText`，然后 `setLastNativeText(currentText)`、`setMostRecentEventCount(eventCount)`。
- `useTextInputStateSynchronization`（约 200–230 行）：layout effect 里 `if (lastNativeText !== props.value) → viewCommands.setTextAndSelection(ref, mostRecentEventCount, props.value, …)`，并把 `lastNativeText` 记成 `props.value`。

平时受控输入框的 `value` 和 `onChangeText` 是同一轮更新的，两者相等，不会发命令。这里因为第 1 点，第一轮 `lastNativeText = "新"`、`props.value = "旧"` → 发一次 `setTextAndSelection("旧")`；第二轮 `lastNativeText = "旧"`、`props.value = "新"` → 再发一次 `setTextAndSelection("新")`。事件序号是刚收到的那个，原生不会当成过期丢掉。

另外原生属性 `text`（`TextInput.js` 约 384 行，取自 `props.value`）也跟着「旧 → 新」变了两次，Fabric 的 shadow node 发现 `text` 变了会带着 `mostRecentEventCount` 更新 state（`ReactCommon/react/renderer/components/textinput/BaseTextInputShadowNode.h` 158–170 行），是第二条回写的路。

### 3. 原生一改写文字，拼音组字就断

`node_modules/react-native/React/Fabric/Mounting/ComponentViews/TextInput/RCTTextInputComponentView.mm`：

- `setTextAndSelection:`（565–597 行）：序号对得上、文字和现在的不一样，就 `_setAttributedString:` 整段替换。
- `_setAttributedString:`（769–796 行）：`_backedTextInputView.attributedText = …`，然后按「离旧文字末尾多远」重摆光标、再滚到光标处。
- `_textOf:equals:`（855–885 行）的注释写明了 RN 自己知道这件事：组字期间（`markedTextRange` 不为空）只比纯文字，**文字相同才跳过**，因为「updating the attributed text while inputting … will break input mechanism」。这道保护只对「文字相同」有效；我们这里写回去的是旧文字，文字不同，保护不起作用。

`UITextView.attributedText` 被整段赋值后，marked text 没了，拼音字母留在框里成了普通字符，候选栏再也选不出字——就是用户看到的「只能输英文」。每个键两次整段替换 + 两次重摆光标，就是「光标乱跳」。

### 和用户描述对得上的地方、对不上的地方

- 「中文输不出来，只能输英文」「光标乱跳」：对得上，见上。
- 「语音输入倒是 OK」：语音是一段一段整块插入的，没有「拼音 → 候选字」这一步，被写回旧文字再写回新文字之后，最后留下的字是对的。RN 注释里说改写文字会打断听写，但新系统的听写为什么没被打断，我没有设备核实——**这一条是推测**。

### 排除掉的其它候选

- `maxLength`：原生在 `textInputShouldChangeText:inRange:`（`RCTTextInputComponentView.mm` 460–478 行）里只有超出长度才截断；没到 2000 字时原样放行，不动组字。**但到了上限附近它会截断并整段替换文字**，那时拼音同样会断——这是 RN 的既有行为，这次没动（见「没做的」）。
- `autoFocus` / `KeyboardAvoidingView`：只在打开和键盘升降时起作用，不在每次击键的路上。
- 每键两轮整树重渲染本身只是慢，不是打断组字的原因；打断的是「旧 `value` 被写回原生」。

## 改了什么

| 文件 | 改动 |
| --- | --- |
| `src/reader/roleplay/StoryCards.tsx` | `StepSheet` 不再存文字；拆出 `StepForm`（输入框 + 提交按钮），输入框 `defaultValue` + ref 存当前文字，state 只剩「空不空」（决定按钮能不能点，值没变时 React 不重渲染）。每次打开换一个 `key`，输入框重来。 |
| `src/reader/roleplay/layers.tsx` | 只加注释：`InOverlay` 里不要放状态在外面的受控输入框，以及为什么。 |
| `src/reader/roleplay/__tests__/StepSheetInput.test.tsx` | 新增 8 条，见下。 |
| `src/reader/roleplay/__tests__/RoleplayStory.test.tsx` | 一处断言：预填从 `props.value` 改成 `props.defaultValue`（输入框不受控了）。其余不动，`fireEvent.changeText` → 提交的流程原样通过。 |

为什么选「不受控」而不是「把 state 挪进浮层里、继续受控」：后者也能消掉晚一拍，但受控输入框在 JS 忙的时候仍然可能把稍旧的文字写回原生；不受控是 JS 完全不碰输入框里的字，最稳。这个框也不需要 JS 改写文字（没有格式化、没有外部填入）。

行为对照：

| | 改前 | 改后 |
| --- | --- | --- |
| 「修改」预填原文 | 有 | 有（`defaultValue`） |
| 提交用改后的文字、去首尾空白 | 是 | 是 |
| 空 / 只有空白不能提交 | 是 | 是 |
| 关掉再打开重置 | 是 | 是（收起动画没走完就再开也重置） |
| testID | `rp-step-input` / `rp-step-submit` / `rp-step-sheet` | 不变 |

## 测试

`StepSheetInput.test.tsx` 把 jest 预设里的空壳 `TextInput` 换回真的，按真机的样子发原生 `change` 事件（带 `eventCount`），监视 `RCTMultilineTextInputNativeComponent` 的 `Commands.setTextAndSelection`：

- 基线 1 条：受控 `Field` 隔着 `InOverlay`，敲一个键 → 抓到 JS 把旧文字写回原生。这条一直留着，证明这把尺子量得出毛病，也防 `InOverlay` 以后有人照旧写法用。
- 「修改」「自己写一句」「写由头」各 1 条：连敲 5 个键，回写 0 次，交给原生的 `text` 始终是打开时的初值。
- 预填 / 不改直接提交 / 改后提交；空与空白不能提交；带初稿打开；关掉再打开重置。

改前跑同一份文件（TDD 的红）：4 条失败，其中「空的不能提交」那条打出了 6 次回写——事件序号 1 写回 `""`（旧）再写回 `"  \n "`（新），序号 2、3 同理。

## 影响面

- 只有入戏 · 番外的 `StepSheet`（三个入口：卡上「修改」、「自己写一句」、「写由头」）。`InOverlay` 全仓库只有它一个使用者。
- 入戏里别的输入框（由头 `rp-premise`、对话输入等）状态和输入框在同一棵树里同一轮更新，没有晚一拍，不是这个毛病，没动。
- **创作区 `CardEditSheet`（`card-edit-input`）不是同病，没改**：它用的是非 inline 的 `Sheet`（原生 Modal，直接画在自己的位置），文字 state 在父组件 `drafts` 里，`value` 和 `onChangeText` 同一轮更新，RN 不会发回写命令。它还靠受控来「收起后草稿留着」。如果用户在那边也遇到拼音问题，再照这次的办法改。

## 没验证的 / 没做的

- **真机没试**：结论里「拼音能正常输入」是从 RN 源码推出来的，加上本机证明了「JS 不再回写」。要用户在 iPhone 上用中文键盘试「修改」「自己写一句」「写由头」三处。
- 语音输入为什么改前没事，是推测（见上）。
- 接近 2000 字上限时拼音可能断（RN `maxLength` 的既有行为），没处理；这个框平时写一两句话，碰不到。
- 没装到设备，没 push，没发 OTA。

## 自检结果

- `npx tsc --noEmit`：通过（exit 0）。
- `npx jest src/lib/ai src/reader src/writer`：59 个文件、870 条全过（约 80 秒）。
- 日志在 `D:/Games/ai-writer/tmp/rp-input-ime-20261231/`（不进仓库）。

## 结论范围

- 这份报告只回答一件事：入戏 · 番外的行动输入浮层为什么打不了中文拼音、怎么改。
- 证据是 RN 0.86.0 的源码（上面列了文件和行号）和 jest 里用真 `TextInput` 复现到的「旧文字回写」；**不是真机实测**。
- 「改后拼音正常」要以用户真机为准；真机上如果还有问题，说明还有别的原因，这份结论不能拿来排除它。
- 不涉及创作区、对话模式、安卓。
