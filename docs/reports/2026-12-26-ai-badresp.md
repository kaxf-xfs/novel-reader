# 问书报「AI 服务返回的内容无法识别」——根因与修复（2026-12-26）

分支 `agent/nr-ai-badresp`。全是 JS 改动，走在线更新即可，不用重出安装包。

## 结论

**根因找到了，问题出在我们自己的代码，不在用户的设置，也不在 DeepSeek。** 流式回答的切行代码在 iPhone 的 JS 引擎（Hermes）上，把收到的每一行都解成了「100,97,116,97,…」这样的数字串，一行 `data:` 都认不出来，最后走到 `bad-response`。也就是说，只要在真机上用问书或前情提要，**不论填的是什么地址、什么模型，每次都会报这句话**。图鉴、章节小结走的是另一条请求路径，所以没坏（截图里「于凤舞是谁？」这些建议问题能出来，说明那条路径一直是通的）。

修完后，同一套代码在模拟 Hermes 的环境下对真实 DeepSeek 接口能正常逐字出答案。另外按任务要求补了几层兜底：流式拿不到正文时自动改用一次普通请求；DeepSeek 官方接口关掉思考；其他服务的思考型模型会显示「正在思考」，没给出正文时说清原因，不会显示一个空回答；地址填成网页时直接说明；出错时有可展开的「详情」；设置里加了「测试连接」。

## 根因和证据

### 出错的那一行

`src/lib/ai/client.ts`（修之前第 305 行）：

```ts
const line = pending.subarray(0, nl).toString('utf8');
```

`pending` 是 `buffer` 包的 `Buffer`。按 JS 规范，`subarray()` 会用 `Symbol.species` 造一个同类对象，所以结果还是 `Buffer`，`toString('utf8')` 得到的是文字。**Hermes 不支持 `Symbol.species`**，`subarray()` 返回的是普通 `Uint8Array`，而普通 `Uint8Array` 的 `toString()` 会把每个字节用逗号连起来。

### 证据

1. **Hermes 官方文档**（`facebook/hermes` 仓库 `doc/Features.md`，main 分支和 static_h 分支都有）原文：「`Symbol.species`: Not supported. … subclass propagation is missing outright … The same applies to TypedArray methods such as `subarray`.」
2. **Hermes 命令行实测**（官方 v0.13.0 的 Windows 版，用完已删），用 App 实际打包进去的那份 `buffer@6.0.3`：
   ```
   concat isBuffer: true
   subarray isBuffer: false ctor: Uint8Array
   subarray toString: 100,97,116,97,58,32,123,34,99,104,111,105,99,101,115,34,58,9…
   slice toString: data: {"choices":[{"delta":{"content":"你好"}}]}
   ```
   同一段脚本在 Node 里 `subarray toString` 输出正常文字。
3. **Jest 复现**：`src/lib/ai/__tests__/chatStreamDevice.test.ts` 把 `buffer` 换成真机同款的 npm 包，再把 `Uint8Array.prototype.subarray` 改成 Hermes 的行为。旧代码在这个环境下抛出的正是 `client.ts:324` 的 `bad-response`，就是用户截图上那句话。
4. **真实 DeepSeek 接口 + 模拟 Hermes**：旧代码请求 `deepseek-chat` → `bad-response`；新代码请求 `deepseek-chat` / `deepseek-flash` / `deepseek-v4-pro` → 都正常返回「你好」。

### 为什么之前的测试全绿

Jest 跑在 Node 上，`import { Buffer } from 'buffer'` 拿到的是 Node 自带的 Buffer（Node 24 的 `Buffer.prototype` 自己带 `subarray`），所以 `subarray` 结果还是 Buffer。只有打包进 App、跑在 Hermes 上才是另一个样子。12-24 的报告里写过「流式真机没验证」，这次正好撞上。

### 主 agent 列的三个可疑方向

- ①「expo/fetch 读到空」：不是。读到了数据，是我们自己解码坏了。（读源码看到 expo/fetch 在 iOS 上会先把收到的数据缓存起来，开始读时一次交出，不会丢。）
- ②「地址返回网页」：不是这次的原因，但已经按要求处理（见下文）。
- ③「思考型模型」：不是这次的原因（这次哪种模型都会坏），但确实是另一个隐患，已处理。

## 改了什么

