# 待发布

## 改进

- 全面优化 Agent 对话列表切换性能与稳定性：前端将切换前置元数据/目录查询改为并发并消除双重 `select()` 重入、跨会话常驻复用 Markdown Web Worker 与 LRU AST 缓存、接入挂载期单锁聚合命令 `agent_read_conversation_bootstrap` 收敛 7 路初始化查询，并配合 SDK 静态投影缓存零白屏切回与 500 条分页上限；Core 侧新增 `openWatermark` 零投影克隆、原始 JSON 直通单遍快照与有界滑动窗口（支持 70,000+ 事件超长对话顺畅打开不报 `HistorySnapshotTooLarge`），并缩小快照互斥锁粒度支持过期抓取中止。
- 根除 Agent 对话切换时的渲染与跨插件 IPC 风暴：拆分 `AgentCanvasShell` 的 `HostVisibleContext` 并用 `useMemo` 稳定上下文引用，彻底消除切换会话波及后台文献库等插件整树重渲染；将 `BoundConversationList` 行组件 `memo` 化并优化 `useVisibleLayoutMeasurement` 避免可见态下的无意义同步回流；为 `SourceHintContent` 增加按能力版本隔离的 Single-Flight 与短期缓存，合并写作项目清单与归属查询，彻底消除含大量 `source://` 链接会话切入时的数十秒跨插件 IPC 队列阻塞；缓存默认网关的 LLM 配置与各 Provider 模型目录，并将静止历史会话的审批轮询从 750ms 放宽至 5s（保持事件推送实时响应）。
- 推进 Agent 对话切换与长对话性能的架构级优化（Phase 5）：系统文档与插件工具审批全面改为事件驱动并彻底移除 `setInterval` 轮询；LLM 模型目录改为前后端统一的持久化新鲜度 TTL（6 小时）+ 凭据/端点指纹失效机制，冷重启不重复发外网请求；落地全局懒加载基础设施（`useLazyVisibleActivation`），`source://` 链接/资源路径/折叠工具行默认零 IPC 渲染并在进入视口或悬停聚焦时平滑更新，`AgentResourcePath` 收敛为单次树下钻，`ControlHint` 改为按需惰性挂载 Tooltip Store；独立 Agent 面板外壳跨会话常驻复用不再整棵卸载重建，同时 Core 新增 O(1) 冷开水位快速路径与零迁移 `agent_read_history_window` 末尾窗口分页接口，支持长对话默认先加载最新尾窗、向上滚动按需增量加载更早轮次并与虚拟窗口渲染解耦。

## 修复

- 修复通用文本与代码编辑器共享查找栏（`editorSearchPanel`）每输入一个字符就会自动全选输入框导致下次击键覆盖前文的问题：改为引擎层增量匹配定位与步进，移除输入期对 `@codemirror/search` 内置 `findNext`/`findPrevious`（其会调用 `selectSearchInput` 全选 `[main-field]`）的调用，并补齐 IME `compositionEnd` 联动。
- 修复 BlockNote 笔记编辑器中超宽表格横向滚动时，右上角表格悬浮工具栏随内容横向漂移以及行列手柄、底部 `+` 加行条与表格说明溢出可视区域的问题：将悬浮工具栏移至外层不滚动容器，并接入按 `.tableWrapper` 水平视口裁剪的 `NoteTableHandlesController` 与 `CaptionBlockLayout`。
- 修复 Core 内存中 `MAX_OPEN_SESSIONS = 128` 从未淘汰空闲会话导致连续浏览超过 128 个会话后报 `Capacity` 打不开的问题，新增空闲会话 LRU 自动淘汰（运行中/持有锁会话不受影响）。
- 修复 `AgentCanvasShell` 3 处 `useEffect` 漏写依赖数组导致重渲染反复解绑重绑事件监听，以及 `BoundConversationList` 后台同步冗余触发 `onRefreshSelected` 查询的问题。
