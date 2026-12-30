# 读书数据自动同步到电脑（App 这一半，2026-12-30）

分支 `agent/reader-sync-app`（从 main `2f3e25e` 起）。没 push、没合 main。电脑那一半（接收接口）在另一条任务 `agent/reader-sync-server`，契约没动。

## 一句话结论

- **做完了，单测全过，真机还没验。** 手机上的读书数据会自己推到电脑：回到前台推一次，数据一变 30 秒内推一次，AI 设置最下面还有个「同步到电脑」按钮可以手动推。
- **现在电脑上还收不到**：我写报告时本机 3000 端口的写作服务对 `/api/reader-sync` 回的是 404，接收接口还没上线。它上线之前，手机上那一节会显示「电脑上的写作服务还没有接收同步的接口，要先更新电脑那边」，上线后自动好，不用改 App。
- **快照里没有 API key**，有三道闸，测试锁住了（见下）。书的正文也不传。

## 快照长什么样

电脑收到后存成 `data/reader-sync/iphone.json`（每台设备只留最新一份；设备名固定写 `iphone`，不带系统版本，免得升级系统后变成另一个文件）。外层是契约的 `{ device, appVersion, at, snapshot }`，`snapshot` 是：

```jsonc
{
  "schema": 1,
  "builtAt": 1798600000000,
  "config": {
    "appVersion": "1.0.0 · OTA 2026-12-30 03:12",      // 手机上跑的是哪一次 OTA
    "app": { "version": "…", "platform": "ios", "osVersion": "18.1", "updateId": "…", "updateCreatedAt": 0, "runtimeVersion": "…" },
    "reader": { "fontId": "cangEr", "fontSize": 19, "themeId": "dark", "…": "阅读设置原样" },
    "ai": { "baseUrl": "…", "model": "…", "enabled": true, "consentAt": 0, "recapEnabled": true, "recapGapDays": 7, "autoSummarize": false, "hasApiKey": true },
    "aiModel": "…",            // 和 ai.model 一样，单拎出来好找
    "autoSummarize": false,
    "writer": { "servers": [{ "label": "家里（局域网）", "url": "http://192.168.50.139:3000" }], "lastGoodUrl": "…" },
    "roleplayPrefs": { "chatQuality": "fine", "storyQuality": "fine", "lastPersona": {} }
  },
  "totals": { "books": 9, "readingMs": 0, "summaries": 0, "chatTurns": 0, "roleplaySessions": 0 },
  "books": [
    {
      "id": "…", "title": "…", "author": null, "chapterCount": 1888,
      "meta": { "originalName": "…", "encoding": "gb18030", "sizeBytes": 0, "importedAt": 0, "coverColor": "#…", "strategy": "…", "normalizedPath": "…" },
      "progress": { "chapterIndex": 412, "blockIndex": 14, "updatedAt": 0 },   // 眼下读到哪（blockIndex = 章内段落序号）
      "furthest": { "chapterIdx": 430, "blockIdx": 8 },                        // 读到过的最远位置
      "bookmarks": [{ "id": "…", "chapterIndex": 1, "blockIndex": 4, "snippet": "…", "createdAt": 0 }],
      "stats": { "totalMs": 0, "sessionCount": 0, "firstAt": 0, "lastAt": 0, "byDay": [{ "day": "2026-12-30", "ms": 0 }] },
      "codex": { "coveredUptoIdx": 411, "model": "…", "promptVersion": "…", "updatedAt": 0, "json": "{…图鉴原样的 JSON 字符串…}" },
      "summaries": [{ "level": 0, "idx": 0, "summary": "…", "model": "…", "promptVersion": "…", "createdAt": 0 }],  // 先章小结（level 0）后弧小结（level 1）
      "chats": [{ "id": "…", "role": "user", "kind": "ask", "text": "…", "chapterIdx": 3, "createdAt": 0, "status": "done" }],
      "roleplay": {
        "sessions": [{ "id": "…", "mode": "story", "target": "…", "persona": {}, "at": {}, "turns": [{ "…": "每一轮原样，含 weigh / summary / cards" }], "dossiers": { "target": "小传编号" } }],
        "dossiers": [{ "id": "…", "name": "…", "sections": {}, "quotes": [], "runs": [], "…": "小传原样" }],
        "prefs": { "…": "和 config.roleplayPrefs 是同一份，每本书下面都带着" }
      }
    }
  ],
  "errors": []     // 哪一块没读出来就记一句，那一块给空，别的照常
}
```

