# 待发布

## 新增

- Core Docling 解析存储新增基于 SQLite `jsonb` 的按页范围投影、目录大纲投影、内联 base64 图片自动剥离与去坐标噪声的紧凑阅读文本投影，突破含大量内嵌 PNG 图的整本长教材 PDF（Docling JSON 超过 8 MiB）无法被 Agent 读取或检索的瓶颈。
- `research_read_source` 新增 `view: "outline"`（返回总页数与章节标题页码）、`view: "text"`（返回带页码与引用锚点的纯净正文与表格流，并在按页区间读取时显式标注实体书空白隔页/纯插图页）与可选 1-based 页码范围 `startPage` / `endPage`（同时支持 `text`、`raw` 与 `structured` 视图并严格遵守单页授权边界）；`research_search_sources` 针对 PDF 来源改为扫描去除了 base64 与 JSON 坐标噪声的紧凑阅读文本并支持 `startPage` / `endPage`。
- `core.docling.latestParse` 新增可选 `pageIndex` / `startPage` / `endPage` 分页投影参数，且整本读取会自动在 SQLite 内剥离内联 base64 图片以大幅压降体积，仍超 8 MiB 时返回总页数与明确分页指引。
- 对齐 Codex `collab` 四原语架构补齐共享 Agent 服务的多子智能体并发编排能力（迁移 `3_subagent_orchestration.sql`）：开放并行工具调度与 `research_spawn_agent`、`research_wait_agent`、`research_send_input`、`research_close_agent` 四项工具（单会话最多 6 个活跃槽位、深度上限 `1`、`explorer` 只读隔离、`worker` 结构化资源编辑授权、按页范围仅传递位置句柄并由子智能体自行并发调用 `research_read_source` 分页读取原文、父任务取消级联中止以及内部子对话与用户主会话列表自动隔离）。
- Agent 聊天面板与独立会话工作区新增可折叠「子智能体」状态栏、协作工具卡片及只读子智能体轨迹与主对话之间的双向一键切换。
- 落地对齐 OpenAI Codex 架构的共享 Agent 通用目标模式（迁移 `6_agent_conversation_goals.sql` 与 `7_agent_goal_budget_and_policy.sql`）：支持 6 态持久化状态机（`active` / `paused` / `blocked` / `budget_limited` / `usage_limited` / `complete`）、可选 Token 预算与真实输入/输出 Token 及耗时累计入账、按会话可配置的目标模式权限表（`agent_conversation_goal_policy`，独立会话默认开启，笔记与资源绑定嵌入会话默认关闭，子智能体强制禁用，在「上下文管理」中以标准 `Switch` 切换）、Codex 三工具契约（`research_create_goal` / `research_get_goal` / `research_update_goal`，`<untrusted_objective>` XML 提示词边界隔离）与跨轮空闲自动续跑协调器（`GoalContinuationCoordinator`，取代单轮内 `Stop` 钩子拦截，兼顾用户排队输入优先、连续无进展自动暂停与启动失败安全兜底）；前端打通 `/goal`、`/goal <目标>`、`/goal pause|resume|clear`、`+` 菜单开关、底部目标图标、`AgentTaskStack` 目标状态/用量/预算编辑条及插件 `AgentCanvasMessageOptions.goalMode: true` 入口。
- 解耦现有模型提供商（`deepseek`、`qwen`、`openai`）的认证模式与传输协议（迁移 `4_llm_transport_and_plugin_tool_grants.sql`）：`openai` 新增平台 API Key 模式下的 `Responses API`（`ResponsesTransport.platform`）与 `Chat Completions` 协议切换及自定义 Base URL 支持，与 ChatGPT 账号登录模式并存。
- 插件 Agent 工具（`PluginTools`）新增副作用与风险执行语义（`readonly` / `mutating`、`parallel` / `serial`、`safe` / `risky`、两阶段持久化回执）以及聊天窗内联交互式风险审批卡片（提供「拒绝」「本会话允许」「允许本次」，会话级授权持久化至 `agent_plugin_tool_grants`）。
- 解除 `Stop` / `SubagentStop`、上下文压缩钩子与宿主执行入口对 `darwin` 平台的硬编码门控，并抽离跨平台离线沙箱适配器（macOS `SeatbeltSandboxAdapter`、Linux `BubblewrapSandboxAdapter` 与缺少原生离线沙箱环境下的 `FailClosedSandboxAdapter` 显式拒绝保护）。
- 新增内置 `Gemini API` 模型提供商（迁移 `5_gemini_provider.sql`）：支持 API Key 凭据管理、模型目录自动剥离 `models/` 前缀与上下文窗口/输出上限富化、按模型族推导准确的推理强度档位（含 `minimal` / `low` / `medium` / `high` / `xhigh` 及默认档位），以及多轮工具调用中的 `extra_content.google.thought_signature` 签名持久化回传与流式分块兼容；同时升级聊天框模型选择器，在同时启用多个模型服务（如 ChatGPT 与 Gemini API）时按服务分组直接切换模型，并在已配置 API Key 的设置卡片切换「启用」开关时立即保存生效。

