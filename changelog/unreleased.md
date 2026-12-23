# 待发布

## 改进

- 隔离工作台宿主跨插件切换渲染：`WorkbenchApp` 稳定化下发给各插件的 `libraryHost` / `editorHost` / `viewProps`，`RuntimePluginViewBoundary` 对非活跃插件视图做字段级浅对比并隔离隐藏态 `PluginHubWorkspace`，彻底消除切换其他插件时波及后台重型插件（如文献库）全树重渲染的问题。
- 优化共享布局测量与页签条切换性能：`useVisibleLayoutMeasurement` 支持可选 `enabled` 门控与隐藏态零 `getBoundingClientRect()` 测绘，`WorkspaceTabsRegistry` 仅在页签顺序真实变化时写持久化存储，`WorkspaceTabs` 将激活页签滚动对齐移入 `requestAnimationFrame`，避免切页瞬间冲刷主工作区布局。
- 优化 PDF 阅读器失活内存回收策略：`PdfViewAdapter` 在切离标签页时改为可取消的 12 秒延迟回收（`PDF_INACTIVE_TRIM_DELAY_MS`），并改由 `ResizeObserver` 异步感知容器尺寸变化，消除快速切回 PDF 时的同步回流、字体缓存销毁与白屏重绘。
