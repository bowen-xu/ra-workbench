import {createRoot} from "react-dom/client";
import {AppToaster} from "../../../core/components/AppToaster";
import {PluginHubWorkspace} from "../../../core/features/settings/PluginHubWorkspace";
import {selectAppRuntime} from "../../../core/runtime/appRuntime";
import type {PluginMarketItemView} from "../../../core/features/settings/PluginMarketSettings";
import type {ManagedPluginView, PluginChangeView, PluginManagementViewGateway} from "../../../core/features/settings/PluginManagementSettings";

export function createPluginHubPreviewGateway(): PluginManagementViewGateway {
  let plugins: readonly ManagedPluginView[] = [
    {
      id: "native.source", name: "文献管理", version: "0.1.0",
      description: "整理文献、阅读 PDF，管理来源与研究证据。",
      enabled: true, runtime: "active", dependencies: [],
      capabilities: ["文献目录", "PDF 阅读", "证据管理"],
      updatedAt: "2026-12-10", sizeBytes: 2_516_582,
      resources: [
        {label: "Repository", url: "https://github.com/bowen-xu/research-assistant", kind: "repository"},
        {label: "Issues", url: "https://github.com/bowen-xu/research-assistant/issues", kind: "issues"},
        {label: "License", url: "https://github.com/bowen-xu/research-assistant/blob/main/LICENSE", kind: "license"},
        {label: "Website", url: "https://research-assistant.local", kind: "website"},
        {label: "插件文档", url: "https://research-assistant.local/docs"},
      ],
      readmeMarkdown: `## 文献管理\n\n本地优先的学术文献库插件，支持 PDF 深度阅读、划词批注、BibTeX / DOI 元数据导入与概念关系管理。\n\n### 核心能力\n\n- **PDF 阅读与批注**：内置多标签 PDF 阅读器与来源跳转\n- **题录与元信息**：支持 BibTeX / RIS 导入与自动去重\n- **概念与关系**：组织自定义概念关系并与笔记、写作双向联动`,
      changelogMarkdown: `## v0.2.0\n\n- 新增批量 BibTeX 导入与重复条目合并提示\n- 优化大规模文献库概念关系加载性能\n\n## v0.1.0\n\n- 首个插件化版本，支持本地文献库、PDF 阅读与概念关系管理`,
      settings: [
        {key: "autoParsePdf", title: "导入 PDF 时自动解析题录", description: "拖入新 PDF 后自动提取标题、作者与 DOI 元数据。", kind: "boolean", value: true},
        {key: "defaultCitationStyle", title: "默认引用格式", description: "复制引用键或导出书目时使用的默认格式。", kind: "string", value: "nature"},
      ],
    },
    {
      id: "notes_demo", name: "笔记管理", version: "0.1.0",
      description: "在工作台中组织、搜索和管理笔记。",
      enabled: true, runtime: "active", dependencies: ["native.source · API 1"], capabilities: ["笔记目录", "导入与导出"],
      updatedAt: "2026-12-08", sizeBytes: 1_240_320,
      changelogMarkdown: `## v0.1.0\n\n- 首个插件化版本，支持笔记目录管理、全文检索与 Markdown 导出`,
      settings: [
        {key: "autoSave", title: "空闲自动保存", description: "编辑停顿 3 秒后自动写入本地存储。", kind: "boolean", value: true},
      ],
    },
    {
      id: "native.project", name: "写作管理", version: "0.1.0",
      description: "组织稿件、引用与编译流程。",
      enabled: false, runtime: "disabled", dependencies: ["native.source（可选）"],
      capabilities: ["稿件工程", "书目与引用", "编译结果"],
      updatedAt: "2026-12-05", sizeBytes: 1_890_100,
    },
  ];
  const version = (value: string): PluginMarketItemView["versions"][number] => ({version: value, sha256: "a".repeat(64), bytes: 601_998,
    relation: "available", dependencies: [], additions: [], capabilities: ["native.source.catalog · v1"]});
  const order = (value: string) => value.split(".").reduce((total, part) => total * 1000 + Number(part), 0);
  // A package whose required dependencies are resolved for this machine: one is
  // installed here, the other comes from the market with the package.
  const diagram: ManagedPluginView = {
    id: "diagram_demo", name: "绘图示例", version: "0.1.0",
    description: "用于演示本地包导入界面的合成插件。",
    enabled: true, runtime: "restart", dependencies: [], capabilities: ["图形文档"],
  };
  const citation: ManagedPluginView = {
    id: "citation_demo", name: "引用示例", version: "1.0.0",
    description: "用于演示依赖自动安装的合成插件。",
    enabled: false, runtime: "restart", dependencies: ["native.source · API 1", "diagram_demo · API 1"], capabilities: ["引用检索"],
  };
  const offered = [
    {id: "native.source", name: "文献管理", description: "整理文献、阅读 PDF，管理来源与研究证据。", versions: [version("0.2.0"), version("0.1.0")]},
    {id: "incompatible_demo", name: "不兼容示例", description: "用于演示兼容性提示的合成插件。",
      versions: [{...version("1.0.0"), diagnostic: "plugin_api_incompatible：需要 API 2，当前为 1。"}]},
    {id: citation.id, name: citation.name, description: citation.description, versions: [{...version(citation.version), capabilities: citation.capabilities}]},
  ];
  const has = (id: string): boolean => plugins.some(plugin => plugin.id === id);
  // Gives the named plugins one startup setting and reports them as they are now.
  const turn = (ids: readonly string[], enabled: boolean): readonly ManagedPluginView[] => {
    plugins = plugins.map(plugin => ids.includes(plugin.id) ? {...plugin, enabled, runtime: "restart"} : plugin);
    return ids.map(id => plugins.find(plugin => plugin.id === id)!);
  };
  const service: PluginManagementViewGateway = {
    market: {
      async list() {
        return {issues: [{file: "notes_demo/0.2.rax", code: "plugin_market_version_invalid", message: "文件名不是有效的版本号。"}],
          plugins: offered.map(item => {
            const installed = plugins.find(plugin => plugin.id === item.id)?.version;
            const additions = item.id === citation.id && !has(diagram.id)
              ? [{id: diagram.id, name: diagram.name, version: diagram.version}] : [];
            return {...item, ...(installed === undefined ? {} : {installedVersion: installed}), versions: item.versions.map(entry => ({...entry,
              relation: installed === undefined ? "available" as const : installed === entry.version ? "installed" as const
                : order(entry.version) > order(installed) ? "update" as const : "older" as const,
              dependencies: item.id === citation.id
                ? [`native.source · API 1${has("native.source") ? "（已安装）" : "（将安装 0.2.0）"}`, `${diagram.id} · API 1${has(diagram.id) ? "（已安装）" : "（将安装 0.1.0）"}`] : entry.dependencies,
              additions}))};
          })};
      },
      async install(id, value) {
        const item = offered.find(entry => entry.id === id), previous = plugins.find(plugin => plugin.id === id);
        if (!item) throw new Error("plugin_market_refresh_required：请先刷新插件市场。");
        const plugin: ManagedPluginView = {id, name: item.name, version: value, description: item.description, enabled: previous?.enabled ?? false,
          runtime: "restart", dependencies: item.versions[0]?.dependencies ?? [], capabilities: item.versions[0]?.capabilities ?? []};
        // A required dependency the listing named is added first and takes the plugin's own startup setting.
        const installed = id === citation.id && !has(diagram.id) ? [{...diagram, enabled: plugin.enabled}] : [];
        plugins = [...plugins.filter(entry => entry.id !== id), ...installed, plugin];
        return {plugin, installed, enabled: []};
      },
    },
    async list() {return plugins;},
    async importPackage(): Promise<PluginChangeView | null> {
      if (has(diagram.id)) throw new Error("plugin_already_installed：演示插件已导入。");
      plugins = [...plugins, diagram];
      return {plugin: diagram, installed: [], enabled: []};
    },
    async exportPackage(id: string): Promise<string | null> {
      const target = plugins.find(plugin => plugin.id === id);
      if (!target) return null;
      return `~/Downloads/${target.id}-${target.version}.rax`;
    },
    async setEnabled(id, enabled): Promise<PluginChangeView> {
      const required = enabled && id === citation.id && has(diagram.id) ? [diagram.id] : [];
      const [plugin, ...turned] = turn([id, ...required], enabled);
      return {plugin: plugin!, installed: [], enabled: turned};
    },
    async installDependencies(id): Promise<PluginChangeView> {
      // A plugin that is already enabled gains the dependencies turned on with it.
      const {plugin: diagnosed, ...change} = await service.setEnabled(id, true);
      const {diagnostic: _diagnosed, ...plugin} = diagnosed;
      return {...change, plugin};
    },
    async uninstall(id) {
      plugins = plugins.filter(plugin => plugin.id !== id);
    },
  };
  return service;
}

export function mountPluginSettingsPreview(target: HTMLElement): void {
  const values = new Map<string, string>();
  const storage: Storage = {
    get length() {return values.size;},
    clear() {values.clear();},
    key(index) {return [...values.keys()][index] ?? null;},
    getItem(key) {return values.get(key) ?? null;},
    setItem(key, value) {values.set(key, value);},
    removeItem(key) {values.delete(key);},
  };
  storage.setItem("research-assistant:workspace.v1:settings-page", JSON.stringify("plugins"));
  selectAppRuntime({mode: "preview", storage, gateways: {}, dispose() {values.clear();}});
  createRoot(target).render(
    <div style={{height: "100dvh"}}>
      <AppToaster />
      <PluginHubWorkspace gateway={createPluginHubPreviewGateway()} preview />
    </div>,
  );
}
