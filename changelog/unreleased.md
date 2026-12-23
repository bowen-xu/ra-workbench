# 待发布

## 新增

- Core 新增基于既有 `ecdict-v2` 离线词典分片的领域中立两级批量拼写核对命令 `check_dictionary_words`（区分基础常用词库 `spelling-03..32.json` 含屈折词形与 340 万扩展词库，分别返回 `unknown` 与 `extended`，按分片去重缓存、单次上限 4096 词、缺失资产时静默返回 `available: false`）与按需候选建议命令 `suggest_dictionary_word`（复用词形还原与 Damerau-Levenshtein 拼写索引），同时新增 SQLite 迁移 `10_user_dictionary.sql`（`user_dictionary_words` 表）及 `list_user_dictionary_words` / `add_user_dictionary_word` / `remove_user_dictionary_word` 个人词典命令，并在 Web 端 `dictionaryGateway` 提供桌面端 Core 直连与浏览器预览降级实现。

## 改进

- 全面优化 Agent 对话列表切换性能与稳定性：前端将切换前置元数据/目录查询改为并发并消除双重 `select()` 重入、跨会话常驻复用 Markdown Web Worker 与 LRU AST 缓存、接入挂载期单锁聚合命令 `agent_read_conversation_bootstrap` 收敛 7 路初始化查询，并配合 SDK 静态投影缓存零白屏切回与 500 条分页上限；Core 侧新增 `openWatermark` 零投影克隆、原始 JSON 直通单遍快照与有界滑动窗口（支持 70,000+ 事件超长对话顺畅打开不报 `HistorySnapshotTooLarge`），并缩小快照互斥锁粒度支持过期抓取中止。
- 根除 Agent 对话切换时的渲染与跨插件 IPC 风暴：拆分 `AgentCanvasShell` 的 `HostVisibleContext` 并用 `useMemo` 稳定上下文引用，彻底消除切换会话波及后台文献库等插件整树重渲染；将 `BoundConversationList` 行组件 `memo` 化并优化 `useVisibleLayoutMeasurement` 避免可见态下的无意义同步回流；为 `SourceHintContent` 增加按能力版本隔离的 Single-Flight 与短期缓存，合并写作项目清单与归属查询，彻底消除含大量 `source://` 链接会话切入时的数十秒跨插件 IPC 队列阻塞；缓存默认网关的 LLM 配置与各 Provider 模型目录，并将静止历史会话的审批轮询从 750ms 放宽至 5s（保持事件推送实时响应）。
- 宿主公共浮层原语 `ActionMenu` 在非嵌套、非 `keepMounted` 场景下改为打开时惰性挂载 Ariakit `MenuStore` 与菜单子树，关闭态零 Store、零菜单节点且保持触发按钮 DOM 身份不变，同时补齐卸载同步焦点还原、键盘导航、WebKit `focusout` 与 `ControlHint` 联动防回归测试。
- 推进 Agent 对话切换与长对话性能的架构级优化（Phase 5）：系统文档与插件工具审批全面改为事件驱动并彻底移除 `setInterval` 轮询；LLM 模型目录改为前后端统一的持久化新鲜度 TTL（6 小时）+ 凭据/端点指纹失效机制，冷重启不重复发外网请求；落地全局懒加载基础设施（`useLazyVisibleActivation`），`source://` 链接/资源路径/折叠工具行默认零 IPC 渲染并在进入视口或悬停聚焦时平滑更新，`AgentResourcePath` 收敛为单次树下钻，`ControlHint` 改为按需惰性挂载 Tooltip Store；独立 Agent 面板外壳跨会话常驻复用不再整棵卸载重建，同时 Core 新增 O(1) 冷开水位快速路径与零迁移 `agent_read_history_window` 末尾窗口分页接口，支持长对话默认先加载最新尾窗、向上滚动按需增量加载更早轮次并与虚拟窗口渲染解耦。
- 优化 Core 插件字节缓存（`core.cache`）与宿主缓存客户端性能：Core 新增纯内存索引批量探测 `hasMany`、单锁受限批量读取 `getMany`（单批上限 64 键 / 16 MiB 并支持截断续读）以及紧凑 Base64 编码写入 `put`（保持旧 `bytes` 数组完全兼容）；在 Core 资源协议与桌面端 `ra-workbench://app/` 转发通道上挂载只读零拷贝原生流式端点 `/plugin-cache/<packageKey>/<hash>`（严格校验已安装插件包身份、拒绝已卸载插件并返回 `Cache-Control: public, max-age=31536000, immutable`）；宿主 `pluginCache` 在桌面端提供单次轻 IPC `resolveUrls`、自动续批 `getMany` 与分块 Base64 `put`，浏览器/预览端 `browserPluginCache` 实现单次 IndexedDB 事务批量读取与访问时间更新。

