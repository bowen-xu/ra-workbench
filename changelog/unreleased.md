# 待发布

### 新增
- 设置 → 常规新增浅色、深色与跟随系统三种外观模式切换，实时应用并持久化主题偏好。
- `/?preview=ui-kit` 预览页接入 10 个官方 shadcn AI 原语（`Trace`、`Bubble`、`Message`、`Attachment`、`CodeBlock`、`Marker`、`Item`、`InputGroup`、`Progress`、`Empty`）与 21 个官方 AI Elements 模式，并提供与完整生产 Agent 聊天窗的双栏对照。

### 改进
- 主工作台外框、设置页、插件市场与共享工具栏统一接入 `Rhea + Olive` 主题变量。
- Agent 聊天窗全面对齐 `Rhea + Olive` 语义色板与圆角阶梯（适配浅/深色模式，保留原有布局与交互）；报错卡片改为柔和红底细边与右上角复制诊断图标，队列与会话菜单迁移至 `UiDropdownMenu`，统一 Lucide `Trash` 图标与工具摘要行扩底高亮。
- 插件中心次级按钮（「禁用」等）提升边框与底色对比度；浮层组件统一对齐 `radix-rhea` 胶囊形触发器与大圆角表面。
- 核心笔记与阅读笔记页头（`NotePageToolbar`、`NotePageHeader`、`ReadingNoteDocumentHeader`）统一迁至 `@research-assistant/common-components/header` 共享 `WorkspaceHeader`，保持正文标题、面包屑、HBS 保存/冲突状态、文内查找、收藏与更多操作语义不变。

### 修复
- 修复插件预览宿主样式同步问题，拆出纯 CSS `theme-vars.css` 并预编译 `tailwind.compiled.css`，使各插件预览准确继承最新主题样式。