| 文件 | 改动 |
|---|---|
| `src/lib/ai/client.ts` | **根因修复**：切行改成普通 `Uint8Array` 加下标，解码用 `Buffer.from(arrayBuffer, offset, len).toString('utf8')`，在 Hermes 和 Node 上结果一样。运行时交来的数据块不管是 `Uint8Array`、`ArrayBuffer`、数组还是字符串都先统一。<br>**兜底**：流式一个字的正文都没拿到（空 body、读不出、乱码 / gzip、只有思考、读的过程中报错）→ 自动改用一次普通请求，走 RN 自带的 fetch，不经过 expo/fetch，用户只会觉得「这次没有逐字出来」。已经显示了一部分正文再断开的，不重发。<br>**网页**：返回内容是 HTML（200，或 4xx 网页，比如 `www.deepseek.com` 会回 403 网页）→ 新错误类型 `not-ai-endpoint`，不重发。5xx 网页仍算「服务暂时出问题」。<br>**思考**：对 `https://api.deepseek.com` 发送 `thinking: {type: "disabled"}`；其他服务收到 `reasoning_content` 时回调 `onReasoning`；最后还是没正文就报 `empty-response`。非流式正文为空或 null 也报 `empty-response`（唯一例外：没有思考、只是被长度截断的空串照原样返回，因为图鉴抽取要靠它拆块重试）。<br>**诊断**：`AiError.detail` 是一行脱敏诊断，包含状态码、content-type、地址、模型、收到的字节数、返回内容的前 200 字，key 替换成 `***`。 |
| `src/lib/ai/errorText.ts` | 新增「这个服务地址返回的是网页，不是 AI 接口……」「AI 这次没有给出回答（思考型模型可能把长度用完了）……」两句；「无法识别」那句改成指向「详情」和「测试连接」。所有提示仍然只从这一个文件出。 |
| `src/lib/ai/connectionTest.ts`（新） | 「测试连接」的逻辑：用当前填写的值发一句「只回复一个字：好」，走的路径和问书完全一样，结果翻译成一句话加一行详情。能分辨三种结果：可以逐字显示 / 逐字显示没成功、已自动改用整段返回 / 出错。 |
| `src/settings/AiSettingsModal.tsx` | 模型输入框下面加「测试连接」按钮。不用先保存；地址不是 `https://` 开头时直接提示（这种地址保存时会被悄悄换回默认地址，以前没有任何提示）。 |
| `src/reader/AiPanel.tsx`、`useAiChat.ts`、`chatThread.ts` | 出错卡左下角加「详情」，默认收起，点开显示诊断（可以长按复制）。诊断存进这本书的本地对话记录，重试成功后清掉。阶段提示新增「正在思考」。 |
| `src/screens/ReaderScreen.tsx` | 问书时把 `onReasoning` 接到「正在思考」阶段（只改了 1 行）。 |
| `scripts/ui-preview/` | 新增 `aierror`、`aisettings` 两个预览场景。 |

没有动创作区（`src/writer/`、`src/lib/writer/`），也没有动 `nr-live-text` 改的文件。

## 思考型模型怎么处理（出处）

DeepSeek 文档（2026-12-26 读）：

- https://api-docs.deepseek.com/guides/thinking_mode ：思考模式默认开启（「Thinking mode is enabled by default」）。开关是 `{"thinking": {"type": "enabled/disabled"}}`，也可以用 `reasoning_effort`。
- https://api-docs.deepseek.com/api/create-chat-completion ：`thinking` 对象「When this object is provided, `type` is required and takes precedence over `reasoning_effort`」。流式时思考内容放在 `delta.reasoning_content`，和 `content` 同级。

伴读和后台整理都是照着已读原文回答，不需要思考，所以**对 DeepSeek 官方地址一律关掉**。实测 `deepseek-chat`、`deepseek-flash`、`deepseek-v4-pro` 三个模型都接受这个参数，也都不再思考。其他服务不认识这个字段，可能直接报 400，所以不发给它们；这些服务如果配的是思考型模型，就显示「正在思考」，等正文出来。

**顺带发现，建议另外处理**：DeepSeek 文档写明 `deepseek-chat` / `deepseek-reasoner` 是旧名字（更新日志 2026-04-24：「will be discontinued」）。实测故意填错模型名时，接口回复「The supported API model names are deepseek-flash, deepseek-v4-pro」。`deepseek-chat` 现在仍能用，但随时可能下线。App 的默认模型还是 `deepseek-chat`，建议改成 `deepseek-flash`（关掉思考后效果和以前一样）。这次没改，因为改默认值会影响已有设置的语义，等你决定。

