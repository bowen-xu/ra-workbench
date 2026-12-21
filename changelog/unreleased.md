# 待发布

### 改进

- 工作台视图切换改为作用域化、有界预算的非破坏性离开协调（`leaveView`）：切页仅触发当前离开视图的本地恢复检查点并后台继续正式保存，不再因其他隐藏视图或非模态悬浮窗的挂起请求阻塞全工作台导航；连续点击导航时自动取消上一次未决切页。
- 破坏性关闭操作（关标签、停用单个插件、关窗口与退出应用）统一改为作用域化校验（`prepareScope`），停用插件只校验归属该插件的边界；文本标签保存中、本地恢复落盘失败或关闭受阻时统一给出带诊断标识的明确错误提示，不再静默无响应；`Cmd+W` 改为按悬浮窗 > 标签 > 视图 > 兜底的确定优先级关闭。
- 懒加载插件激活队列按依赖关系隔离，单个插件激活超时不再阻塞其他无关插件打开；懒加载插件加载/激活失败或工作区会话所有者初始化渲染失败时，保留侧栏入口与当前路由，在主工作区展示统一错误诊断与重试/重新打开按钮。
- 统一 Core 插件后台与存储的锁获取顺序（内容存储锁 > 无 SQL 环境与元数据叶锁 > 全局数据库连接 > 插件后台槽），将后台槽收口至单一调度器 `PluginBackendScheduler`，并为无取消信号的插件操作统一施加有界锁等待超时，从结构上杜绝跨层死锁与永久挂起。

### 修复

- 修复切页等待期间同一视图内的子标签同步误取消跨视图切换的问题。
- 修复工作区文本标签处于保存中状态时点击其他侧栏视图静默失效的问题。
- 修复 `sessionOwner` 隐藏挂载点渲染抛错时主工作区永久停留在骨架屏的问题。
- 修复插件大结果文件查询（`fileResults`）与普通数据查询并发时逆序拿锁导致的 AB-BA 永久死锁（打开文献后 PDF 卡死且全局切页假死）。
- 修复内容回收（Content GC）与事务内内容读写（工作区修订发布、带图片提交准备、内容对象导入与二进制直传读取）交叉并发时的跨层死锁及读取竞态，并统一新写入内容对象为双层目录布局同时兼容历史单层路径。
- 修复跨插件嵌套只读调用首次冷启动目标插件后台时漏注插件数据目录与 MCP 凭据环境变量的问题，并加固 Release 打包中 `@research-assistant/tiny-skia` 的外部依赖隔离。
- 修复单个无关插件的 `data` 声明校验失败时把全局插件包身份确认降级为未完成、连带导致文献词义解释等健康插件的 `fileResults` 精确读取被误拒（`plugin_file_operation_unavailable`）的问题。
- 修复 `plugin-backend.worker` 在插件后台入口未使用顶层 `await` 调用 `serveBackend` 时误判 `process.stdin` 未监听而立即退出的问题。
- 修复工作区变更发布（`publishWorkspaceChanges` / `publishExternalChanges`）在已持有内容写锁（L1 `contentWrite`）期间于 `publishStagedChanges` 内重复调用 `confirmBoundWorkspace` 触发插件作用域只读校验（L1 `contentRead`）导致的自死锁，消除 Agent 文件交付 `research_deliver_files` 30 秒超时与 `TOOL_RECOVERY_REQUIRED`；同步将 `publishStagedChanges` 收紧为必传已确认作用域与 `ContentAccessToken`，并在 `AsyncRwLock` / `AppStore.withContentWrite` 中加入基于 `AsyncLocalStorage` 的 L1 重入快速失败防线与静态架构门禁。
- 修复笔记编辑器顶部输入文本并框选正文时，下方未重新挂载的页面链接等 React 节点视图因 `@tiptap/react@3.29.2` `ReactNodeView.handleSelectionUpdate()` 读取过期缓存位置而被误加 `.ProseMirror-selectednode` 高亮底色的问题，并同步加固非连续多块选区下按独立选区范围判定的边界。