## 修复

- 修复通用文本与代码编辑器共享查找栏（`editorSearchPanel`）每输入一个字符就会自动全选输入框导致下次击键覆盖前文的问题：改为引擎层增量匹配定位与步进，移除输入期对 `@codemirror/search` 内置 `findNext`/`findPrevious`（其会调用 `selectSearchInput` 全选 `[main-field]`）的调用，并补齐 IME `compositionEnd` 联动。
- 修复 BlockNote 笔记编辑器中超宽表格横向滚动时，右上角表格悬浮工具栏随内容横向漂移以及行列手柄、底部 `+` 加行条与表格说明溢出可视区域的问题：将悬浮工具栏移至外层不滚动容器，并接入按 `.tableWrapper` 水平视口裁剪的 `NoteTableHandlesController` 与 `CaptionBlockLayout`。
- 修复 Core 内存中 `MAX_OPEN_SESSIONS = 128` 从未淘汰空闲会话导致连续浏览超过 128 个会话后报 `Capacity` 打不开的问题，新增空闲会话 LRU 自动淘汰（运行中/持有锁会话不受影响）。
- 修复 `AgentCanvasShell` 3 处 `useEffect` 漏写依赖数组导致重渲染反复解绑重绑事件监听，以及 `BoundConversationList` 后台同步冗余触发 `onRefreshSelected` 查询的问题。
- 修复在 Agent 聊天输入框中粘贴超长标题的引用标签时，因 `.inline-reference` 使用含百分比的 `max-width: min(128px, 100%)` 导致 CodeMirror `.cm-content` 按未截断文本宽度撑开并出现横向滚动条的问题：改为确定值 `max-width: 128px`，并为 `.cm-content` 补齐 `min-width: 0; max-width: 100%`、将 `.cm-scroller` 收敛为 `overflow-x: hidden; overflow-y: auto`。
- 修复宿主懒加载插件在全量复扫（`load-runtime-plugins`）时误清理已激活延迟插件 `<link>` 样式表并丢失 owner 记录的问题，同时确保停用、卸载或换包升级后旧样式表仍被正确释放。
- 修复桌面端退出（Cmd+Q）在多个插件后台活跃时总是触发 `pluginData.shutdown` 8 秒超时强制退出的问题：补齐 `plugin-backend.worker` 中 `ReadableWorkerStdio` 暂停态 EOF 推进与提前销毁清理，使插件后台收到 `shutdown` 后毫秒级优雅退出，并将 `PluginBackendScheduler.shutdownAll()` 改为并发关闭各独立插件槽位；同时在 Core/主进程 IPC 传输总闸引入通用退出围栏（Quit Fence），退出确认期间统一暂挂非退出命令与服务端停机事件、正常退出时不回传关停期取消或断连错误，避免退出瞬间向界面闪现各类假性报错（如 `agent_history_read_failed`），退出失败时自动解除围栏恢复可用。
- 修复 Core `PluginCacheStore.get()` 在普通缓存未命中时未先查内存索引即直接 `open()` 触发 `ENOENT` 并清空整个插件目录索引，进而引发 $O(N^2)$ 全目录 `readdir`/`lstat` 重扫风暴的问题：改为先判断内存索引命中与否直接返回，仅当已索引条目在磁盘上被外部删除时才触发索引重建。
- 修复桌面端开发模式（`pnpm core:dev desktop`）下文献阅读离线查词报「无法读取本地词库」及写作拼写检查报词库不可用的问题：抽离 `resolveCoreHostAsset` 让 `ElectronCoreMainHost.asset` 在开发态通过 Vite `rendererServer` 安全代理只读静态资产（防 SPA HTML 回退与路径穿越），并在 `build-desktop-renderer.mts`、`electron-development.mts` 及 `apps/web/package.json` 恢复 `prepare-dictionary.mts` 自动准备链路（与 0.7.6 对齐），同时在 Core 词库读取异常时保留脱敏诊断信息。
