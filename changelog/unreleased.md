# 待发布

### 修复

- 修复浏览器开发与插件预览环境（`plugins:dev`）下编辑触发拼写检查时主线程长时假死的问题：前端离线词库网关在非桌面预览环境优先加载紧凑二进制 `ecdict-v3`（`spell-lexicon.bin.gz` 前缀压缩拼写索引）完成毫秒级批量判词与候选词推荐，不再回退拉取并在主线程 `JSON.parse` 数百兆的 `ecdict-v2` JSON 分片。
- 修复跨插件只读操作（如写作引用检索与书目绑定）每次调用均全盘重算已安装插件文件 SHA-256 的性能瓶颈：`findReadProvider` 改为复用已验证的 `RuntimePluginCatalog.startupListing()` 快照列表，在无未打包开发插件目录覆盖时避免重复全盘哈希扫描。
