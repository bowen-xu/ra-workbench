# Research Assistant Workbench

TypeScript 与 Electron 迁移的工作台工程。默认桌面入口已接回原 Web 生产组件树与
Node Core，完整迁移及功能一致性仍在验收。

运行时插件的正式交付格式是 `.rax` 单文件包。它使用确定性 ZIP，根目录包含
`manifest.json` 和全部插件资源。展开目录只用于开发、预览和测试，安装入口优先选择 `.rax`。

插件市场按以下顺序选择来源：

| 环境变量 | 来源 |
|---|---|
| `RESEARCH_ASSISTANT_PLUGIN_MARKET_DIRECTORY` | 本地目录，布局为 `<plugin-id>/<version>.rax` |
| `RESEARCH_ASSISTANT_PLUGIN_MARKET_URL` | 市场服务，须为 HTTPS 或本机 HTTP |
| `RESEARCH_ASSISTANT_UPDATE_MANIFEST_URL` | 更新清单旁的 `plugins/` |
| 均未设置 | `http://127.0.0.1:4174/plugins/` |

`pnpm dev desktop` 默认使用本项目的 `dist/plugins`，父仓 `pnpm core:dev desktop` 传入父仓
`dist/plugins`。只设置市场地址时，开发应用改用该服务。

| 目录 | 职责 |
|---|---|
| `apps/desktop/src/main` | Electron 主进程、窗口和系统集成 |
| `apps/desktop/src/preload` | 类型化受控桥接 |
| `apps/web/src/app` | React 工作台装配与导航 |
| `apps/web/src/core` | 共享生产界面与前端运行资源 |
| `../plugins/ra-literature-library/connector` | Chrome 采集插件 |
| `services/core/src` | Node 后台应用服务与物理执行 |
| `apps/desktop/docling-daemon` | Rust 独立 Docling 服务、HTTP/WS 协议和 macOS 菜单栏图标 |
| `packages/agent-core/src` | 平台无关 Agent 生命周期与调度 |
| `packages/data-runtime/src` | 数据接纳、物化和恢复协调 |
| `packages/ui/src` | 可复用 UI |
| `tests/contracts` | Workbench 契约验收 |
| `tests/integration` | Workbench 组合与真实适配器验收 |

本工程是独立 Git submodule，拥有自己的 pnpm 工作区、包清单、锁文件及配置。
`tsconfig.node.json` 用于 Node／Electron 代码，`tsconfig.browser.json` 用于浏览器代码。
依赖与可执行入口随各能力迁移落地。跨工程消费采用版本化公开产物，领域插件由公开加载接口接入。

## Electron 打包与本地发布

发布命令属于本项目，父仓只负责 submodule 组织，不提供根目录应用脚本。当前 macOS
Apple Silicon 可用的命令是：

```bash
cd ra-workbench
pnpm bundle:dev                         # .tmp/Research Assistant Dev.app
pnpm bundle:release                     # 正式 identifier 的 .app + DMG
pnpm release:local -- install           # 将 DMG 放入父仓 dist/install
pnpm release:local -- update            # 将 DMG 放入父仓 dist/update
pnpm release:local -- update --profile standard
pnpm serve                               # 提供更新文件和插件市场，默认本项目 dist
pnpm release:serve                       # 兼容别名
```

`pnpm serve` 只监听本机，只读。`release:local` 的归档位于父仓 `dist`，要提供这些文件时在父仓运行
`pnpm core:serve`，或用 `RESEARCH_ASSISTANT_RELEASE_DIRECTORY` 指定目录。

`bundle:release` 会重新构建当前 Workbench、Core 和 Rust Docling daemon，去掉开发查询夹具、
其他平台二进制、Koffi 的源代码与非当前平台预构建，并使用正式 Electron bundle
identifier `com.bowenxu.research-assistant` 进行 ad-hoc 签名和 DMG 校验。Docling daemon
的可执行文件、菜单栏资源和许可证会随应用打包；ONNX 模型目录仍由独立的模型资源流程管理。

开发生成和 bundle 会执行 `cargo build --locked --manifest-path apps/desktop/docling-daemon/Cargo.toml`，
并验证 `research-docling-daemon --version`。Docling daemon 由 Core 直接作为独立子进程启动，
不通过 Electron 的 Node 模式；macOS 菜单栏图标由 daemon 自己拥有。

