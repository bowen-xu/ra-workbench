# 待发布

## 修复

- 修复按需懒激活（`activationEvents`）完成插件加载后未派发 `research-assistant:runtime-plugins-loaded` 事件的问题，避免依赖跨插件可选能力（如笔记目录查询写作笔记）的消费者一直停留在“未装配”提示态。
