# 待发布

## 新增

- 宿主 Agent 聊天路由支持 `AgentCanvasMessageOptions.conversationId` 指定目标独立会话：当业务插件携带 `conversationId` 发起消息或草稿时，即使当前停留在嵌入式宿主视图也会自动切回独立会话并先完成目标会话的元数据与目录核对再投递，目标不存在时明确失败而不静默串用其他对话。
- 宿主非模态笔记浮窗（`ReadingNoteFloatingPanel`）新增插件中立接口 `openFloatingNote(pageId, options?)`（经 `/sdk/v1/note-documents` 公开导出），支持按场景自定义浮窗标题与紧凑头部并保持既有字符串事件与默认「文献笔记」标题 100% 向后兼容。
- 宿主来源导航调度器（`useSourceNavigationHost`）支持转发裸 PDF 来源链接上的 `SourceNavigationOptions.pdfPage`（校验须为 `>= 1` 正整数）与 `quote`；仅提供 `quote` 未指定 `pdfPage` 时自动向阅读器传递 `searchAcrossDocument: true` 以触发全文页码匹配回退。
- 目标模式（`/goal`）新增历史已完成目标持久化与查询（Core 版本 8 迁移 `agent_conversation_goal_history` 表、自动回填既有已完成目标、`agent_list_conversation_goal_history` 命令）：同一对话连续完成多个目标均可累积留存，不再被新目标覆盖。
- 子智能体上下文升级为引用式继承与单调收紧约束（Core 版本 9 迁移 `agent_subagent_bindings.context_restriction_json`）：子会话实时继承主对话上下文与插件工具会话授权，严格只收紧不放大（`explorer` 强制只读），后端禁止反向覆写子会话配置，前端「上下文管理」弹窗展示只读继承提示并锁定编辑。
- Core 插件数据参与者新增插件中立的远程二进制内容导入能力（`core.content-objects.importFromUrl`）：支持在安全 URL 与重定向校验、流式字节上限、响应类型与可选文件头前缀校验（`requirePrefixBase64`）及本地存储容量检查后，将远程文件写入内容寻址存储，并在网络、类型或体积不匹配时返回结构化结果以便调用方平滑回退。
- Core 插件数据声明新增插件中立的执行工作副本源装配能力（`agent.submissionKinds[].executionWorkspace`）：由声明的已校验读写 SQL 语句在同一核心数据库事务内接管工作区会话的可编辑文件副本准备、变更登记与文档检查点读取。

## 改进

