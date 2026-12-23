# 待发布

## 改进

- 全面优化 Agent 对话列表切换性能与稳定性：前端将切换前置元数据/目录查询改为并发并消除双重 `select()` 重入、跨会话常驻复用 Markdown Web Worker 与 LRU AST 缓存、接入挂载期单锁聚合命令 `agent_read_conversation_bootstrap` 收敛 7 路初始化查询，并配合 SDK 静态投影缓存零白屏切回与 500 条分页上限；Core 侧新增 `openWatermark` 零投影克隆、原始 JSON 直通单遍快照与有界滑动窗口（支持 70,000+ 事件超长对话顺畅打开不报 `HistorySnapshotTooLarge`），并缩小快照互斥锁粒度支持过期抓取中止。

## 修复

- 修复 Core 内存中 `MAX_OPEN_SESSIONS = 128` 从未淘汰空闲会话导致连续浏览超过 128 个会话后报 `Capacity` 打不开的问题，新增空闲会话 LRU 自动淘汰（运行中/持有锁会话不受影响）。
- 修复 `AgentCanvasShell` 3 处 `useEffect` 漏写依赖数组导致重渲染反复解绑重绑事件监听，以及 `BoundConversationList` 后台同步冗余触发 `onRefreshSelected` 查询的问题。
