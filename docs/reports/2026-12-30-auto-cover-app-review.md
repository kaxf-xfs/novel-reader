# 复审：新书自动封面手机端 + 和电脑端对缝（2026-12-30，只读）

审的对象：novel-reader `b3adcc2`（已合 main `ceee7a4`）；电脑端对照 ai-writer `004f12d`（`src/lib/reader-covers/*`、`src/app/api/reader-covers/*`、`scripts/reader-covers-worker.ts`）。上一轮设计复审的 4 条必须改，手机端这边都落实了（只认 `false` 排队、单独问清单不动上传、换版本换文件名、口令 / 书 id 白名单）。

## 一句话结论

**能合，能随 OTA 发出去，没有必须修的。** 两边的接口路径、口令头、返回字段、版本号规则、`hasBuiltinCover` 的读法都对得上。担心的几个风险点查下来都不成立：`Image.getSize` 能读本地 `file://` 图，换版本时文件名跟着换所以不会显示旧图，版本号不会造成死循环下载，电脑关机时也不弹窗。有 3 条建议值得顺手改，主要是：电脑端今天额度用完、还有书排着的时候，手机会一直每 30 秒问一次；还有长按「重新生成」时，三种结果的提示有两种说错了原因。

---

## 一、和电脑端对缝

| 项 | 手机端 | 电脑端 | 结论 |
|---|---|---|---|
| 清单 | `GET base + /api/reader-covers`，带 `x-reader-sync-token`（`coversClient.ts:118-147`） | `route.ts:18` 验口令，回 `{ok, covers, pending}` | ✅ |
| 清单字段 | 只认 `ok === true`；条目要求 bookId 过白名单、version 是 ≥0 的整数、`path` 以 `/api/reader-covers/` 开头，不合规的丢掉（`coversClient.ts:70-93`） | `path` = `/api/reader-covers/image?bookId=…&v=…`（`store.ts:356`），版本从 1 起 | ✅ 前缀校验能挡住电脑给出的外站地址。手机收 `v=0` 而电脑永远不发，宽一点无害 |
| 取图 | 地址 = 这次问清单用的 base URL + `path`，带同一个口令头，用 `File.downloadFileAsync`（`expoCoverFiles.ts:46`） | 验口令、`v` 只认 `^[1-9]\d{0,5}$`（`image/route.ts:26`），没图回 404 | ✅ 走局域网还是走隧道，都和问清单时用同一条路 |
| 重新生成 | `POST /api/reader-covers/regenerate`，body `{"bookId"}`；200 且 `ok:true` 算成功、429 算「刚重画过」、其余都算「没连上」（`coversClient.ts:149-164`） | 400 / 401 / **404（电脑还不认识这本书）** / **429 有两种原因（一小时内第二次、队列满）** / 500（`regenerate/route.ts:39-41`） | ⚠️ 能用，但提示说错了原因，见建议 2 |
| `hasBuiltinCover` | 每本书都有，`getCoverArt(title) !== null`（`snapshot.ts:292`），和长按菜单（`LibraryScreen.tsx:120`）、下载过滤（`deviceCovers.ts:362-365`）用的是同一个函数 | 只认 `=== false`（`store.ts:284`），旧 App 没这个字段就不排 | ✅ 三处判法一致。旧快照不会把内置 9 本排进去 |
| `coverVersion` | 有就是本地版本号，没有是 null（`snapshot.ts:293`） | **电脑端没读这个字段** | 可忽略：留着方便日后排查 |
| 书 id | 导入时生成 `时间戳36进制-随机7位`（`importBook.ts:89`） | 白名单 `^[A-Za-z0-9_-]{1,64}$` | ✅ 两边都过得了 |
| 清单 / 取图出错 | 非 2xx、超时、解析不了 → 抛错，被 `runOnce` 吞掉（`coversClient.ts:238-246`）；取图非 2xx 时原生层直接 reject（`expo-file-system/ios/FileSystemDownload.swift`，看 `statusCode` 在不在 200～299）→ 记下失败，5 分钟内不重下 | — | ✅ 全程静默 |

**手机端自己定的几处，都合理：**
- 只下「手机上还在、而且没有内置插画」的书（`deviceCovers.ts:362-365`）：电脑的清单是全量的，这样删掉的书、有内置插画的书都不会下回来。
- 版本「不相等就下」，不是「更大才下」（`coversClient.ts:228`）：电脑数据清掉、版本从 1 重来时，手机也能跟上。
- 下坏的那张 5 分钟内不重下（`coversClient.ts:231`），记录只在内存里：不会形成死循环，代价最多是每 5 分钟重下一张约 200 KB 的图。
- 叠字前去掉书名号和引号（`BookCover.tsx:31-33`）。