几点说明：

- **作者一直是 `null`**：书库里没有作者这一栏，不硬猜。
- **不传的**：书的正文（`books/*.txt`）、章节目录（只给章数）、「创作」那边的缓存和记忆。小传里立传用的原文小段（`runs`）是传的——它是小传的一部分，审计小传要看它。
- **密钥的三道闸**（`src/lib/sync/snapshot.ts`）：① AI 设置按白名单挑字段，`apiKey` 不抄，只留 `hasApiKey`；② 装完之后，名字像密钥的字段（apiKey / token / secret / password / authorization）不管嵌在哪都删；③ 所有字符串里只要出现 AI 设置里那串 key 的原文就换成 `***`（防它被上游回显进问书的报错详情）。写作服务那边本来就没有密钥，只传了地址。请求头里的 `x-reader-sync-token` 是契约定的固定口令，不在快照里。

## 在哪触发

全部在 `src/lib/sync/syncManager.ts`，时钟和「在不在前台」是注入的。

| 什么时候 | 怎么推 |
|---|---|
| App 回到前台 | 距上次推成功超过 2 分钟，或者有没推出去的变化，就推。刚启动也算一次，晚 3 秒（不和开屏抢） |
| 数据变了 | 从第一次变化起 30 秒后推一次，这 30 秒里变多少次都只推一次；一直在读书就是每 30 秒一次，不会越推越晚 |
| 手动 | 马上推，不管节流和退避 |
| 请求在路上时又变了 | 等它回来再排下一次，同一时刻只有一个请求 |
| 在后台 | 不自动推；攒着，回前台补上 |
| 失败 | 不打扰。隔 1 → 2 → 5 → 15 分钟自己再试（只在前台），一成功就清零 |
| 走隧道时 | 自动推的间隔拉长到 10 分钟。每次都是整份快照（估计几 MB），在外面多半是蜂窝流量，30 秒一次太费。手动的不受限 |

「数据变了」怎么知道的：**没有改各个功能的代码**，只给存储包了一层「写完喊一声」（`src/lib/sync/dataChanged.ts`）：

- 书库（`App.tsx` 里包）：存进度、加删书签、记读书时长、写小结、**图鉴整理完（putCodex）**、加删书、改书名。
- 问书对话（`expoChatStore.ts`）：存对话时，收到回答就在里面。
- 入戏（`expoRoleplayStore.ts`）：存档写了 / 删了、立了小传、读到更远、偏好变了。
- 阅读设置、AI 设置：写文件时。

所以另外两条任务在改的 `useCodexSession.ts`、`ensureCodex.ts`、`CodexStatusBar.tsx`、`ReaderScreen.tsx`、`CodexModal.tsx` **一行没碰**。收尾时 `git merge main`：main 没有新提交（Already up to date）。

上传（`src/lib/sync/upload.ts`）：地址用「创作」那份地址表（`writer-config.json`，每次上传前重读，隧道地址换了自动跟上），探路用同一个 `WriterClient`（并行探、谁先通用谁、结果记 5 分钟）。POST 不重发；这条路断了就作废探路结果，下次重探。

## 手动入口在哪

阅读页 → 问书面板（图鉴、入戏里也有）的「设置」→「AI 设置」面板 → 滑到最下面，「保存」下方的「数据同步」一节：一个「同步到电脑」按钮，下面一句最近的情况。

- 成功：`4分钟前同步成功 · 2.5 MB · 走家里局域网`
- 失败：`没同步上：电脑没回应（3分钟前）。稍后会自动再试。上次成功：2小时前。`
- 正在推：按钮变成「正在同步…」、点不了，旁边转圈。
- 最近一次的情况存在 `reader-sync-state.json`，重开 App 还在。

截图（`scripts/ui-preview`，新加了 `aisync-<主题>[-fail|-busy|-never]` 场景）我看过 390×844 的深色成功态、纸色正在同步态，和 320×568 的深色失败态：文字没截断，失败那句在最窄的屏上折成两行。**字体和面板的下拉手感预览看不出来，要真机看。**

## 测试

新加 5 个文件，全过：

