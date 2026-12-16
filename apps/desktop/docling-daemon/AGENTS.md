# Docling 后端约束（`apps/desktop/docling-daemon`）

本目录维护独立交付的原生 Rust Docling 守护进程（`research-docling-daemon`）。修改本目录或相关构建脚本时，必须遵守以下规则：

1. **所有模式统一默认 `release` 构建**
   - 无论是开发模式（`pnpm core:dev desktop` → `scripts/desktop-development-generation.mts`）、`scripts/prepare-docling-runtime.mts` 还是正式打包，**一律默认使用 `release` profile**，不得改回默认 `debug`（仅允许通过显式 `--debug` 参数按需调试）。
   - 原因：未优化的 `debug` 二进制会让模型 SHA-256 校验、PDF 渲染、图像重采样与页面解析慢十倍以上；日常改动 TypeScript / 前端代码时由 `prepare-docling-runtime.mts` 的源码指纹缓存直接跳过 `cargo build`，使用 `release` 不会拖慢日常开发启动。
2. **模型异步加载，不阻塞服务连接与单页超时**
   - 正常守护进程模式下，校验 `manifest` 格式后应立即绑定 `127.0.0.1` 端口并上线接受 WebSocket 租约连接，再在后台异步执行 FP32 模型哈希校验、ONNX session 预检与 `warm_up()`。
   - 模型加载完成前收到的解析请求必须进入 `loading_models` 阶段异步等待（不计入单页解析超时，支持随时取消），待模型就绪后自动续接解析。
   - `--validate-models` 命令行模式必须保持同步强校验，确保模型安装流程仍完整验证全部 ONNX 文件。
3. **仅限单页超时与按页原子缓存**
   - 不设整篇文档总超时，仅按单页活跃耗时施加超时限制（`options.page_timeout_ms`），并按 `PDF SHA-256 + execution_identity` 逐页原子缓存，中断或超时重试时跳过已缓存页断点续传。
4. **单托盘所有权**
   - macOS 菜单栏“研”字托盘图标仅由本守护进程持有，租约变更与任务状态变化应及时同步到托盘菜单。
