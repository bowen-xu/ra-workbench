# 待发布

### 新增

- 为共享 BlockNote 块编辑器新增原生目录悬浮面板（`BlockEditorTocPanel`）：自动提取 `H1`–`H4` 标题大纲、高亮当前阅读位置并支持点击平滑定位与折叠/展开（宽屏有内容时默认展开、窄屏自动收起为「目录」按钮），在页内查找栏打开时自动下移避让、在非活跃保留标签页中自动隐藏，同时支持在目录顶部与底部注入独立错误边界隔离的通用扩展区块。
- 为共享 BlockNote 块编辑器与 Core 笔记存储/检索/导出链路新增领域中立的通用扩展注入能力（`note.editor-extensions@1` 能力与组件注入通道，以及通用 `inlineExtension` / `extensionBlock` 文档节点）：支持插件注册自定义 `/` 命令、行内与块级扩展渲染器、目录扩展区块与自定义降级提示；当扩展所属插件未启用、未加载或渲染/执行失败时自动展示领域中立降级提示并保留原始快照内容，不阻断其余笔记编辑、保存与 HBS Diff 审阅。
- 新增 Core 级临时媒体目录 `source://tmp/<filename>`（仅落盘本地缓存 `cache/agent-tmp/`，不写入 Agent SQLite 数据库，按 24 小时 TTL 与数量上限自动清理）：支持插件工具通过 `_ephemeralImages` 产出 PNG/JPEG/WebP 或 SVG（自动栅格化为 PNG），支持 `research_read_file` 读取 `source://tmp/...`，并在视觉模型轮次中内存态自动装配最近临时预览图（含参考原图与最新渲染图并排对照）。
- 在 `/sdk/v1/platform` 公开宿主平台模块中透出通用系统打开原语 `openPath` 与 `revealItemInDir`，供插件在桌面端安全打开本地目录/文件或在系统文件管理器中定位显示。
- 新增插件中立的 Core 多字体管理服务与 `/sdk/v1/fonts` IPC 通道（`core_list_fonts`、`core_font_face_css`、`core_embed_svg_fonts`）：内置 13 族开放授权学术无衬线/衬线/等宽/数学符号与简体中文字体并映射 `ResearchAssistantSans` 等常用别名，支持按操作系统探测本机已安装字体，向渲染进程开放 `/resources/fonts/*` 静态资源与 `@font-face` 注入，并在 SVG 导出链路按需选择性内联嵌入受大小上限守卫的字体声明。
- 在 `/sdk/v1/agent-ui` 公开宿主模块中透出共享批注组件 `AnnotationCommentEditor` 与 `AnnotationCommentPopover`，供插件在宿主单实例下复用统一的批注输入与定位弹层。
- 在宿主 UI 原语层（`core/ui/primitives/breadcrumb.tsx`）新增标准 shadcn/ui Rhea `Breadcrumb` 原语组（`Breadcrumb`、`BreadcrumbList`、`BreadcrumbItem`、`BreadcrumbLink`、`BreadcrumbPage`、`BreadcrumbSeparator`、`BreadcrumbEllipsis`）并经 `/sdk/v1/ui` 统一导出（同步透出 `@research-assistant/common-components/breadcrumb` 的 `PathBreadcrumb`）。

### 改进

- 将桌面端临时 SVG 转 PDF 导出通道（`desktop:export-svg-pdf`）改为写入系统临时 HTML 文件后通过 `loadFile` 加载并清理，绕过长嵌入字体与大图场景下的 `data:` URL 体积限制，同时在 `sharp` 进程内注册本地可用字体以保证离线 SVG 栅格化文字排版一致。
- 统一工作台路径面包屑实现：笔记页眉（`NotePageHeader`）改用共享 `PathBreadcrumb` 并移除私有 `.note-page-breadcrumbs` 样式，通用文本编辑器路径条（`TextEditorPath`）对齐宿主 `Breadcrumb` 原语与 Rhea + Olive 语义色变量（保留尾部截断与 `ControlHint` 完整路径提示）。

### 修复

- 收紧 `core.workspace-files` 内联 `readBytes` / `writeBytes` 单帧字节上限至 11 MiB，避免 base64 编码后超过 16 MiB 协议帧上限导致插件后台被强杀；并为 `core.workspace-files:list` 增加受控 `shallow` 与 `includeTmpPrefix` 选项，支持插件单次浅层扫描撤销日志。
- 抽离通用代码编辑器共享扩展 `createBaseCodeEditorExtensions`（经 `/sdk/v1/code-editor-extensions` 供 Core 通用编辑器与写作插件共用），并移除选中文字自动高亮全文同词的 `highlightSelectionMatches()` 行为。
- 修复编辑器顶部 Diff 变更控制条（`EditorDiffControls`）在窄编辑区折行的问题，改为严格单行并在极窄宽度下渐进压缩间距与次要项。
- 修复插件后台暂存目录清理在旧会话缺失 `owner.lock` 但仍含非空子目录时误抛 `ENOTEMPTY`、导致全机所有插件后台启动与启动数据恢复一并失败的问题（缺失锁文件时复用统一的后台占用判定，安全保留未知或存活后台并回收已关闭后台）；同时将 `PluginBackend.start` 的暂存会话申请纳入统一错误包装，并在 `dispatchPluginOperation` 兜底分支记录脱敏诊断日志与错误码。
- 修复多插件联合预览（`pnpm plugins:dev <p1> <p2>`）遇到同时导出浏览器预览清单与 `*PackageManifest` 打包清单的插件（如 `ra-literature-library`）时因 `declarationOf` 仅允许单个导出而静默失败的问题，补齐联合预览入口缺失的 `core/styles/tailwind.css` 加载（恢复 shadcn/ui Tailwind 工具类样式），并为 `PreviewWorkbench` 的插件加载异常补充 `console.error` 诊断输出；同时修复启动首次发现延迟插件后未触发 `notifyCapabilityAvailabilityChanged()` 导致已挂载笔记编辑器错过 `onCapability:note.editor-extensions` 延迟激活的竞态。
- 修复 `BlockEditorTocPanel` 目录悬浮面板定位未避让滚动容器顶部吸顶页眉（`.workbench-workspace-header`）导致遮挡笔记右上角工具栏（「已保存」「查找」「收藏」）的问题，改为自动落位在吸顶页眉下方。
- 修复桌面端刷新页面后重新激活声明后台工作的插件（如 `literature_library`）时因旧 webview 未关闭对应后台实例、且激活失败回滚对未打开实例误调 `close_plugin_background_work` 导致 `plugin_activation_cleanup_failed`（嵌套双重 `plugin_background_instance_stale`）并锁死插件实例的问题：将 `PluginBackgroundWork` 后台实例生命周期绑定到 webview 作用域（刷新时自动收尾并等待在途后台任务收敛后再由新文档接管），同时仅在 `openBackgroundWork()` 成功后登记 `backgroundTransport`。
- 修复插件上下文资源在 `source-link` 中误回落为 `source://library/<id>`、以及 `source://assets/<kind>/<id>` 无法点击打开的问题：Core 现为通用插件受管资源规范生成 `source://assets/<kind>/<id>`，Web 宿主经插件中立的 `note.embeds` v1 能力解析资产提示与懒激活打开目标对象；同时在写入型插件 Agent 工具提交成功后广播 `research-assistant:plugin-data-changed` 平台事件，供已挂载插件工作台即时同步。