目前 `release:local` 已补齐项目内的类型检查、生产 DMG 构建、尺寸／SHA-256 回执和
`dist/install`／`dist/update` 归档，但 Electron 的可信更新适配器尚未接通。因此它
不会生成伪造的 `latest.json` 或无签名更新包，`dist/release-report.json` 会明确记录
`updater.status = not-connected`。完成更新适配器后，再把归档签名、清单和 HTTP 字节
校验接入同一条命令；在此之前，DMG 产物是可复核的本地安装包，不宣称应用内升级已通过。

## 当前 Core 检查

- `pnpm check:note-editor`：每次重建并校验项目 `.tmp` 开发应用，以零插件、隔离合成资料
  打开原生产单篇笔记编辑器，通过 Electron 输入正文并等待原自动保存；有待保存输入时
  使用原关闭快捷键和应用退出门控，分别以新 Core 进程冷重开核对正文。保存过程不注入
  编辑器端口或替代写入网关。当前限 macOS arm64，须在沙箱外运行；禁用 Docling，
  不调用模型／供应商。结果及生产截图在 `.tmp/stages-3/note-editor/`。此项覆盖普通正文
  的正常流程，富文本、失败恢复和其他平台继续单独验收。

- `pnpm check:agent`：严格编译共享 `packages/agent-core` 的全部原测试，在独立 `.tmp`
  目录以关闭 TypeScript 加载的 Node 执行实际 JavaScript。公开子路径和原内部引用指向
  同一成品拥有者，SDK／第三方依赖来自当前安装的公开包。覆盖 92 个原测试文件；
  模型、工具和存储由原合成端口提供，不调用供应商，不表示 Core Agent 全部业务已验收。

- `pnpm check:core-agent-model`：严格构建原 Core 和模型／Responses、上下文预算的六组原测试，
  然后关闭 TypeScript 加载，串行执行 38 个文件中的 178 项合同。包含 Chat 与 Responses
  编码、原生事实、流式解码、续接、预算、冻结策略、指令目录边界和旧库升级校验；
  SQL 使用真实 worker，传输错误使用实际 loopback，须在沙箱外运行。不调用模型／
  供应商，不替代完整 Core Agent 的聊天、队列、存储和恢复验收。独立构建范围使用
  `--with-agent-model-tests`，不能与其他测试构建范围混用。

- `pnpm check:core-agent-transport`：严格构建原 Core 和完整传输原测试，关闭 TypeScript
  加载后串行执行 32 个文件。覆盖实际 Chat／Responses HTTP、账户与取消、重试、
  压缩窗口、图片、分支、回滚、冷重开及崩溃恢复；使用隔离合成资料和真实 SQL worker，
  须在沙箱外运行。独立子进程直接执行成品 JavaScript，保留真实退出码。主运行器中的
  4 个环境门控子入口只在相应独立进程内执行；不调用模型／供应商，不表示完整 Core
  Agent 或阶段三验收完成。独立构建范围为 `--with-agent-transport-tests`。

- `pnpm check:core-agent-mcp`：严格构建完整原 MCP 组，关闭 TypeScript 加载后执行
  7 个文件。38 项本地用例通过，覆盖真实 stdio、loopback HTTP、敏感头、发送前帧拒绝、
  发现／授权、共享生命周期和实际 SQL worker；1 项原本忽略的外部 RMCP 案例仍须单独
  验收。须在沙箱外运行，不连接用户服务器、模型或供应商。构建范围为
  `--with-agent-mcp-tests`。

- `pnpm check:core-agent-catalog-child`：严格构建完整原目录／子对话组，关闭 TypeScript
  加载后执行 8 个文件、31 个原案例。生产配置执行 30 项；原开发预览条件分支在隔离的
  同一成品副本中选择实际开发配置后单独执行。使用真实 SQL worker，覆盖创建重放、
  变更诊断、提交／归档、延迟外键提交失败及冷重开。须在沙箱外运行，仅用合成资料，
  不调用模型／供应商。当前证据限 macOS arm64，完整 Agent 仍待验收。构建范围为
  `--with-agent-catalog-child-tests`。

