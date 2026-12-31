# 新书自动封面：手机端（2026-12-30）

## 一句话结论

手机端做完了：电脑画好的封面会自动下载到手机本地、书架立刻换图（图上的书名由 App 叠上去），长按没有内置插画的书多一项「重新生成封面」，删书时本地图一起删。全是 JS 改动，走在线更新，不用重出安装包。**电脑端接口还没上线时一切照旧**（问不到清单就静默，继续显示色块）。真机上还没跑过，要等电脑端那一路做完一起联调。

设计和复审见 `2026-12-30-auto-cover-design.md`、`2026-12-30-auto-cover-review.md`。

## 改了什么

| 文件 | 内容 |
|---|---|
| `src/lib/library/localCovers.ts`（新） | 本地封面存取（纯逻辑）。文件名 `<bookId>-v<版本>.jpg`；保存 = 下到临时文件 `…​.part.jpg` → 校验（大于 0、不到 1 MB、能解码）→ 改名 → 删旧版本；不过就删临时文件、旧图原样留着。启动扫一遍目录（每本取最新版本，旧版本和下到一半的顺手清掉）。书 id 只认 `^[A-Za-z0-9_-]{1,64}$`，不会被带着路径写到别处。另有「全 App 共用的那一个」供 `BookCover` 读，封面一变就通知界面 |
| `src/lib/library/expoCoverFiles.ts`（新） | 设备上的落盘：`<documentDirectory>/covers/`，下载用 expo-file-system 57 的 `File.downloadFileAsync(url, file, { headers, idempotent: true })`（对过 `node_modules/expo-file-system/build/File.d.ts`、`NetworkTasks.types.d.ts`，没用旧接口）；能不能解码用 `Image.getSize`，10 秒不回当解不开 |
| `src/lib/sync/coversClient.ts`（新） | 三个接口的客户端（都带口令头，地址走和 `upload.ts` 一样的「创作地址表 + 探路」）+ 什么时候问：外面每触发一次就问一次清单、下新版本；`pending > 0` 就在前台每 30 秒再问，从最近一次触发算起最多 10 分钟，到点不在前台就停。清单里不合规矩的条目（书 id 带路径、取图路径不在 `/api/reader-covers/` 下）直接丢。下坏的那张 5 分钟内不重下 |
| `src/lib/sync/deviceCovers.ts`（新） | 设备上的组装：数据同步每成功一次、App 每回到前台一次、启动接上的当时，各问一次。只下「手机上还在、又没有内置插画」的书（电脑那份清单是全量的） |
| `src/lib/sync/snapshot.ts` | 每本书多两个字段：`hasBuiltinCover`（`getCoverArt(title) !== null`）、`coverVersion`（本地版本号，没有是 null） |
| `src/lib/sync/deviceSync.ts` | 把本地版本号接进快照（多一个可选参数）。**`upload.ts`、`syncManager.ts` 一行没动**，上传路径和请求体不变 |
| `src/library/BookCover.tsx` | 多一个可选的 `bookId`。显示顺序：内置插画 → 本地下载的 → 色块。本地那档 = 图 + 书名叠在下方约 38%（金色 `Songti SC` 粗体，深色半透明压底，上沿一小条浅一档当过渡；没加渐变库）。图显示不出来就退回色块。没传 `bookId`（创作区那几本）行为不变 |
| `src/screens/LibraryScreen.tsx` | 三处 `BookCover` 都传了书 id；长按菜单：没有内置插画的书多一项「重新生成封面」，点完给一句结果（已经让电脑重画了 / 刚重画过，一小时一次 / 没连上电脑）；删书后删这本书的本地封面（删不掉不影响删书） |
| `App.tsx` | 接线：建封面那一套、把版本号给同步、挂上触发 |
| `scripts/ui-preview/` | 多两个场景 `library-<主题>-local`、`library-<主题>-localcards`，看叠字效果 |

没加依赖；没动 `.gitignore`、`coverArt.ts`、`assets/covers`。

## 和契约对得上的地方

- 口令头 `x-reader-sync-token: novel-reader-sync-2026`：清单、取图、重新生成三个请求都带（测试里有断言）。
- `GET /api/reader-covers` 读 `covers[].bookId / version / path` 和 `pending`；取图地址 = 这次问清单用的 base URL + `path`。
- `POST /api/reader-covers/regenerate`，body `{"bookId":"…"}`；429 → 提示「刚重画过」。
- 版本对比用「不相等就下」而不是「更大才下」：电脑那边数据清过、版本号从头再来时，手机也能跟上。

## 测试

