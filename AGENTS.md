# NovelReader — Agent Guide

个人 iOS 小说阅读器（自用）。完整 PRD/规范见 `docs/superpowers/specs/2026-07-05-ios-novel-reader-design.md`。

## 技术栈
- Expo SDK 57 + React Native 0.86 + React 19.2 + TypeScript（strict）
- 测试：Jest 29 + `jest-expo` preset（`npm test`）
- 装机（无 Mac，唯一准绳见 `docs/ios_sideload_route.md`）：GitHub Actions 出未签名 .ipa → Sideloadly 免费 Apple ID 签名 → SideStore 自动续签。**禁用** eas build 免费凭证管理 / AltServer / TrollStore
- 日常迭代走 **EAS Update（JS-only OTA）**：push→CI `eas update`→手机启动自动更新，免重建/重签（见 `docs/EAS_UPDATE_SETUP.md`）。原生改动才需重出 ipa。`build-unsigned-ipa.yml` 手动触发，`publish-ota-update.yml` push 触发
- 路径别名：`@/*` → `src/*`（tsconfig + jest moduleNameMapper 均已配）

> Expo 版本敏感：写原生/Expo 代码前查 https://docs.expo.dev/versions/v57.0.0/

## 开发工作流（必须遵守）
- 串行 task（T0–T8），**未通过 verify 不进入下一个**。
- 每个 task：worker(sonnet) 走 TDD（先写失败测试→实现→重构）→ reviewer(sonnet) 审阅 → verify 全绿。
- 逻辑模块（编码/解析/索引/store）用 Jest 严格断言，fixture 用 `reference/example_novels` 的 9 本真实样本。
- 装机/滚动/排版视觉等由用户真机手动 verify。
- 界面改动交付前先自己看一眼：`scripts/ui-preview/`（react-native-web + 无头 Chrome）能按 390×844 截阅读页、排版面板、进度面板、全书地图的图，用法见该目录 README。它看得出布局、截断、配色，看不出字体和手势，不能代替真机。

## 关键约束
- 大文件（15–20MB txt）**绝不整本进 React state**：导入时一次性建章节索引，阅读时按 offset 滑窗加载。
- 编码混杂（UTF-8 / UTF-8-BOM / GBK-GB18030），必须自动探测+转码。
- 竖屏、上下连续滑动阅读；UI 要求简洁现代高级。
- **单手（右手拇指）**：底部面板一律接 `src/components/useSheetDrag`（往下拖 / 列表到顶下拉就关），全屏页一律包 `EdgeBackSwipe`（左右边缘横划返回，多层的逐层退）；关闭、返回不能只有屏幕上半截的按钮。**每一屏都算**：底部面板、小弹窗的 Modal 里也包一层 `EdgeBackSwipe`（传 `shadow={false}`；里面有横向滚动的列表就接 `isBlocked`），创作区的页面走 `src/writer/Stack`（已经左右都认）、浮层用 `src/writer/ui` 的 `Sheet`（已包）。新加页面后对一遍 `docs/reports/2026-12-30-swipe-back-sweep.md` 的审计表。见 `docs/reports/2026-12-27-ux-thumb.md`。
- **段落序号（blockIndex）是基准，显示层不许增删段落**：阅读进度、书签、全文搜索落点、AI 伴读的防剧透边界都按它算。正文的显示加工（精排：`src/lib/typeset`）只能「一个块进、一个节点出」——可以换样式、换标点、不画某一行，不能合并或拆分段落。