- `pnpm check:core-agent-workspace`：严格构建完整原工作副本组和完整原进程组，关闭
  TypeScript 加载后串行执行 24 个文件、119 项检查。包含真实目录／文件身份、字节快照、
  读写锁、执行意图、PTY、描述符隔离、macOS 僵尸／进程组恢复、取消观察、原压缩／停止
  Hook 进程消费方、控制压力下
  的截止与排空、丢弃回执及 SQL 故障恢复。使用隔离合成资料和实际 SQL worker，须在
  沙箱外运行；不调用模型／供应商。当前完整运行证据限 macOS arm64，其他平台和
  阶段三整体一致性继续验收。独立构建范围为 `--with-agent-workspace-tests`。

- `pnpm check:core-agent-commands`：严格构建完整原有限命令合同组，关闭 TypeScript 加载
  后执行 7 文件、37 项检查，零跳过。覆盖工具组合、fork／来源／搜索 wire、队列请求
  限制、排队压缩及工作副本原生来源诊断；使用原合成端口和固定 JSON 夹具，不启动
  模型、SQL 或插件。完整命令业务链另行验收。构建范围为 `--with-agent-command-tests`。

- `pnpm check:core-agent-tasks`：严格构建完整原任务／资源合同组及原取消提交门检查，
  关闭 TypeScript 加载后执行 7 个原文件的 32 项检查和 3 项 Node 回归，全部通过、
  零跳过。覆盖确切回执、取消联动、完成观察、等待与退出收尾；使用真实 Node 任务
  拥有者和提交门，模型／工具由原合成端口提供，不调用供应商、SQL 或插件。
  完整执行业务链仍须单独验收。构建范围为 `--with-agent-task-tests`。

- `pnpm check:core-agent-catalog`：严格构建原 SQL 会话目录测试，关闭 TypeScript 加载后，
  在真实 SQLite 工作线程执行 14 个原文件、51 项案例，零跳过。覆盖创建、归档、
  分叉及上下文窗口继承、删除、导出、来源和搜索；只用隔离合成数据。原阻塞
  WorkerRetention 两项和原忽略的 10,000 消息性能门仍单独验收，本命令不表示整个
  Agent 通过。构建范围为 `--with-agent-catalog-tests`。

- `pnpm check:core-agent-values`：严格构建并执行完整原工作副本仓库组与 4 个原协议
  文件，关闭 TypeScript 加载，使用实际 SQLite worker 与隔离合成数据。本机 13 文件、
  31 项原案例通过、零跳过；Shell 案例保留原 macOS 门控。覆盖持久授权、丢弃恢复、
  冻结历史／提案和状态／诊断 JSON；完整命令业务链仍须验收。构建范围为
  `--with-agent-values-tests`。

- `node scripts/build-core-runtime.mts --with-agent-resources-tests`：严格构建完整原资源工具测试，
  成品位于 `services/core/lib/tests/original/agent/context-session-resource-tools-original/`。
  以 `RA_CORE_TEST_SQL_ADAPTER=worker node --no-experimental-strip-types --test --test-concurrency=1 --test-timeout=180000 services/core/lib/tests/original/agent/context-session-resource-tools-original/*.test.mjs`
  执行完整范围。本机 35 项中 31 项通过、4 项失败、零跳过：当前空目录／元数据来源及
  未绑定的文献 Native 阅读来源仍影响原目录与结构化证据案例，不视为全组通过。
  外层时限覆盖原 3,000 条笔记／1,200 条路径建库，原取消两秒时限不变。

- `pnpm check:core-agent-checkpoints`：严格构建完整原 Responses 状态组、两个受影响的
  托管窗口文件及 SQL 连接回归，关闭 TypeScript 加载，以真实 SQL worker 运行。
  本机 14 文件、52 项通过、零跳过，包含旧检查点升级／重开、冻结请求、opaque 续接、
  跨模型拒绝、提交／回滚故障与原表重命名传播；不调用供应商或模型。
  构建范围为 `--with-agent-checkpoint-tests`，完整 Agent 与旧库矩阵另行验收。

- `pnpm check:core-agent-service`：严格构建完整原会话生命周期、准入与恢复三组，关闭
  TypeScript 加载，以真实 SQL worker 和 `/bin/cat` 执行。本机 19 文件、66 项父案例通过、
  零跳过；父案例另执行四个门控进程退出切点。覆盖导入锁、通知／历史、输入去重、
  删除／丢弃／回滚、Steer 冷恢复、结算及可重试退出。构建范围为
  `--with-agent-service-tests`；不调用供应商或模型，完整 Agent 验收仍开放。

