import {createRoot} from "react-dom/client";
import {SettingsWorkspace} from "../../../core/features/settings/SettingsWorkspace";
import {selectAppRuntime} from "../../../core/runtime/appRuntime";
import type {PluginMarketItemView} from "../../../core/features/settings/PluginMarketSettings";
import type {ManagedPluginView, PluginManagementViewGateway} from "../../../core/features/settings/PluginManagementSettings";

function createPluginSettingsFixture(): PluginManagementViewGateway {
  let plugins: readonly ManagedPluginView[] = [
    {
      id: "literature_library", name: "文献管理", version: "0.1.0",
      description: "整理文献、阅读 PDF，管理来源与研究证据。",
      enabled: true, runtime: "active", dependencies: [],
      capabilities: ["文献目录", "PDF 阅读", "证据管理"],
    },
    {
      id: "note_manager", name: "笔记管理", version: "0.1.0",
      description: "在工作台中组织、搜索和管理笔记。",
      enabled: true, runtime: "active", dependencies: [], capabilities: ["笔记目录", "导入与导出"],
    },
    {
      id: "writing_projects", name: "写作管理", version: "0.1.0",
      description: "组织稿件、引用与编译流程。",
      enabled: false, runtime: "disabled", dependencies: ["literature_library（可选）"],
      capabilities: ["稿件工程", "书目与引用", "编译结果"],
    },
  ];
  const version = (value: string): PluginMarketItemView["versions"][number] => ({version: value, sha256: "a".repeat(64), bytes: 601_998,
    relation: "available", dependencies: [], capabilities: ["literature.catalog · v1"]});
  const order = (value: string) => value.split(".").reduce((total, part) => total * 1000 + Number(part), 0);
  const offered = [
    {id: "literature_library", name: "文献管理", description: "整理文献、阅读 PDF，管理来源与研究证据。", versions: [version("0.2.0"), version("0.1.0")]},
    {id: "knowledge-map", name: "知识地图", description: "用树形或图布局整理问题、概念与关联。", versions: [version("0.1.0")]},
    {id: "incompatible_demo", name: "不兼容示例", description: "用于演示兼容性提示的合成插件。",
      versions: [{...version("1.0.0"), diagnostic: "plugin_api_incompatible：需要 API 2，当前为 1。"}]},
  ];
  return {
    market: {
      async list() {
        return {issues: [{file: "note_manager/0.2.rax", code: "plugin_market_version_invalid", message: "文件名不是有效的版本号。"}],
          plugins: offered.map(item => {
            const installed = plugins.find(plugin => plugin.id === item.id)?.version;
            return {...item, ...(installed === undefined ? {} : {installedVersion: installed}), versions: item.versions.map(entry => ({...entry,
              relation: installed === undefined ? "available" as const : installed === entry.version ? "installed" as const : order(entry.version) > order(installed) ? "update" as const : "older" as const}))};
          })};
      },
      async install(id, value) {
        const item = offered.find(entry => entry.id === id), previous = plugins.find(plugin => plugin.id === id);
        if (!item) throw new Error("plugin_market_refresh_required：请先刷新插件市场。");
        const plugin: ManagedPluginView = {id, name: item.name, version: value, description: item.description, enabled: previous?.enabled ?? false,
          runtime: "restart", dependencies: [], capabilities: []};
        plugins = [...plugins.filter(entry => entry.id !== id), plugin];
        return plugin;
      },
    },
    async list() {return plugins;},
    async importPackage() {
      if (plugins.some(plugin => plugin.id === "diagram_demo")) {
        throw new Error("plugin_already_installed：演示插件已导入。");
      }
      const plugin: ManagedPluginView = {
        id: "diagram_demo", name: "绘图示例", version: "0.1.0",
        description: "用于演示本地包导入界面的合成插件。",
        enabled: true, runtime: "restart", dependencies: [], capabilities: ["图形文档"],
      };
      plugins = [...plugins, plugin];
      return plugin;
    },
    async setEnabled(id, enabled) {
      plugins = plugins.map(plugin => plugin.id === id ? {...plugin, enabled, runtime: "restart"} : plugin);
    },
    async uninstall(id) {
      plugins = plugins.filter(plugin => plugin.id !== id);
    },
  };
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
      <SettingsWorkspace pluginManagement={createPluginSettingsFixture()}
        pluginManagementPreview onOpenApiSettings={trigger => trigger.focus()}/>
    </div>,
  );
}