| 文件 | 管什么 |
|---|---|
| `src/lib/sync/__tests__/snapshot.test.ts` | 设置里没有 apiKey（字段和原文都搜不到，混进报错详情的也被换成 ***）；每本书的进度 / 最远 / 书签 / 时长 / 图鉴 / 章小结 + 弧小结 / 问书 / 入戏存档（每一轮、算的账）/ 小传 / 偏好都在；空书各块是空的不是缺字段；某一块读失败不拖累别的；不带章节目录 |
| `src/lib/sync/__tests__/upload.test.ts` | 按契约发（路径、口令头、请求体）；家里不通走隧道；探路结果复用；隧道地址换了重探；连不上不发 POST；POST 断了不重发；401 / 413 / 400 / 500 / 404 / 502 各说成什么话 |
| `src/lib/sync/__tests__/syncManager.test.ts` | 30 秒只推一次；一直读书时每 30 秒一次；同一时刻一个请求；后台不推、回前台补；2 分钟的线；失败后 1 / 2 / 5 / 15 分钟才再试（期间反复触发也不提前）；隧道 10 分钟；手动不受限 |
| `src/lib/sync/__tests__/dataChanged.test.ts` | 写了才喊、读不喊、写失败不喊；包了一层后数据照常读写 |
| `src/settings/__tests__/ReaderSync.test.tsx` | 切回前台才触发（切后台不触发）；数据变化转给同步；按钮和三种状态的文案；没接同步时 AI 设置面板照旧 |

- `npx tsc --noEmit`：干净。
- 全量 `npx jest --maxWorkers=3 --ci`：136 个文件里 134 过、1 跳过、1 失败（1758 条过、98 跳过、1 失败）。失败的是已知不稳的 `RoleplayLayers`「左边缘右滑：一层一层退」那一条（等「更多」浮层收起超时）。
- 这一条我多查了一下，因为它用的正是我包了一层通知的默认入戏存储：机器上同时有别的 jest 在跑时，它单跑也失败过（包着 4 次里 3 次失败）；等别的都停了再跑，**包着 4/4 过，把那一层临时去掉也是 4/4 过**。所以看不出和这次改动有关，是机器忙时等动画超时。样本只有这么多，不能说绝对无关。

## 真机要验什么

先等电脑那一半上线（`/api/reader-sync` 不再 404），再发 OTA。

1. **在家**：打开 App 等几秒，看电脑上 `data/reader-sync/iphone.json` 出没出来、`receivedAt` 是不是刚才。
2. **AI 设置滑到底**：有「数据同步」一节，显示「刚刚同步成功 · X MB · 走家里局域网」。点「同步到电脑」，按钮变「正在同步…」再变回来。记一下 X 是多少——我没有真数据，几 MB 是估的。
3. **读几页书**，一分钟后看电脑上那份文件里这本书的 `progress` 跟上没有。
4. **问一句书 / 入戏写一轮 / 让图鉴整理完**，一分钟内电脑上那份里有没有。
5. **读书时卡不卡**：每 30 秒要把全部数据读一遍、拼成一个大 JSON。书多、小结多的时候翻页会不会顿一下，我测不了。卡的话告诉我，可以改成只在停下来的时候推，或者拉长间隔。
6. **关掉电脑上的服务**再点「同步到电脑」：应该显示「没同步上：电脑没回应…」，不弹窗、不影响看书。
7. **在外面（隧道）**：能不能推上、显示「走隧道」；流量别太费（自动的 10 分钟一次）。
8. 打开电脑上的 `iphone.json` 搜一下自己的 API key 开头几位，应该搜不到。

## 结论范围

- **只有单测和网页预览截图，没有上过手机，也没有真的往电脑上推过一次**：电脑那边的接口现在是 404，端到端没跑通过。上传那部分是对着假的传输层测的，契约是照任务说明和 server 分支里 `route.ts` 的写法对的。
- 快照有多大、拼一次要多久，都没有实测数字（没有手机上的真数据）。电脑那边的上限是 25 MB，超了会显示「数据太大，电脑没收下」；小传带原文小段，入戏玩得多的书会比较大。
- 每次推的是整份，不是只推变了的部分。契约就是整份快照，简单、电脑上直接能读；代价是流量和每 30 秒一次的读盘，所以隧道下才拉到 10 分钟。
- 「实时」指的是 App 开着的时候 30 秒内。App 在后台或者被系统杀掉时不推（iOS 的后台任务要原生改动，没做），下次打开补上。
- 手动入口只在阅读页的 AI 设置里，书架页没有入口。
- 设备名写死 `iphone`：以后要是 iPad 也装，两台会互相覆盖电脑上那一份，到时候要改。
- 没做：电脑往手机回推、冲突合并、压缩、只推变化的部分。
