# 待发布

## 改进

- 隔离工作台宿主跨插件切换渲染：`WorkbenchApp` 稳定化下发给各插件的 `libraryHost` / `editorHost` / `viewProps`，`RuntimePluginViewBoundary` 对非活跃插件视图做字段级浅对比并隔离隐藏态 `PluginHubWorkspace`，彻底消除切换其他插件时波及后台重型插件（如文献库）全树重渲染的问题。
- 优化共享布局测量与页签条切换性能：`useVisibleLayoutMeasurement` 支持可选 `enabled` 门控与隐藏态零 `getBoundingClientRect()` 测绘，`WorkspaceTabsRegistry` 仅在页签顺序真实变化时写持久化存储，`WorkspaceTabs` 将激活页签滚动对齐移入 `requestAnimationFrame`，避免切页瞬间冲刷主工作区布局。
- 优化 PDF 阅读器失活内存回收策略：`PdfViewAdapter` 在切离标签页时改为可取消的 12 秒延迟回收（`PDF_INACTIVE_TRIM_DELAY_MS`），并改由 `ResizeObserver` 异步感知容器尺寸变化，消除快速切回 PDF 时的同步回流、字体缓存销毁与白屏重绘。

## 修复

- 修复桌面开发模式（`pnpm core:dev desktop` / `preview`）在 `pnpm sdk:sync` 同步本地 SDK 后因版本号与 `pnpm-lock.yaml` 哈希未变导致 Vite 预构建依赖缓存（`.cache/vite-desktop-development/deps/`）未失效且 `?v=` 浏览器不可变缓存（`immutable`）撞车、进而引发插件导入报错（如 `does not provide an export named 'isBaseDictionaryWord'`）的问题：将 `.dependencies/sdk` 清单与 `apps/web/node_modules/@research-assistant/*` 实际安装字节指纹纳入 Vite 配置哈希并在 `electron-development.mts` 监听本地 SDK 变动自动重启 Vite 与重建 Core/主进程，实现服务端缓存失活与 `?v=` 强缓存自动轮换。
- 修复 `ecdict-v2` 离线基础词库（`spelling-*.json`）在 `spellingRank()` 中遗漏无词频但带有考试大纲标签（`zk`/`gk`/`cet4`/`cet6`/`ky`/`ielts`/`toefl`/`gre`）的 753 个常用词（含 `are`、`agglomerate`、`aesthetical`、`bedclothes`）导致被误判为橙色「拼写警告」的问题，同步新增 `manifest.suggestions.rankingPolicy` 驱动旧缓存自动失效并重新发布 `dist/dictionary/ecdict-v2/`。
