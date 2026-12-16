# 待发布

### 新增
- 设置 → 常规新增浅色、深色与跟随系统三种外观模式切换，实时应用并持久化主题偏好。
- `/?preview=ui-kit` 预览页接入 10 个官方 shadcn AI 原语（`Trace`、`Bubble`、`Message`、`Attachment`、`CodeBlock`、`Marker`、`Item`、`InputGroup`、`Progress`、`Empty`）与 21 个官方 AI Elements 模式，并提供与完整生产 Agent 聊天窗的双栏对照。

### 改进
- 主工作台外框、设置页、插件市场与共享工具栏统一接入 `Rhea + Olive` 主题变量。
- Agent 聊天窗全面对齐 `Rhea + Olive` 语义色板与圆角阶梯（适配浅/深色模式，保留原有布局与交互）；报错卡片改为柔和红底细边与右上角复制诊断图标，队列与会话菜单迁移至 `UiDropdownMenu`，统一 Lucide `Trash` 图标与工具摘要行扩底高亮。
- 插件中心次级按钮（「禁用」等）提升边框与底色对比度；浮层组件统一对齐 `radix-rhea` 胶囊形触发器与大圆角表面。
- 核心笔记与阅读笔记页头（`NotePageToolbar`、`NotePageHeader`、`ReadingNoteDocumentHeader`）统一迁至 `@research-assistant/common-components/header` 共享 `WorkspaceHeader`，保持正文标题、面包屑、HBS 保存/冲突状态、文内查找、收藏与更多操作语义不变。
- 全局通知（`AppToaster` / Sonner）重构为标准 shadcn/ui 风格：移除粗左边框并改用语义图标配色，将关闭按钮收入通知卡片右上角内侧且支持浅/深色 `Rhea + Olive` 主题变量与长 `source://` 路径自动换行。
- Agent 聊天窗选区批注浮条（`AgentMessageSelectionAction`）与文本编辑器选区问 AI 浮条（`TextSelectionAskAi`）统一迁移至 `@research-assistant/common-components/selection-toolbar` 共享 `SelectionFloatingToolbar`，移除局部硬编码配色并保持原有选区批注与问 AI 交互不变。
- 笔记工作区与侧栏导航条目样式（`CoreNoteWorkspace.css`、`PageLinkBlock.css`）对齐 `Rhea + Olive` OKLCH 语义变量与胶囊圆角几何，移除硬编码亮色并恢复收藏与近期笔记行的悬停与当前页选中反馈。

### 修复
- 修复工作区标签页未保存圆点（`WorkspaceTabs`）出现/消失时撑宽或抖动标签宽度的问题，将其收纳到右侧关闭按钮固定占位槽位（悬停/聚焦时平滑切换为关闭图标）。
- 修复插件预览宿主样式同步问题，拆出纯 CSS `theme-vars.css` 并预编译 `tailwind.compiled.css`，使各插件预览准确继承最新主题样式。
- 修复插件预览宿主 `createPluginPreviewConfig` 依赖 Node.js 进程内 `require.resolve` 缓存导致 `preview-host:link` 重链后配置热重载仍命中旧宿主产物的问题，改为直接按实时软链解析宿主目录。
- 修复 `ensureFileOwnerForCall` 在处理命中插件 `agent.textResources` 的 `source://writings/` 路径时仍误触发文稿文件工作区准备的问题，使托管文本资源补丁在任意会话下稳定直达 `PluginTextBackend`。
