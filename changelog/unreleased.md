# 待发布

## 新增

- 离线英文词库（`ecdict-v2`）改为从本地资源服务（`core:serve`）按需下载至本地数据目录并支持全生命周期管理：Core 新增 `get_dictionary_status` / `download_dictionary` / `cancel_dictionary_download` / `delete_dictionary_assets` 命令与 `dictionary-status-changed` 实时事件，支持流式下载、SHA-256 完整性校验、纯 Node 安全解包、即时中止与缓存失效；宿主通过 `/sdk/v1/dictionary` 统一提供 `getDictionaryDownloadGateway()` 与 `AppToaster` 会话去重提示、实时进度及中止按钮。
- 文献阅读器离线查词与「设置 → 存储」接入按需词库管理：词库未下载时自动提示下载并展示行内下载/进度/中止控件，就绪后自动重试查词；「设置 → 存储」展示本地离线词库磁盘占用并支持下载、中止与二次确认删除释放空间。

## 改进

- 桌面端 `.app` 与 DMG 安装包不再内嵌约 461 MB 的 `ecdict-v2` 离线词库，改为通过 `dictionary:publish` 打包发布至本地资源服务（`dist/dictionary/ecdict-v2/`），大幅减小桌面安装包体积。