---

## 二、风险点逐条核实

1. **`Image.getSize` 认不认本地 `file://` 图：认。** RN 0.86 的 `Image.getSize` 走 `NativeImageLoaderIOS.getSize` → `RCTImageLoader getImageSizeForURLRequest`；file 协议（不在 bundle 里的）由 `RCTFileRequestHandler` 处理（`node_modules/react-native/Libraries/Network/RCTFileRequestHandler.mm:42-44`，只要 scheme 是 `file`、又不是 bundle 里的资源，就接这个请求）。图片格式按内容识别，不看 `.part.jpg` 这个后缀。所以「全部被判解不开、一直显示色块」基本不会发生，**不用改成看 JPEG 文件头**。真机上第一张图下来时看一眼就行，见建议 3 里的兜底写法。
2. **iOS 图片缓存会不会显示旧图：不会。** 每个版本的文件名都不一样（`<id>-v<N>.jpg`，`localCovers.ts:63-65`），`BookCover` 的 `source.uri` 也跟着换（`BookCover.tsx:38,65`）；新图先换上（`emit`），之后才删旧文件（`localCovers.ts:172-174`）。唯一的漏洞是电脑数据清空后又画出一张同号的 `v1`，而且同一次打开 App 里旧的 `v1` 正好显示过，才可能看到旧图。概率极低，可以不管。
3. **版本号会不会造成死循环重复下载：不会。** 电脑的版本比手机小时，手机照样下电脑那张，存好后把本地那张删掉，两边版本就一致了。下载一直失败时，每 5 分钟最多重试一次；同一本书同时只下一张（`localCovers.ts:185-195`）。
4. **下好之后界面怎么刷新：会刷新。** store 一有变化就喊 `emit` → `installLocalCovers` 转给全局监听 → `BookCover` 的 `useSyncExternalStore` 拿到的快照是字符串，变了就重画（`localCovers.ts:241-268`、`BookCover.tsx:38`）。目录扫完也会喊一次。
5. **离线 / 电脑关机时：不弹窗。** 只有用户自己点「重新生成」才会弹结果提示，其余都静默。请求量：每回到前台一次，就重新探一遍地址（局域网 + 隧道并行，最多 15 秒），所有地址都不通时再查一次能不能上网。`pending > 0` 时电脑恰好关机的话，接下来 10 分钟内每 30 秒这样探一次。都是很小的请求，可以接受。
6. **快照多两个字段会不会把别的东西弄坏：不会。** 手机端只有 `snapshot.ts` 自己用 `SnapshotBook`。上传的请求体格式不变（`upload.ts` / `syncManager.ts` 没动）。电脑端用 `raw.hasBuiltinCover !== false` 读，多出来的字段别的地方不读。读版本号出错时走 `safe`，退回空 Map（`snapshot.ts:254`）。

**复跑结果**：`npx tsc --noEmit` 退出码 0；`npx jest src/lib/sync src/lib/library src/library src/screens/__tests__/LibraryScreen.test.tsx --ci` 16 个套件、181 条全过，和主 agent 报的一致。

---

## 三、必须修

无。

## 四、建议（按价值排序）

1. **电脑端额度用完、队列里还有书时，手机会一直轮询，还会反复把小工叫起来（两边联动）。**
   - 手机端：`pending` 是电脑全机的队列长度（`store.ts:358`），今天额度用完的书会一直留在队列里。手机每次同步成功都会把 10 分钟的轮询窗口往后推（`coversClient.ts:276`），而在家读书时大约 30 秒就同步一次（`syncManager.ts:65`），所以 App 开着的时候基本是一刻不停地每 30 秒问一次。走隧道时同样是每 30 秒问一次，轮询不管走的是哪条路。
   - 电脑端：清单接口发现 `pending > 0` 就调 `ensureCoverWorker()`（`route.ts:26`）。额度为 0 时它直接退出（`launch.ts:106`），这没问题。**但如果小工是因为会员限流退出的**（`worker.ts` 里的 `stoppedBy: "limit"` → 脚本 `reader-covers-worker.ts:56` 直接退出），额度又还没用完，手机每 30 秒问一次清单，就会把小工重新拉起来一次。每次拉起都要占一次额度，再调一次 Claude 写描述，再撞一次限流，几分钟内就把当天 6 次额度耗光了。有每日 6 次上限兜底，损失有限，但纯属浪费。
   - 改法（二选一，或者都做）：电脑端被限流后记一个「X 点之前别再起小工」，清单里再多回一个 `drawing`（正在画的本数）或者 `retryAfter`；手机端只有在「刚点过重新生成」或者「清单里 `pending` 变了」的时候才轮询，连续几次清单都没变化就停。**这条主要该电脑端改**，请转给 `reader-covers-server-review`。
