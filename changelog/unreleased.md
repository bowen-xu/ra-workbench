# 待发布

## 优化

- 聊天窗模型选择器（`AgentModelPicker`）迁移至宿主 `shadcn/ui`（`radix-rhea` + Olive）成熟组件（`InputGroup`、`Separator`、`ScrollArea`、`Empty`、`Button`），彻底移除原生 `<input type="search">` 浏览器蓝色清除按钮，改为独立不透明搜索头部 + 细分割线 + 独立滚动列表布局，消除列表滚动穿过搜索框裁切露字问题，并统一 Rhea 圆角、32px 紧凑条目高度、Provider 分组与居中空态排版，支持按 Provider 名称检索、一键清除、`Esc` 清空与回车直选首项匹配。

## 修复

- 修复在 AI API 设置中保存 API key 并刷新 Gemini 模型列表后聊天窗仍搜不到、重启应用后依旧不可见的同步与持久化问题：首次保存 API key 或刷新获取非空模型目录时自动启用对应 Provider（保留用户对已配置 Provider 的主动停用状态），在模型目录缓存更新后统一广播目录变更事件，并通过独立 `useLlmProviderModels` Hook 隔离多 Provider 并发请求与错误状态（切换已就绪 Provider 不再误取消其他 Provider 拉取，后台空响应不覆盖已有有效缓存），同步修复功能模型选择器（`LlmRoutePicker`）在同 Provider 目录刷新后未即时更新下拉选项的问题。