- 将 BlockNote 块编辑器的文本格式与链接悬浮工具条统一接入共享 `SelectionFloatingToolbar` 容器与宿主 `shadcn/ui (radix-rhea + Olive)` 语义 Token（`--radius-2xl` 外框、`--radius-xl` 28px 按钮、15px 图标与透明禁用态），移除硬编码旧色值与圆角；同时经 `/sdk/v1/ui` 向宿主与所有插件提供 `SelectionFloatingToolbar` 与 `useTextSelectionAnchor` 单实例导出。
- 统一宿主笔记全链路（页面工具栏、页头面包屑与更多/导出/恢复菜单、收藏树拖拽落点线与拖入高亮、版本历史弹窗、出链与反链面板、页面链接选择器、加载与错误态、阅读笔记头部与来源折叠区、非模态笔记浮窗、右键证据菜单及笔记内嵌 Agent 面板）至 `shadcn/ui (radix-rhea + Olive OKLCH)` 标准组件（`Button`、`UiDropdownMenu`、`UiDialog`、`UiSelect`、`Input`、`Collapsible`）与语义色彩/圆角 Token，彻底清除遗留暖灰/森林绿硬编码色值、生硬拖入外框与原生表单控件。
- 聊天窗顶栏「概览面板」（`SquareMenu` 图标）分区展示子智能体与历史已完成目标（已完成目标改为紧凑单行显示状态图标与标题，耗时、Token、续跑次数与完成时间收进悬停提示），统一接入宿主 `ScrollArea` 浮动滚动条并将最大高度限制为聊天面板高度的 80%；目标达成（`complete`）后自动隐藏输入框上方的目标状态条。
- 重构主对话子智能体与 Goal 模式栏交互：移除主对话顶部子智能体汇总卡片、运行细节与冗余「等待子智能体」行，派发/追问记录改为直接跳转的工具行，并在消息流底部新增「N 个子智能体运行中」浮层与顶栏「对话列表」右侧的返回主对话图标按钮；Goal 模式栏去掉文字悬停提示，文案全宽省略、悬停时三个带提示的操作按钮以渐变遮罩覆盖右侧，点击「编辑目标」改为打开通用文本编辑器标签页（仅手动保存、不自动保存），并移除 Goal 模式强制 Token 预算限制与设置。
- 将聊天对话列表面板（含「新对话」按钮、检索栏、虚拟列表与行内操作）、聊天代码块与工具/补丁卡片统一对齐 `shadcn/ui (radix-rhea + Olive)` 原语（复用官方 `CodeBlock` 开启自动换行与 `ScrollArea` 半透明浮动滚动条，消除横向滚动条），并优化流式出字动效与渲染队列调度（缩短揭示时长、保持推进速度、跳过已显现字符重复扫描与重挂快照缓存）。
- 聊天窗新增统一单卡审批队列（`AgentApprovalQueue`）并支持多子智能体审批冒泡到主窗口：插件风险工具与内置系统文档审批合并按到达序稳定排队、同一时刻仅展示 1 张卡片并锁定查看焦点（支持 `待处理 X / N` 切换与子智能体来源徽章）；子智能体插件工具审批提供默认勾选的「同时对主对话和其他子智能体生效」复选框，支持一键批量放行同类并发子智能体或仅放行当前子智能体。
- 增强 Core 插件中立 HTTP 传输（`MetadataHttp` 与 `core.http.getMetadata`）：对初始地址与每一跳重定向统一执行安全 URL 校验（仅允许 HTTPS 或无凭据回环 HTTP）、支持最多 8 跳重定向与单次请求内存 Cookie 保持、对临时 `429` / `502` / `503` / `504` 响应执行有界重试（遵循 `Retry-After` 并响应取消信号）、采用流式字节上限即时中断防过度缓冲，并支持可选宽松文本解码（`lenientEncoding`）与 `userAgentSuffix`。
- 增强 Core 外部文件导入参与者（`core.content-objects.importExternalFile`）：通过 `realpath()` 解析符号链接并校验常规文件（拒绝断链、循环链接及非普通文件，同时保留原符号链接文件名），并在持久化前统一执行内容导入容量检查。
- 为应用启动页、工作区切换与延迟加载视图、设置与插件中心各面板、系统文档弹窗、笔记浮窗/版本历史/嵌入块/媒体预览以及 Agent 对话记录、会话列表、模型/上下文/技能/MCP 面板与来源检索等主要加载场景统一换用贴合真实页面布局的 `shadcn/ui` 骨架屏，同时保留小型按钮忙碌态与 AI 流式思考指示。
- 统一编辑器 Diff 审阅控件与工作区待审标签页至 `shadcn/ui (radix-rhea + Olive)` 风格：顶栏 `EditorDiffControls` 接入宿主 `Button` 与 `ButtonGroup` / `ButtonGroupSeparator` 原语（`Undo all | Keep all` 采用拼接按钮组且移除多余悬停提示），顶栏 `✓` / `×`、`Undo all` / `Keep all` 与行内 `Undo` 改为常态透明背景、仅悬停时呈现适配 Olive 的柔和红/绿底色（行内 `Keep` 保持柔和绿底常显）；工作区标签页将待审变更绿点并入与未保存圆点共用的关闭按钮槽位（未保存优先级高于待审变更，悬停切换为关闭图标），非激活待审标签页底色改为适配 Olive 主题的 OKLCH 柔和绿底。

## 修复

