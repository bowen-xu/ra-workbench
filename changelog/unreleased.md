# 待发布

## 修复

- 修复生产包 Core 运行时（`services/core/lib/bundle/`）因 `context-session/index.mts`、`linked-note-submission.mts` 与 `note-submission.mts` 在模块顶层直接求值 `ModelSelectionSerde.shape` 引发初始化顺序循环依赖（`ReferenceError: Cannot access 'ModelSelectionSerde' before initialization`），导致 `0.8.11` 启动即闪退的问题；现统一改为 `{ kind: 'ref', resolve: () => ModelSelectionSerde.shape }` 延迟解析。
- 修复 macOS 应用内更新重启衔接的两处缺陷：`prepareUpdateRelaunch()` 在停掉 Core 前先隐藏主窗口，避免重启瞬间渲染进程因连接断开闪现 `agent_history_read_failed` 等瞬态报错弹窗；同时在原子替换 `.app` 束后，macOS 改用脱离父进程的后台子进程等待旧 PID 退出再通过 `/usr/bin/open` 拉起新版 `.app` 束，解决 `app.relaunch()` 沿用旧束缓存导致新版未能自动启动的问题。