## 测试

- `tsc --noEmit`：通过。
- 全量 `jest`：1289 条，1189 过、98 跳过（缺本地语料的用例）、2 条失败。失败的是 `LibraryScreen`「长按删除」和创作区「修改行动卡」，都在没改过、也不依赖 AI 代码的文件里；单独重跑都通过（2/2、45/45），是全量并发时机器忙导致的超时。新增 `chatStreamDevice.test.ts`（19 条，覆盖：Hermes 下的 subarray、逐字节喂入、`\r\n` 分行、一个块里多行、一行被切在两个块里、空 body、空 `text()`、没解压的 gzip、不认识的 JSON、200 网页、4xx 网页、5xx 网页、思考后出正文、只有思考、DeepSeek 才发 `thinking`、已出部分正文不重发、非流式正文为空 / null / 被截断、HTTP 错误详情脱敏）、`connectionTest.test.ts`（4 条），以及 AiPanel「详情」、设置页「测试连接」、对话记录保存诊断的测试。
- **真实 DeepSeek 接口**，共 12 次调用，都是很短的输入。Node 里用 `https` 包了一个真正能逐块读取的 fetch，再模拟 Hermes：

  | 情况 | 结果 |
  |---|---|
  | 旧代码，deepseek-chat 流式 | `bad-response`（复现） |
  | 新代码，deepseek-chat / flash / v4-pro 流式 | 都正常返回「你好」，没有走兜底 |
  | 新代码，flash 非流式 + json_object | 正常 |
  | 打开思考、max_tokens 40 | 「正在思考」回调触发 1 次；改用普通请求后仍然没正文 → `empty-response`，诊断写着「流式只有思考没有正文」 |
  | 地址填 `https://www.deepseek.com` | 403 网页 → 「这个服务地址返回的是网页，不是 AI 接口」 |
  | 测试连接（flash） | 「连接正常，回答可以逐字显示。」，回复「好」，489 毫秒 |
  | 测试连接（模型名填错） | 「AI 服务没有接受这次请求，可能是模型名不对……」，详情里有 DeepSeek 的原话 |

- 截图（react-native-web 渲染，不是真机；字体是雅黑）：`2026-12-26-ai-badresp/` 里 4 张：出错卡展开详情（浅色 / 深色）、测试连接（流式失败改用整段返回 / 地址是网页）。

## 用户手机上是哪种情况

**几乎可以肯定就是上面的根因**：它不挑地址、不挑模型，在 Hermes 上每次问书都会坏，和截图完全吻合。用户填的是什么地址和模型，对这个问题没有影响（主 agent 不用再等设置截图来判断这件事）。

修好之后还可能遇到的情况，现在都有明确提示：
- 填的是思考型模型：官方 DeepSeek 地址已经关掉思考；其他服务会显示「正在思考」，没给出正文时提示换不带思考的模型。
- expo/fetch 在这台手机上流式读不到数据（没验证过，但以防万一）：自动改用整段返回，功能正常，只是不逐字显示。「测试连接」会直接说出是哪种。
- 地址填错：说明返回的是网页。

## 真机怎么验（在线更新之后）

1. 打开任意一本书 → AI 伴读 → 问一句。**预期**：先显示「正在翻找读过的内容」→「正在组织回答」，然后字一个一个出来。
2. 「设置」→「测试连接」。**预期**：「✓ 连接正常，回答可以逐字显示。」，模型回复「好」。
   - 如果显示「连接正常，但逐字显示没成功，已自动改用整段返回」：说明 expo/fetch 在真机上还有问题（问书能用，只是不逐字）。把这屏截图发回来。
   - 如果是红字错误：把下面那行详情截图发回来，状态码、类型、返回开头都在里面。
3. 问书再出错时，点出错卡左下角的「详情」再截图。

## 结论范围

- **真机没有验证。** 根因是靠 Hermes 官方文档、Hermes v0.13 命令行实测和 Jest 模拟三方面确认的；App 实际用的是 RN 0.86 自带的 Hermes，不是 0.13，但官方文档写明这个版本线同样不支持 `Symbol.species`。修复后在真实 iPhone 上能不能逐字显示，要等在线更新后按上面的步骤看。
- expo/fetch 在 iOS 上流式本身是否正常，没有真机证据。读了源码，没发现问题，而且就算有问题，现在也会自动退回整段返回。
- 界面截图来自 react-native-web，看不出苹方字体下的排版和键盘的影响。
