# 待发布

## 新增

- 宿主布局层新增并经 `/sdk/v1/layout` 导出通用保活舞台与表面原语（`RetainedSurfaceStage`、`RetainedSurface`，统一 `hidden` + `inert` + `visibility: hidden` + `content-visibility: hidden`）、零回流可见性守卫（`isElementEffectivelyVisible`）、通用变高虚拟列表引擎（`useVirtualListWindow`）以及通用激活态脏标记延迟刷新 Hook（`useDeferredActiveSync`）。

## 改进

- 全面隔离工作台宿主跨插件切换渲染：`WorkbenchApp` 将所有主区工作区（动态插件、`CoreNoteWorkspace`、`SettingsWorkspace`、`PluginHubWorkspace`、`TextDocumentsHost`）统一纳入 `RetainedSurfaceStage` / `RetainedSurface` 与 `memo` 边界，稳定化 `CoreNoteWorkspaceHost` Context、`TextEditor` 与顶部壳层回调，并将 `useConversationListWindow` 瘦身为 `useVirtualListWindow` 薄封装。
- 加固共享布局测量与页签条切换性能：`visibleLayoutRect` 与 `useVisibleLayoutMeasurement` 先由 `isElementEffectivelyVisible` 零回流短路（杜绝 `content-visibility: hidden` 子树被 `getBoundingClientRect()` 解锁）并复用 `ResizeObserver` 跳过无变化重测；`WorkspaceTabsRegistry` 仅在页签顺序真实变化时写持久化存储，`WorkspaceTabs` 将激活页签滚动对齐移入 `requestAnimationFrame` 并使用 `focus({ preventScroll: true })`。
- 完善 PDF 阅读器失活内存回收与状态同步：`PdfViewAdapter` 新增跨标签热缓存 LRU 上限（`PDF_MAX_WARM_INACTIVE_TABS = 3`）与可取消的 12 秒延迟回收（`PDF_INACTIVE_TRIM_DELAY_MS`），在 `PdfResourceSnapshot` 中准确回传 `trimmed` 状态并消除 `PdfViewController` 重复派发，同时由 `ResizeObserver` 异步感知容器尺寸变化避免切回同步回流。
- 离线英文词库升级为紧凑混合存储格式 `ecdict-v3`（纯内存 `RASPLV03` Front-Coding 拼写索引 `spell-lexicon.bin.gz` + 物理隔离的只读块压缩 `definitions.sqlite3`），本机解压磁盘占用从 ~460 MiB 降至 ≤ 200 MiB、Core 拼写常驻内存降至 ≤ 15 MiB；桌面端文献离线查词改为经 `lookup_dictionary_word` 主键直查（消除单次 1.8 MB 分片 IPC 传输并平滑兼容旧版 `ecdict-v2`），`dictionary:publish` 与 `core:serve` 并行托管 `/dictionary/ecdict-v3/` 与 `/dictionary/ecdict-v2/`，「设置 → 存储」展示真实磁盘占用并在检测到旧版 `ecdict-v2` 时提供「升级为紧凑词库」入口以自动清理旧目录释放约 290 MB 空间。

## 修复

- 修复桌面开发模式（`pnpm core:dev desktop` / `preview`）在 `pnpm sdk:sync` 同步本地 SDK 后因版本号与 `pnpm-lock.yaml` 哈希未变导致 Vite 预构建依赖缓存（`.cache/vite-desktop-development/deps/`）未失效且 `?v=` 浏览器不可变缓存（`immutable`）撞车、进而引发插件导入报错（如 `does not provide an export named 'isBaseDictionaryWord'`）的问题：将 `.dependencies/sdk` 清单与 `apps/web/node_modules/@research-assistant/*` 实际安装字节指纹纳入 Vite 配置哈希并在 `electron-development.mts` 监听本地 SDK 变动自动重启 Vite 与重建 Core/主进程，实现服务端缓存失活与 `?v=` 强缓存自动轮换。
- 修复 `ecdict-v2` 离线基础词库（`spelling-*.json`）在 `spellingRank()` 中遗漏无词频但带有考试大纲标签（`zk`/`gk`/`cet4`/`cet6`/`ky`/`ielts`/`toefl`/`gre`）的 753 个常用词（含 `are`、`agglomerate`、`aesthetical`、`bedclothes`）导致被误判为橙色「拼写警告」的问题，同步新增 `manifest.suggestions.rankingPolicy` 驱动旧缓存自动失效并重新发布 `dist/dictionary/ecdict-v2/`。
- 修复按需离线词库提示通知同时出现「暂不」按钮与 `AppToaster` 自带关闭按钮两个 `×` 图标的问题，改由原生 `onDismiss` 回调记录本会话去重。
- 修复独立研究助手（`IndependentAgentWorkspace`）在输入框通过 `@` 插入引用（切换为 CodeMirror 富输入）后再输入任意字符时触发 `Maximum update depth exceeded` 导致整页白屏的严重缺陷：消除 `AgentComposerTextInput` 程序化 props 同步向 `onDraftChange` 的回声反馈，并将 `IndependentAgentSession` 的草稿通道改为 `draftResources.subscribe` 同步订阅，彻底消除同级组件 1 帧草稿错位与乒乓死循环。
- 移除 Agent `userInput`、消息正文、排队/Steering 输入、草稿持久化与剪贴板载体中的人为长度、条数与字节上限，避免 `@` 引用包含多附件的文献组（`paperGroup`）或输入大段内容时被拒绝。
- 修复 Agent 在读取未解析 PDF 时吞掉真实 Docling 错误的问题：将 `DoclingError` 的稳定错误码（如 `manual_start_required`、`disabled`、`models_unavailable`、`response_timeout`、`attachment_error`）、任务/解析记录 ID、脱敏原因及分场景操作引导原样透传到工具输出，同时保持既有 `sourceParseFailed` 线协议兼容。
- 修复独立研究助手新建对话后立即在上下文管理器中勾选文献导致 `nativeContext.ready` 永久停留在未就绪状态、点发送无反应的竞态缺陷：本地新建对话由 `pending` 转为活跃时跳过无意义的继承上下文探测（不再重建 `useManagedConversationContext` 会话），并在共享配置所有者空闲时自动补跑延迟刷新（`deferredRefresh`），彻底消除卡死。