- `npx tsc --noEmit`：干净。
- 相关套件 `src/lib/sync`、`src/lib/library`、`src/library`、`src/screens/__tests__/LibraryScreen`：16 个套件 181 条全过。新增的：
  - `localCovers.test.ts`：扫目录取最新 / 清旧；保存带请求头、先临时后改名；换版本换文件名删旧；下载失败 / 过大 / 空文件 / 解不开 → 旧图还在、没留临时文件；怪书 id 不下载；同一本同时只下一张；删书清干净。
  - `expoCoverFiles.test.ts`：mock `expo-file-system` + `Image.getSize`，走真的落盘代码把上面那条路再跑一遍（含 `downloadFileAsync` 的参数）。
  - `coversClient.test.ts`：清单解析和过滤；三个请求的路径 / 口令 / 探路；有新版本才下；`pending > 0` 每 30 秒问一次；**10 分钟上限**（一共问 21 次就停）；**不在前台停**、回前台接上；问不到静默；重新生成后马上问并轮询；429 不轮询。
  - `deviceCovers.test.ts`：同步成功 / 回前台 / 启动各触发一次；同步失败、从磁盘补回来的旧状态不触发；有内置插画的书、手机上没有的书不下。
  - `snapshot.test.ts`：两个新字段（有内置 → true；没接本地封面 → null；读版本号出错只记一句）。
  - `BookCover.test.tsx`：三档（内置 / 本地 + 叠字 / 色块）、内置优先、没传 bookId 不变、下好立刻换图、换版本换地址、删掉退回色块、图坏了退回色块。
  - `LibraryScreen.test.tsx`：长按菜单（没内置 → 有这一项；有内置 → 没有；没接 → 照旧）、三种结果的提示、删书删本地图、三处封面都拿到书 id。
- 测试里没有真发网络请求，也没碰真文件。
- 全量 `npx jest`（145 个套件）：第一遍 1953 过、8 条失败，失败的 8 个套件都不在这次改动范围内（`BookAtlas`、`ReaderSync`、`AiSettingsModal`、`RoleplayLayers`、创作区 `story-live / header / jump / nav`），单个套件耗时 60～230 秒，当时同时在跑预览打包和截图。**把这 8 个套件单独重跑，全部通过**（连同封面相关的一共 17 个套件 196 条），所以判断是机器忙时超时，不是这次改坏的。没有在空闲的机器上把全量再完整跑一遍。
- 界面自查：`scripts/ui-preview` 截了 `library-dark-local`、`library-dark-localcards`（390×844）。44 / 50 / 72 三种宽度下叠字都在压底条里，长书名两行后省略，没内置没本地的那本还是色块。

## 遗留和没验证的

1. **真机没跑过**。两件只有真机能确认：`File.downloadFileAsync` 带请求头下载能不能通；`Image.getSize` 认不认 `file://` 本地图（不认的话所有图都会被判「解不开」，表现是一直色块——到时把校验换成看 JPEG 文件头，改动很小）。
2. **叠字好不好看没定论**。预览里没有「不带字的图」，是拿一张定稿插画顶替的，只能看位置和大小；字体在预览里也不是宋体。要等第一张真的图下来在手机上看，再调字号 / 压底深浅。
3. **电脑端接口还没有**，整条链路没联调过。在那之前手机每次同步成功会多发一个很小的 GET，拿到 404 就静默。
4. 书改名改成了内置插画的书名：内置的优先，本地那张留在手机上不显示，删书时才清。没专门处理。
5. 重新生成的结果提示用的是系统弹窗（和现有的长按菜单一致），没做成不打断的轻提示。
6. 走隧道（蜂窝流量）时轮询和下载不另外限速：清单很小，一张图约 200 KB，每天最多 6 张。

## 验收要点（联调时）

1. 电脑端接口上线后，手机在家打开 App → 电脑收到的快照里每本书有 `hasBuiltinCover`、`coverVersion`；内置那几本是 `true`。
2. 导入一本没有内置插画的新书 → 留在书架页不动，几分钟内色块自动换成图，下方叠着书名。
3. 开飞行模式重开 App → 封面还在。
4. 长按这本书 →「重新生成封面」→ 提示已经让电脑重画 → 几分钟后换成新图；一小时内再点 → 提示刚重画过。
5. 长按有内置插画的书 → 没有「重新生成封面」。
6. 删掉这本书再看：书没了；之后电脑清单里还有它也不会再下回来。
7. 电脑关机时用 App：一切照常，没有报错弹窗。

## 结论范围

- **跑过测试确认的**：上面「测试」一节列的行为（全在 jest 里，网络和文件是假的）；类型检查。
- **看过截图确认的**：书架两种布局下叠字的位置、截断、和色块 / 内置插画并排的样子（网页预览，字体不是手机上的）。
- **读类型声明确认的**：`expo-file-system` 57 的 `File.downloadFileAsync` / `rename` / `delete` / `size`、`Directory.list` / `create` 的签名。
- **没验证的**：真机上的下载、解码校验、叠字观感；和电脑端的联调（接口还没上线）；iOS 上换文件名后图片缓存确实不串（按复审的做法做了，没在真机上看）。
- **没做的**：电脑端（ai-writer）一行没碰；内置 13 张图和 `coverArt.ts` 没动；创作区的书不在这轮。