- `pnpm check:core-agent-queues`：严格构建完整原上下文队列与持久化 Steering 两组，
  关闭 TypeScript 加载，实际 SQL worker 执行 5 文件、26/26，零跳过。
  保留冻结输入、重复准入、停止封锁、提交／回滚故障及原 SQL／日志对重开；
  构建范围 `--with-agent-queue-tests`，完整 Agent 与其他平台验收仍开放。

- `pnpm check:core-agent-profiles`：严格构建原模型切换、提交快照和规范历史三组，
  成品 JavaScript 使用真实 SQL worker／合成 HTTP。20 文件、75 个原身份全部执行通过：
  74 项生产配置，1 项原开发门控在同一产物的隔离开发配置中执行。
  覆盖预算／角色冻结、跨模型编解码、认证拒绝、远程取消／回退、历史升级和配对重开；
  构建范围 `--with-agent-profile-tests`，不调用供应商，完整 Agent 验收仍开放。

- `node scripts/build-core-runtime.mts --with-agent-context-tests`：严格构建完整原上下文服务组。
  从本工程根目录运行 `RA_CORE_TEST_SQL_ADAPTER=worker node --no-experimental-strip-types --test --test-concurrency=1 --test-timeout=180000 services/core/lib/tests/original/agent/context-session-original/*.test.mjs`。
  本机 16 文件、52 项：37 通过、5 失败、10 项保留原独立写作包门控。目录／画像默认来源
  尚未绑定，相关目录与推荐断言保留；不视为全组验收通过。Native 目录安全诊断、
  Core-only 资源准备／队列／冷重开已运行；不调用模型或供应商。

- `pnpm dev desktop`：启动 Electron 桌面开发环境。`pnpm dev preview`：启动 Workbench
  的浏览器开发预览。`pnpm build`：构建 Core。`pnpm bundle dev|release`：构建对应桌面包。
  旧的 `dev:desktop`、`dev:web`、`bundle:dev` 和 `bundle:release` 入口继续保留兼容。
- `pnpm bundle:dev`：构建并签名 `.tmp/Research Assistant Dev.app` 临时桌面应用，供
  Computer 原生 UI 验收、原生依赖和打包资源检查使用；不会由普通桌面开发循环隐式调用。
- `pnpm dev:desktop`：直接启动本地 Electron 可执行文件、Vite 热更新及 Electron/Node Core，
  不自动重建临时 App。默认开发资料位于 `.tmp/desktop-development/profile`，当前启动器
  限 macOS arm64。前端更新交给 Vite；Core／main／preload 修改先严格增量构建并冻结本次
  自有产物，成功后经过原界面保存／退出门控，等待实际退出才替换整套应用。编译失败保留
  原窗口；保存未放行时继续等待，终端中断也请求同一退出流程。渲染开发服务默认使用 5173
  端口；该端口被占用时自动改用下一个可用端口，并在终端提示实际地址。
- `pnpm dev:web`：只启动 `apps/web` 的 Vite renderer 开发服务，不启动 Electron、preload
  或 Node Core。
- `pnpm check:desktop-development-contracts`：严格检查桌面／开发脚本，执行调度、代理
  与桥接合同。`pnpm check:desktop-development` 每次先重建临时应用，以隔离合成笔记
  验证真实 CSS HMR、失败保留、保存门控、重启冷重开及最终正常退出；显式禁用 Docling，
  不调用模型／供应商。服务与客户端须在同一沙箱外网络环境运行。React 组件状态热保留
  及其他平台另行验收。

- `pnpm build:core`：使用固定 TypeScript 7 严格构建原 Core 和既有公开运行时生产者。
- `pnpm build:core:incremental`：复用同一编译器的增量状态；先核对每个生产者的完整
  输出、源码清单和构建范围，常规产物缺失／损坏时重新生成。无变化的代码和资源保留
  文件时间戳，移除源码或切换测试范围不会遗留旧成品。缓存只在 `.cache/core-build/`。
