# 待发布

## 修复

- 修复桌面开发模式（`pnpm core:dev desktop` / `preview`）在 `pnpm sdk:sync` 同步本地 SDK 后因版本号与 `pnpm-lock.yaml` 哈希未变导致 Vite 预构建依赖缓存（`.cache/vite-desktop-development/deps/`）未失效且 `?v=` 浏览器不可变缓存（`immutable`）撞车、进而引发插件导入报错（如 `does not provide an export named 'isBaseDictionaryWord'`）的问题：将 `.dependencies/sdk` 清单与 `apps/web/node_modules/@research-assistant/*` 实际安装字节指纹纳入 Vite 配置哈希并在 `electron-development.mts` 监听本地 SDK 变动自动重启 Vite 与重建 Core/主进程，实现服务端缓存失活与 `?v=` 强缓存自动轮换。
- 修复 `ecdict-v2` 离线基础词库（`spelling-*.json`）在 `spellingRank()` 中遗漏无词频但带有考试大纲标签（`zk`/`gk`/`cet4`/`cet6`/`ky`/`ielts`/`toefl`/`gre`）的 753 个常用词（含 `are`、`agglomerate`、`aesthetical`、`bedclothes`）导致被误判为橙色「拼写警告」的问题，同步新增 `manifest.suggestions.rankingPolicy` 驱动旧缓存自动失效并重新发布 `dist/dictionary/ecdict-v2/`。