2. **长按「重新生成」的提示说错原因**（`LibraryScreen.tsx:134-135`、`coversClient.ts:154-155`）：
   - 404 的意思是「电脑还没收到这本书」：刚导入、30 秒的同步还没推上去时点，就会遇到。现在提示的是「没连上电脑」，应该改成「电脑还没收到这本书，过一会儿再试」。
   - 429 也可能是「队列满了」，现在一律提示「一小时只能重画一次」。可以读回包里的 `error` 字段直接显示，或者改成笼统的「电脑那边暂时排不上，晚点再试」。
   - 「大约几分钟」这句在当天额度用完时不对（要等到明天才画）。可以去掉「几分钟」，只说「画好会自动换上」。
   - 另外，电脑关机时点这一项，要等 15～20 秒（探地址 15 秒 + 查网 5 秒，`client.ts:55,63`）才会弹出提示，这段时间界面上没有任何反应。可以点下去就先给一句「正在联系电脑…」，或者把超时缩短。
3. **真机第一张图下来时盯两件事，再决定要不要加兜底**：①带请求头下载能不能通（看电脑端日志有没有 401）；②有没有出现「下了图却一直是色块」。如果②出现了，说明 `Image.getSize` 的判断和预期不一样。兜底很简单：在 `expoCoverFiles.ts:50-70` 的 `canDecode` 里，`getSize` 失败时再读前 3 个字节，看是不是 `FF D8 FF`。按上面第二节的分析，大概率用不上，不必提前加。

## 五、可忽略

- 下载过程中删书有个很小的空当：清单那一轮先算好了「要下哪些书」，然后用户删了书，这张图可能在 `remove` 之后才落盘（`coversClient.ts:221-232`、`localCovers.ts:196-214`）。结果只是 covers 目录里多一个约 200 KB 的孤儿文件，书架上不显示。
- 启动时 `attach` 问一次，紧接着第一次同步成功又问一次，前后脚两个清单请求，量很小。
- `createDeviceCovers` 写在 `useMemo` 里，带着 `installLocalCovers` 这个副作用：只有在 StrictMode 下才可能装错实例，App 没开 StrictMode，正式包也不会走这条路。
- 「创作」tab 首页的 `BookCover`（`writer/screens/HomeScreen.tsx:194,262`）没传 `bookId`，所以不显示本地封面。这是设计上就这么定的（创作区的书不在这一轮）。
- `bytes` 为 0 时返回的失败原因写的是 `'too-large'`，名字不准，但不影响行为。

---

## 给用户的话

1. 手机端这部分可以随在线更新发出去。电脑端服务没开时一切照旧（还是色块，不弹窗）；开了以后，新书的封面会自动下载下来，换上图、叠上书名。
2. 要等电脑端上线后，真机联调时看第一张图：下载能不能通、书名叠得好不好看。代码层面没发现会导致「一直是色块」或者「换了图还显示旧图」的问题。
3. 建议顺手改两处小地方：电脑当天额度用完时，手机别一直每 30 秒去问；长按「重新生成」的提示把原因说对（「电脑还没收到这本书」「排队满了」现在都说成了别的）。

## 结论范围

- **读代码确认的**：手机端 `localCovers.ts`、`expoCoverFiles.ts`、`coversClient.ts`、`deviceCovers.ts`、`snapshot.ts`、`deviceSync.ts`、`BookCover.tsx`、`LibraryScreen.tsx`、`App.tsx` 的改动；电脑端 `004f12d` 的三个接口、`store.ts`、`launch.ts`、`worker.ts`、`scripts/reader-covers-worker.ts`、`reader-sync` 新增的那 6 行。
- **读依赖源码确认的**：`expo-file-system` 57.0.0 的 iOS 下载实现（非 2xx 时 reject；`idempotent` 时先删再移动）；RN 0.86 的 `Image.getSize` 和 `RCTFileRequestHandler` 怎么处理 `file://`。
- **复跑确认的**：`tsc --noEmit` 通过；相关 16 个 jest 套件、181 条全过。
- **没验证的**：真机下载、解码、叠字的观感、iOS 图片缓存的实际表现；两端联调（电脑端服务还没在真机上跑通过）；全量 jest 没有重跑。
- **没做的**：没改任何代码；电脑端只审了它和手机对接的部分，它内部的出图流程归 `reader-covers-server-review` 审。
