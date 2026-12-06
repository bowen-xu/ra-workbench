// @vitest-environment happy-dom
import {act} from "react";
import {createRoot, type Root} from "react-dom/client";
import {afterEach, beforeEach, expect, it, vi} from "vitest";
import type {PluginMarketItemView, PluginMarketViewGateway} from "./PluginMarketSettings";
import {PluginManagementSettings, type ManagedPluginView, type PluginChangeView, type PluginManagementViewGateway} from "./PluginManagementSettings";
const alone = (item: ManagedPluginView): PluginChangeView => ({plugin: item, installed: [], enabled: []});

let root: Root, host: HTMLDivElement;
const plugin: ManagedPluginView = {
  id: "notes", name: "笔记管理", version: "0.1.0", description: "管理工作台笔记",
  enabled: true, runtime: "active", dependencies: [], capabilities: ["笔记目录"],
};
beforeEach(() => {
  Object.assign(globalThis, {IS_REACT_ACT_ENVIRONMENT: true});
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

function fixture(): PluginManagementViewGateway {
  let plugins = [plugin];
  return {
    list: vi.fn(async () => plugins),
    importPackage: vi.fn(async () => {
      const added = {...plugin, id: "writing", name: "写作管理"};
      plugins = [...plugins, added];
      return alone(added);
    }),
    setEnabled: vi.fn(async (id, enabled) => {
      plugins = plugins.map(item => item.id === id ? {...item, enabled, runtime: "restart"} : item);
      return alone(plugins.find(item => item.id === id)!);
    }),
    uninstall: vi.fn(async id => {
      plugins = plugins.filter(item => item.id !== id);
    }),
  };
}
async function click(text: string): Promise<void> {
  const button = [...document.querySelectorAll("button")].find(node => node.textContent === text);
  if (!button) throw new Error(`Missing button ${text}`);
  await act(async () => button.click());
}

it("shows the real empty integration state with unavailable mutations", async () => {
  await act(async () => root.render(<PluginManagementSettings/>));
  expect(host.textContent).toContain("本地插件管理需要桌面应用");
  expect(host.querySelector("button")?.disabled).toBe(true);
  expect(host.textContent).not.toContain("笔记管理");
});

it("imports through the supplied picker port and selects the returned package", async () => {
  const gateway = fixture();
  await act(async () => root.render(<PluginManagementSettings gateway={gateway}/>));
  await click("导入本地插件");
  expect(gateway.importPackage).toHaveBeenCalledOnce();
  expect(host.querySelector('[aria-label="插件详情"]')?.textContent).toContain("写作管理");
  expect(host.textContent).toContain("写作管理 已安装。");
  expect(host.textContent).not.toContain("已安装。重启后生效");
});

it("keeps the list when package selection is cancelled", async () => {
  const gateway = fixture();
  vi.mocked(gateway.importPackage).mockResolvedValueOnce(null);
  await act(async () => root.render(<PluginManagementSettings gateway={gateway}/>));
  await click("导入本地插件");
  expect(host.querySelector('[aria-label="插件详情"]')?.textContent).toContain("笔记管理");
  expect(host.textContent).not.toContain("已安装。");
  expect(host.querySelector('[role="alert"]')).toBeNull();
});

it("preserves the previous state on failed enable and shows the original error", async () => {
  const gateway = fixture();
  vi.mocked(gateway.setEnabled).mockRejectedValueOnce(new Error("plugin_busy: operation-42"));
  await act(async () => root.render(<PluginManagementSettings gateway={gateway}/>));
  await click("禁用");
  expect(host.textContent).toContain("plugin_busy: operation-42");
  expect(host.textContent).toContain("运行中");
  await click("禁用");
  expect(host.textContent).toContain("待重启生效");
});

it("cancels uninstall without a write, then confirms through the same port", async () => {
  const gateway = fixture();
  await act(async () => root.render(<PluginManagementSettings gateway={gateway}/>));
  await click("卸载");
  await click("取消");
  expect(gateway.uninstall).not.toHaveBeenCalled();
  await click("卸载");
  await click("确认卸载");
  expect(gateway.uninstall).toHaveBeenCalledWith("notes");
  expect(host.textContent).toContain("尚未安装插件");
});

function marketItem(overrides: Partial<PluginMarketItemView["versions"][number]> = {}): PluginMarketItemView {
  return {id: "writing", name: "写作管理", description: "稿件", versions: [
    {version: "0.2.0", sha256: "a".repeat(64), bytes: 2048, relation: "available", dependencies: [], additions: [], capabilities: [], ...overrides},
    {version: "0.1.0", sha256: "b".repeat(64), bytes: 1024, relation: "available", dependencies: [], additions: [], capabilities: []},
  ]};
}
function market(item = marketItem()): PluginMarketViewGateway {
  return {list: vi.fn(async () => ({issues: [], plugins: [item]})),
    install: vi.fn(async (id, version) => alone({...plugin, id, version, enabled: false}))};
}
async function openMarket(service: PluginMarketViewGateway): Promise<void> {
  await act(async () => root.render(<PluginManagementSettings gateway={{...fixture(), market: service}}/>));
  expect(service.list).not.toHaveBeenCalled();
  await click("插件市场");
}

it("reads the market only when it is opened and installs the newest version", async () => {
  const service = market();
  await openMarket(service);
  expect(host.textContent).toContain("0.2.0 · 未安装");
  await click("安装");
  expect(service.install).toHaveBeenCalledWith("writing", "0.2.0");
  expect(host.textContent).toContain("写作管理 0.2.0 已安装。在“已安装”中启用后，重启工作台生效。");
});

it("installs the chosen older version", async () => {
  const service = market();
  await openMarket(service);
  const select = host.querySelector("select")!;
  await act(async () => {select.value = "0.1.0"; select.dispatchEvent(new Event("change", {bubbles: true}));});
  await click("安装");
  expect(service.install).toHaveBeenCalledWith("writing", "0.1.0");
});

it.each([[{relation: "installed" as const}, "已安装"], [{diagnostic: "plugin_native_platform_incompatible"}, "安装"]])("does not install %o", async (overrides, label) => {
  const service = market(marketItem(overrides));
  await openMarket(service);
  expect([...host.querySelectorAll<HTMLButtonElement>(".primary-button")].find(node => node.textContent === label)?.disabled).toBe(true);
});

it("keeps the failed installation visible and can be retried", async () => {
  const service = market();
  vi.mocked(service.install).mockRejectedValueOnce(new Error("plugin_market_package_changed：内容已变化"));
  await openMarket(service);
  await click("安装");
  expect(host.querySelector('[role="alert"]')?.textContent).toContain("plugin_market_package_changed");
  await click("安装");
  expect(host.querySelector('[role="alert"]')).toBeNull();
});

it("shows an unreachable market and recovers on refresh", async () => {
  const service = market();
  vi.mocked(service.list).mockRejectedValueOnce(new Error("plugin_market_unreachable：无法连接"));
  await openMarket(service);
  expect(host.querySelector('[role="alert"]')?.textContent).toContain("plugin_market_unreachable");
  await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="刷新插件市场"]')!.click());
  expect(host.querySelector('[role="alert"]')).toBeNull();
  expect(host.textContent).toContain("写作管理");
});

it("shows installing status only for the plugin being installed when switching selection", async () => {
  const first = marketItem();
  const second: PluginMarketItemView = {id: "diagram", name: "矢量图", description: "绘图", versions: [
    {version: "0.1.0", sha256: "c".repeat(64), bytes: 4096, relation: "available", dependencies: [], additions: [], capabilities: []},
  ]};
  let finish!: (value: PluginChangeView) => void;
  const pending = new Promise<PluginChangeView>(resolve => {finish = resolve;});
  const service: PluginMarketViewGateway = {
    list: vi.fn(async () => ({issues: [], plugins: [first, second]})),
    install: vi.fn(() => pending),
  };
  await openMarket(service);
  await act(async () => {
    [...host.querySelectorAll<HTMLButtonElement>(".primary-button")].find(node => node.textContent === "安装")!.click();
  });
  expect(host.querySelector(".plugin-settings-detail [role='status']")?.textContent).toBe("正在安装…");
  expect(host.querySelector(".plugin-settings-list")?.textContent).toContain("正在安装 0.2.0…");

  await act(async () => {
    [...host.querySelectorAll<HTMLButtonElement>(".plugin-settings-item")].find(node => node.textContent?.includes("矢量图"))!.click();
  });
  expect(host.querySelector(".plugin-settings-detail [role='status']")).toBeNull();
  expect(host.querySelector<HTMLSelectElement>("select")?.disabled).toBe(false);
  expect([...host.querySelectorAll<HTMLButtonElement>(".primary-button")].find(node => node.textContent === "安装")?.disabled).toBe(true);
  expect(host.querySelector(".plugin-settings-list")?.textContent).toContain("正在安装 0.2.0…");

  await act(async () => {finish(alone({...plugin, id: "writing", version: "0.2.0", enabled: false}));});
  expect(host.querySelector(".plugin-settings-detail [role='status']")).toBeNull();
  expect(host.textContent).toContain("写作管理 0.2.0 已安装。");
});

it("shows toggle/uninstall status only for the plugin being modified when switching selection", async () => {
  const second: ManagedPluginView = {...plugin, id: "diagram", name: "矢量图", description: "绘图"};
  let finishToggle!: (value: PluginChangeView) => void;
  const toggleDone = new Promise<PluginChangeView>(resolve => {finishToggle = resolve;});
  const gateway: PluginManagementViewGateway = {
    list: vi.fn(async () => [plugin, second]),
    importPackage: vi.fn(async () => null),
    setEnabled: vi.fn(() => toggleDone),
    uninstall: vi.fn(async () => undefined),
  };
  await act(async () => root.render(<PluginManagementSettings gateway={gateway}/>));
  await act(async () => {
    [...host.querySelectorAll<HTMLButtonElement>("button")].find(node => node.textContent === "禁用")!.click();
  });
  expect(host.querySelector(".plugin-settings-detail [role='status']")?.textContent).toBe("正在禁用…");
  expect(host.querySelector(".plugin-settings-list")?.textContent).toContain("正在禁用…");

  await act(async () => {
    [...host.querySelectorAll<HTMLButtonElement>(".plugin-settings-item")].find(node => node.textContent?.includes("矢量图"))!.click();
  });
  expect(host.querySelector(".plugin-settings-detail [role='status']")).toBeNull();
  expect([...host.querySelectorAll<HTMLButtonElement>(".plugin-settings-actions button")].every(btn => btn.disabled)).toBe(true);

  await act(async () => {finishToggle(alone(plugin));});
  expect(host.querySelector(".plugin-settings-detail [role='status']")).toBeNull();
});

const archive: ManagedPluginView = {...plugin, id: "archive", name: "档案管理", version: "0.3.0", enabled: false, runtime: "disabled"};
const writing: ManagedPluginView = {...plugin, id: "writing", name: "写作管理", version: "0.2.0", enabled: false, runtime: "disabled",
  dependencies: ["archive · API 1"]};

it("names the dependencies an import brought along", async () => {
  const gateway = fixture();
  vi.mocked(gateway.importPackage).mockResolvedValueOnce({plugin: writing, installed: [archive], enabled: []});
  await act(async () => root.render(<PluginManagementSettings gateway={gateway}/>));
  await click("导入本地插件");
  expect(host.textContent).toContain("写作管理 已安装。同时安装了依赖：档案管理。启用后将在下次启动时加载。");
});

it("names the installed dependencies an enabling turned on with the plugin", async () => {
  const gateway = fixture();
  let plugins = [archive, writing];
  gateway.list = vi.fn(async () => plugins);
  gateway.setEnabled = vi.fn(async (id, enabled) => {
    // Core enables the installed plugins the target requires in the same write.
    const dependencies = enabled ? plugins.filter(item => item.id === "archive" && !item.enabled) : [];
    plugins = plugins.map(item => item.id === id || dependencies.includes(item) ? {...item, enabled, runtime: "restart"} : item);
    return {plugin: plugins.find(item => item.id === id)!, installed: [], enabled: dependencies};
  });
  await act(async () => root.render(<PluginManagementSettings gateway={gateway}/>));
  await act(async () => {
    [...host.querySelectorAll<HTMLButtonElement>(".plugin-settings-item")].find(node => node.textContent?.includes("写作管理"))!.click();
  });
  await click("启用");
  expect(gateway.setEnabled).toHaveBeenCalledWith("writing", true);
  expect(host.textContent).toContain("写作管理 的启用设置已保存。同时启用了依赖：档案管理。");
  expect(host.textContent).toContain("档案管理0.3.0 · 待重启生效");
});

it("keeps the enable notice to the plugin itself when nothing came along", async () => {
  const gateway = fixture();
  await act(async () => root.render(<PluginManagementSettings gateway={gateway}/>));
  await click("禁用");
  expect(host.textContent).toContain("笔记管理 的启用设置已保存。");
  expect(host.textContent).not.toContain("同时启用了依赖");
});

it("shows what a market installation adds, then reports the dependencies it installed and enabled", async () => {
  const dependencies = ["archive · API 1（将安装 0.3.0）", "notes · API 1（已安装）", "tools · API 1（可选，未安装）"];
  const additions = [{id: "archive", name: "档案管理", version: "0.3.0"}];
  const service = market(marketItem({dependencies, additions}));
  service.install = vi.fn(async () => ({plugin: {...writing, enabled: true, runtime: "restart"},
    installed: [{...archive, enabled: true, runtime: "restart"}], enabled: []}));
  await openMarket(service);
  expect([...host.querySelectorAll(".plugin-settings-detail dt")].map(node => node.textContent)).toEqual(["已安装", "大小", "内容校验", "依赖插件", "将同时安装", "提供能力"]);
  expect(host.querySelector(".plugin-settings-detail")?.textContent).toContain("将同时安装档案管理 0.3.0");
  expect(host.textContent).toContain("archive · API 1（将安装 0.3.0）、notes · API 1（已安装）、tools · API 1（可选，未安装）");
  await click("安装（含 1 个依赖）");
  expect(service.install).toHaveBeenCalledWith("writing", "0.2.0");
  expect(host.textContent).toContain("写作管理 0.2.0 已安装，同时安装并启用了依赖 档案管理 0.3.0。重启工作台后生效。");
});

it("offers an installed version that still lacks its dependencies, without reinstalling it", async () => {
  const service = market(marketItem({relation: "installed", dependencies: ["archive · API 1（将安装 0.3.0）"],
    additions: [{id: "archive", name: "档案管理", version: "0.3.0"}]}));
  service.install = vi.fn(async () => ({plugin: writing, installed: [archive], enabled: []}));
  await openMarket(service);
  const button = [...host.querySelectorAll<HTMLButtonElement>(".primary-button")].find(node => node.textContent === "安装依赖");
  expect(button?.disabled).toBe(false);
  await click("安装依赖");
  expect(service.install).toHaveBeenCalledWith("writing", "0.2.0");
  expect(host.textContent).toContain("已为 写作管理 0.2.0 补装依赖 档案管理 0.3.0。在“已安装”中启用后，重启工作台生效。");
});

it("installs a missing dependency from the market when enabling, and says so", async () => {
  const gateway = fixture();
  gateway.setEnabled = vi.fn(async (id, enabled) => ({plugin: {...writing, id, enabled, runtime: "restart"},
    installed: [{...archive, enabled: true, runtime: "restart"}], enabled: []}));
  await act(async () => root.render(<PluginManagementSettings gateway={gateway}/>));
  await click("禁用");
  expect(host.textContent).toContain("笔记管理 的启用设置已保存。同时从插件市场安装并启用了依赖：档案管理 0.3.0。");
});

it("offers an enabled plugin that lacks a dependency to install it in place", async () => {
  const blocked: ManagedPluginView = {...plugin, enabled: true, runtime: "blocked", dependencies: ["archive · API 1（未安装）"],
    missingDependencies: ["archive"], diagnostic: "plugin_dependency_missing: notes / archive"};
  const gateway = fixture();
  gateway.list = vi.fn(async () => [blocked]);
  gateway.installDependencies = vi.fn(async id => ({plugin: {...blocked, runtime: "restart"}, installed: [{...archive, enabled: true}], enabled: []}));
  await act(async () => root.render(<PluginManagementSettings gateway={gateway}/>));
  expect([...host.querySelectorAll(".plugin-settings-actions button")].map(node => node.textContent)).toEqual(["安装依赖", "禁用", "卸载"]);
  await click("安装依赖");
  expect(gateway.installDependencies).toHaveBeenCalledWith("notes");
  expect(gateway.setEnabled).not.toHaveBeenCalled();
  expect(host.textContent).toContain("已为 笔记管理 从插件市场安装并启用了依赖：档案管理 0.3.0。重启工作台后生效。");
});

it("offers an enabled plugin whose dependency is installed but disabled to turn the dependency on", async () => {
  const blocked: ManagedPluginView = {...plugin, enabled: true, runtime: "blocked", disabledDependencies: ["archive"]};
  const gateway = fixture();
  gateway.list = vi.fn(async () => [blocked]);
  gateway.installDependencies = vi.fn(async id => ({plugin: {...blocked, runtime: "restart"}, installed: [], enabled: [{...archive, enabled: true}]}));
  await act(async () => root.render(<PluginManagementSettings gateway={gateway}/>));
  expect([...host.querySelectorAll(".plugin-settings-actions button")].map(node => node.textContent)).toEqual(["启用依赖", "禁用", "卸载"]);
  await click("启用依赖");
  expect(gateway.installDependencies).toHaveBeenCalledWith("notes");
  expect(host.textContent).toContain("已为 笔记管理 启用了依赖：档案管理。重启工作台后生效。");
});

it("offers no separate installation to a plugin that lacks nothing, or that is disabled", async () => {
  const gateway = fixture();
  // A disabled plugin is enabled in one step, which brings what it lacks itself.
  const lacking: ManagedPluginView = {...plugin, id: "lacking", name: "缺少依赖", enabled: false, runtime: "disabled", missingDependencies: ["archive"]};
  gateway.list = vi.fn(async () => [plugin, lacking]);
  await act(async () => root.render(<PluginManagementSettings gateway={gateway}/>));
  expect([...host.querySelectorAll(".plugin-settings-actions button")].map(node => node.textContent)).toEqual(["禁用", "卸载"]);
  await act(async () => {
    [...document.querySelectorAll<HTMLButtonElement>(".plugin-settings-item")].find(node => node.textContent?.includes("缺少依赖"))!.click();
  });
  expect([...host.querySelectorAll(".plugin-settings-actions button")].map(node => node.textContent)).toEqual(["启用", "卸载"]);
});

it("does not install a version whose dependency the market cannot provide", async () => {
  const service = market(marketItem({dependencies: ["archive · API 1（市场未提供）"], additions: [],
    diagnostic: "plugin_dependency_missing：writing 需要依赖 archive（API 1），插件市场没有提供满足该要求的版本。"}));
  await openMarket(service);
  expect([...host.querySelectorAll<HTMLButtonElement>(".primary-button")].find(node => node.textContent === "安装")?.disabled).toBe(true);
  expect(host.querySelector('[role="alert"]')?.textContent).toContain("plugin_dependency_missing");
  expect(host.textContent).toContain("archive · API 1（市场未提供）");
  expect(host.textContent).not.toContain("将同时安装");
});


