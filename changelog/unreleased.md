# 待发布

## 新增

- 新增独立一级视图**插件中心**（`⌘⇧X`），提供扁平排序列表（需重启置顶、可更新靠前、禁用置底变灰）、市场联合搜索与 `@` 筛选、概览/更新日志 Markdown 详情、前置依赖跳转、元信息（更新日期、大小、manifest 资源链接）与“安装特定版本”选择器。
- 接通插件中心桌面端真实操作：支持点击“立即重启”直接重启 Electron 应用（`desktop:relaunch`）、通过 Core `export_managed_plugin` 导出已安装插件为可重装的 `.rax` 压缩包，以及按插件分组搜索（`@ext:<id>`）并持久化插件专属配置。

## 改进

- 启动期插件发现复用单次扫盘快照，并精简下发给前端的插件清单（剥离后端 SQL 与工具声明，仅保留前端必需字段），减少启动期重复扫盘与跨进程传输开销。
- 新增跨启动单文件持久化索引 `startup-index.json`（绑定 `registry.json` 修订号并在内存复算 Merkle `packageKey` 校验，每次实际读取插件文件仍实时验签 SHA-256），跳过重复全盘扫盘。
- 后置托管插件过期包回收至后台维护任务、并行获取插件租约，并为内置技能新增按指纹跳过快路径，降低冷热启动阻塞。
- 支持插件 SQL 语句单文件打包格式 `data/statements.bundle.json`（保留整包与逐条语句 SHA-256 双重校验，向后兼容旧版散装 `.sql` 插件包）。
- 前端插件加载改为按拓扑依赖层并发导入，并支持 VS Code 风格静态 `contributes.views` 与 `activationEvents` 按需懒激活：首屏立即展示全部导航图标，仅加载当前活跃页签插件，切换页签或调用跨插件能力时按需唤醒；设置 → 插件页对尚未触发的已启用懒插件显示“按需就绪”。
- Node 插件后端启用内容寻址只读缓存目录复用并透传 `NODE_COMPILE_CACHE`（V8 编译缓存），缩短插件后端冷启动耗时。
- 笔记排序键改由跨平台自包含的 ICU4X WASM 模块（`icu_collator.wasm`，约 1.15 MiB，`icu4x-2.4.1/zh-CN/kn-primary/v1`）统一生成，替代原系统 ICU 动态库（`libicucore`）与浏览器预览残留的 81 MB DuckDB-WASM 资产，四端排序逐字节一致且冷初始化仅约 2 ms；旧库首次打开会自动平滑重算升级排序键。
- 笔记排序键版本对账改用列签名自动发现派生目录表，保持 Core 100% 插件中立。
- 语义检索引擎（`@lancedb/lancedb`）移出 Core 启动关键路径：启动期仅做轻量入口可读性校验，真正加载延后到首次语义检索或启动完成后的可取消空闲预热。
- 新增 Core 1 号数据库迁移（`1_plugin_schema_verification_state.sql`），将已验证通过的插件表边界状态与 Core 迁移版本、SQLite 原生 `PRAGMA schema_version` 及插件集合指纹绑定，并在启动期按需懒加载插件 `statements.bundle.json` 与已执行过的迁移 SQL。
- 纯 Node ESM 插件后端改由受控 `worker_threads` 宿主承载（带每插件独立环境隔离、堆内存上限、超时强杀自动重建以及启动后单空热备 Worker 预热），原生二进制后端维持独立进程，并支持通过 `RESEARCH_ASSISTANT_PLUGIN_BACKEND_MODE=process` 一键回退进程模式。