- 修复打开非模态悬浮窗口（如「文献笔记」浮窗 `NoteFloatingWindow`）时背后 PDF 页面选区悬浮工具条穿透盖在浮窗上方的问题：通过统一浮层层级的 `OverlayPanelPortal` 将非模态面板置于 `--overlay-panel-base`（`panel` 层），确保始终压在页面级选区浮层（`page` 层）之上且低于模态弹窗与全局通知。
- 修复独立 Agent 会话（`IndependentAgentSession`）通过外部 `messageRequest`（含 `mode: "draft"` 与直发分支）切入新建或已有持久化会话时，未等待 `nativeContext.ready` 且未将传入的 `resources` 调 `nativeContext.save(...)` 落盘，导致异步回传的 Core 空上下文覆盖清空参考材料（进而丢失 `research_list_sources` / `research_read_source` 工具与子代理上下文授权）的问题；同时将手动新建空白会话自动带入工作区候选材料的逻辑由仅取第 1 项扩展为带入全部活跃候选（上限 32 项，单条签名保持完全向后兼容）。
- 修复独立 Agent 会话派发外部草稿/直发请求时的三处竞态：当复用已有会话的 `taskObservation` 刚挂载仍处于 `checking` 检查态、或 `nativeContext` 正在 `saving` 保存态时，改为等待状态落地后再处理而不是立即拒收；同时修复 `IndependentAgentWorkspace` 上一次无关恢复失败遗留的 `error` 在新请求刚发起切换时误杀新请求的问题，并为未挂载宿主 `AgentCanvasShell` 的兜底错误补充稳定错误码 `agent_canvas_unavailable`。
- 修复 Agent 执行配置中 `max_output_tokens` 硬编码过低（Gemini 仅 `16384`、其余接口仅 `4096`）导致长输出或大型工具调用在思考模型下提前触发 `model_output_was_truncated` 的问题：改为优先读取模型目录（`models-opencode-ai.json` 的 `limit.output` 与 Gemini 原生 `/v1beta/models` 缓存的 `outputTokenLimit`），并将 Gemini 默认上限提升至 `65536`，同时按上下文窗口（不超过窗口一半）安全钳位并同步放宽响应字节上限。
- 修复应用意外中断退出重启后目标模式出现“假运行”状态的问题：Core 启动恢复阶段自动将数据库中残留的 `active` 目标置为 `paused` 并注明中断原因；前端同步结合会话真实运行态兜底，空闲态下不再误显运行绿点与「暂停目标」，改为展示待继续态并支持一键点击「继续目标」直接续跑下一轮。
- 修复聊天流式输出与工具展示的多处视觉与交互缺陷：修复开始出字瞬间「思考中」下沉一行、流式结束瞬间正文重挂闪白、并行运行中的多工具分组展开后为空、工具行悬停左右圆角被遮罩裁切、顶栏返回按钮与竖线贴边、设置页提示图标按钮样式冲突，以及仅工具轮次修改卡片与下一条用户消息间距不协调的问题。
- 修复聊天窗顶栏上下文推荐算法的 3 处竞态与状态遗漏：引入稳定激活序号 `activatedSeq` 防止异步解析慢返回打乱候选顺序；在高优先级活跃主标签页异步解析期间阻止低优先级候选提前抢占首位（解析失败时正常回退）；将已点击 `+` 勾选但尚未发送的草稿推荐项保留在推荐列表中（不抢占当前活跃页主位），切换页面后仍可见并可在发送前取消勾选。
- 修复聊天消息代码块（`CodeBlockContent`）默认启用 `grid` 布局导致流式出字逐字符 `span` 被竖排成一字一行的问题：默认改为 `block` 横向内联排布，仅在开启行号或显式分行时启用网格行布局。
- 修复会话上下文管理全链路的四处缺陷：修复 `agent_read_context_configuration_environment` 序列化冗余 `inherited` 字段触发前端解码失败、新建未落盘（`pending`）会话在自动挂载工作区候选上下文时过早写入后端引发「无法恢复对话上下文」、生产环境插件子资源通过 `memberOwner` 归属问题回退推荐父级容器，以及工作区绑定会话上下文对插件工具的 `readWrite` 归属聚合校验。
- 修复工作区文件交付事件在页面瞬时重载或监听重建窗口下丢失导致 `research_deliver_files` 30 秒超时（`TOOL_RECOVERY_REQUIRED`）的问题：Core `DeliveryTools.deliver` 在等待期内对同一幂等 `requestId` 执行有界退避重发并在收到回执或取消时立即停止；桌面开发态 `vite.config.ts` 预打包聊天 Markdown/公式/代码高亮依赖，避免首次渲染 Agent 回复时触发 Vite 动态优化整页重载；桌面 Preload 层将 `desktop:event` 订阅收敛为单一共享分发器，消除多插件并发监听时的 `MaxListenersExceededWarning`。
- 修复桌面端启动或并发插件操作期间界面持续 1～2.5 分钟点不动（无法切换标签页、设置页、插件中心或其它工作区）的 AB-BA 死锁问题：统一 `PluginDataService`（`runOperation` 与 `withReadScope`）的锁获取顺序为「先解析环境变量 → 再获取 `store.connection()`（支持取消信号）→ 最后进入插件 `BackendSlot`」，彻底消除跨插件嵌套读（如写作插件读取文献库）与目标插件并发请求之间互相等待引发的连续 30 秒超时阻塞。
