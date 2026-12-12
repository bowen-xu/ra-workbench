# 待发布

## 修复

- 修复桌面安装包中 ChatGPT / Codex 设置页提示“内置 Codex 运行时不可用”导致无法登录的问题。

## 改进

- 将 ChatGPT / Codex 账号登录与令牌刷新改由内置纯 TypeScript OAuth 2.0 PKCE 客户端完成，不再依赖外部 259 MB `codex` 二进制运行时；沿用原有应用数据目录下的 `codex/auth.json` 凭据格式，已登录账号无需重新登录，同时避免增大安装包体积。
