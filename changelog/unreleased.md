# 待发布

## 新增

- 宿主布局层新增并经 `/sdk/v1/layout` 导出通用保活舞台与表面原语（`RetainedSurfaceStage`、`RetainedSurface`，统一 `hidden` + `inert` + `visibility: hidden` + `content-visibility: hidden`）、零回流可见性守卫（`isElementEffectivelyVisible`）、通用变高虚拟列表引擎（`useVirtualListWindow`）以及通用激活态脏标记延迟刷新 Hook（`useDeferredActiveSync`）。

## 改进

- 全面隔离工作台宿主跨插件切换渲染：`WorkbenchApp` 将所有主区工作区（动态插件、`CoreNoteWorkspace`、`SettingsWorkspace`、`PluginHubWorkspace`、`TextDocumentsHost`）统一纳入 `RetainedSurfaceStage` / `RetainedSurface` 与 `memo` 边界，稳定化 `CoreNoteWorkspaceHost` Context、`TextEditor` 与顶部壳层回调，并将 `useConversationListWindow` 瘦身为 `useVirtualListWindow` 薄封装。
- 加固共享布局测量与页签条切换性能：`visibleLayoutRect` 与 `useVisibleLayoutMeasurement` 先由 `isElementEffectivelyVisible` 零回流短路（杜绝 `content-visibility: hidden` 子树被 `getBoundingClientRect()` 解锁）并复用 `ResizeObserver` 跳过无变化重测；`WorkspaceTabsRegistry` 仅在页签顺序真实变化时写持久化存储，`WorkspaceTabs` 将激活页签滚动对齐移入 `requestAnimationFrame` 并使用 `focus({ preventScroll: true })`。
- 完善 PDF 阅读器失活内存回收与状态同步：`PdfViewAdapter` 新增跨标签热缓存 LRU 上限（`PDF_MAX_WARM_INACTIVE_TABS = 3`）与可取消的 12 秒延迟回收（`PDF_INACTIVE_TRIM_DELAY_MS`），在 `PdfResourceSnapshot` 中准确回传 `trimmed` 状态并消除 `PdfViewController` 重复派发，同时由 `ResizeObserver` 异步感知容器尺寸变化避免切回同步回流。

## 修复

- 修复桌面开发模式（`pnpm core:dev desktop` / `preview`）在 `pnpm sdk:sync` 同步本地 SDK 后因版本号与 `pnpm-lock.yaml` 哈希未变导致 Vite 预构建依赖缓存（`.cache/vite-desktop-development/deps/`）未失效且 `?v=` 浏览器不可变缓存（`immutable`）撞车、进而引发插件导入报错（如 `does not provide an export named 'isBaseDictionaryWord'`）的问题：将 `.dependencies/sdk` 清单与 `apps/web/node_modules/@research-assistant/*` 实际安装字节指纹纳入 Vite 配置哈希并在 `electron-development.mts` 监听本地 SDK 变动自动重启 Vite 与重建 Core/主进程，实现服务端缓存失活与 `?v=` 强缓存自动轮换。
- 修复 `ecdict-v2` 离线基础词库（`spelling-*.json`）在 `spellingRank()` 中遗漏无词频但带有考试大纲标签（`zk`/`gk`/`cet4`/`cet6`/`ky`/`ielts`/`toefl`/`gre`）的 753 个常用词（含 `are`、`agglomerate`、`aesthetical`、`bedclothes`）导致被误判为橙色「拼写警告」的问题，同步新增 `manifest.suggestions.rankingPolicy` 驱动旧缓存自动失效并重新发布 `dist/dictionary/ecdict-v2/`。