## 改进

- 系统宿主提示词补充简洁的多步任务阶段进度播报（`commentary`）引导，使长程工具执行期间在聊天面板自然呈现清晰的阶段说明。

## 修复

- 修复聊天面板（`AgentTranscript`）在未发生断线重连的常规轮次中将 `finalAnswer` 之后的后续工具调用强行重排合并到前序活动组的问题，现始终按真实时间顺序交替渲染工具组与正文段落。
- 修复工作区提交准备管线冻结应用技能与提示词快照时因元组解构不匹配而静默丢失冻结列表的缺陷。
- 修复工作区动作（非选区引用的外部消息草稿与提交）带入的绑定材料被当作单轮临时附件、在首轮发送后丢失持续上下文授权的问题；现在会自动匹配材料标题并写入会话持续上下文（`persistent`），确保多轮分批阅读与追问全程保持材料读取授权。
- 修复插件捆绑系统技能（`manifest.agent.systemDocuments`）在插件更新安装后因静态初始化回执而不自动刷新未手动修改技能文档的问题；现改为基于内容哈希自动升级，同时完整保留用户手动编辑过的版本。
- 修复 Docling 紧凑阅读文本与目录投影在处理独立公式节点（`label: "formula"`，`text` 为空串而公式内容存放在 `orig`）时因空串短路而遗漏独立公式的问题。
- 修复 `research_load_skill` 与 `research_read_skill_resource` 在模型传入的技能 `revision` 哈希出现字符偏差时直接抛出不可恢复的 `ToolRejected` 中断整轮对话的问题；现改为返回可恢复的参数错误并附带当前目录中的精确技能标识供当轮修正重试。
- 修复长程完结校验器（`GoalStopRuntime`）在持久化 `Stop` / `SubagentStop` 审计续跑记录时因内置 `handler_id` 非 36 位 UUID 触发 SQLite 长度检查约束失败的问题。
- 修复工作区、笔记与类型会话提交准备时将非 OpenAI 提供商的 `remoteCompactionV2: null` 误兜底为 `false`，导致非 OpenAI 模型在提交校验时被拒绝的问题。
- 修复聊天输入框在输入 `/` 触发斜杠命令选单后再继续键入字母时失焦无法继续输入的问题：将 `useAgentCommandPicker` 的选中态与菜单显隐逻辑对齐 `@` 引用选单，不再通过 Ariakit `store.setActiveId` / `store.move` 抢占编辑器焦点，也不再在逐字输入时反复卸载重挂选单。
- 修复 `Gemini API` 模型目录推理强度档位映射不准与前端旧缓存残留 `None` 的问题：基于模型族、主版本与输出上限自动推导各思考模型受支持档位与默认档位（如 Gemini 4 高输出模型为 `low` / `medium` / `high` / `xhigh` 默认 `medium`，Gemini 3.x Pro/Flash 与 32k 上限模型为 `low` / `medium` / `high` 默认 `medium`，Flash-Lite 支持 `minimal`，Gemma 4 为 `minimal` / `high`），升级模型目录缓存版本自动失效旧缓存，在聊天面板与模型设置中自动收敛不兼容的历史档位且不覆盖其他合法会话记忆，并在请求线协议层对遗留无效档位做安全兜底以避免触发 HTTP 400。
- 修复插件按钮以 `{ mode: "draft", goalMode: true }` 唤醒独立对话草稿时因并发读取旧目标状态（`null`）覆盖掉目标模式图标、工作区模式无宿主时消息未回落至独立对话，以及目标模式激活状态下发送普通追问误覆写已有目标与清零用量的问题；同时补齐空闲时点击「继续目标」或 `/goal resume` 立即触发续跑与预算耗尽前提示。