- `pnpm check:core-build`：严格检查构建脚本并使用真实 TypeScript 编译器验证缓存、
  叶子修改、资源、失败恢复、范围切换及中断清理。干净构建和增量构建共用输出锁；
  强制终止后若留下 `build.lock`，先核对其中 PID 已退出，再只移除此锁重试。
- `pnpm check:core-runtime`：严格构建后执行成品 JavaScript，覆盖默认资源、原启动、旧
  笔记标题、原身份／租约、原 turn-state HTTP 流转、敏感头和真实 Agent 夹具的 SQL 收尾。
  授权／账户／路由头保留实际发送值，普通 Headers／Request 调试输出隐藏标记值。
  此项只用合成数据，不调用供应商；loopback 服务与客户端须在同一沙箱外网络环境运行。
- `pnpm check:content`：严格构建原内容存储、HBS 与旧 schema 测试，然后关闭 Node
  TypeScript 加载，以 App 选择的实际 SQL worker 串行执行 42 项原检查；
  `pnpm check:content --compatibility` 使用原兼容连接核对同一组案例。包含对象回收／隔离区恢复、PDF 发布、会话
  保留、HBS 结算和升级重开；显式执行原 10,000 对象标记的 500ms 预算，不包含夹具初始化
  与对象插入时间。数据均为隔离合成数据，不启动模型或供应商。

这些检查不代表浏览器排序、真实界面交互、全部旧数据或完整阶段三已经验收。
原测试共享夹具默认保留兼容连接；仅显式设置 `RA_CORE_TEST_SQL_ADAPTER=worker` 时选择
同一 App factory，非法选择立即报错。原生库仍由 App 选择，不回退到兼容驱动。

`pnpm check:sqlite-connection` 严格检查原 Core，并验证实际 native／worker 连接与错误传递。
固定触发器原因来自已校验的应用迁移源码；只在引擎返回值与声明完全一致时保留，未知文案、
动态行值、SQL 与绑定内容不进入公开错误。该检查不替代完整业务和跨平台验收。

## 阶段一与阶段二验证

固定版本验证工具由本工程的开发依赖维护，安装时使用
`pnpm install --frozen-lockfile --ignore-scripts`。Electron 官方运行时通过其固定版本安装器
按需准备，缓存放在本工程 `.cache/electron`。

```sh
pnpm typecheck:validation
pnpm check:sqlite-driver
```

原迁移 SQL 与来源哈希位于 `tests/fixtures/migration-baseline/`。
驱动探针只使用 `.tmp/stages-1-2/` 中的合成数据，结果记录驱动实际能力及待验证边界。

### 公开 SDK 验证输入

本工程接收 SDK 产物。先在独立 SDK 工程运行
`node tests/compatibility/query-package.mts`，再将生成的 tarball 交给以下安装入口。
安装回执记录包名、候选版本与 SHA-256。随后执行固定锁文件安装。

```sh
node scripts/install-validation-sdk.mts /absolute/path/to/research-assistant-note-query-0.0.0-migration.2.tgz
pnpm install --frozen-lockfile --ignore-scripts
```

### Electron 技术验证

`scripts/prepare-legacy-renderer.mts` 消费已隔离恢复并安装原公开 SDK 的基线 Workbench，
验证原提交与源码，构建相同的 ProductionWorkbenchRoot 和 WorkbenchApp。
它保留原浏览器数据适配器与归档查询 Wasm，产物仅用于原界面兼容基线。
Node Core 的有限 ping、状态订阅、退出由新的 Electron 适配器持有。

`scripts/install-query-validation.mts` 接收 SDK 验证工程路径，从公开依赖分发包和
已固定的 Node 测试向量准备浏览器比较输入。输入进入本工程 `.dependencies/`。

```sh
node scripts/prepare-legacy-renderer.mts
node scripts/install-query-validation.mts /absolute/path/to/validated-sdk
pnpm bundle:dev
node tests/compatibility/electron-contract.mts
```

本轮原生验证支持 macOS arm64，Electron 固定为 45.3.3。临时开发应用位于
`.tmp/Research Assistant Dev.app`，标识为 `com.bowenxu.research-assistant.dev`。
脚本保留已解析依赖图、复制原生预编译文件，应用 PTY helper 执行权限，再进行 ad-hoc 签名。
输出含包版本、原生文件哈希、隔离 profile、截图和验证回执。当前采用 unpacked 开发包。
