// @vitest-environment happy-dom
import {act} from "react";
import {createRoot, type Root} from "react-dom/client";
import {afterEach, beforeEach, expect, it, vi} from "vitest";
import type {PluginMarketItemView, PluginMarketViewGateway} from "./PluginMarketSettings";
import {PluginManagementSettings, type ManagedPluginView, type PluginManagementViewGateway} from "./PluginManagementSettings";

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
      return added;
    }),
    setEnabled: vi.fn(async (id, enabled) => {
      plugins = plugins.map(item => item.id === id ? {...item, enabled, runtime: "restart"} : item);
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
    {version: "0.2.0", sha256: "a".repeat(64), bytes: 2048, relation: "available", dependencies: [], capabilities: [], ...overrides},
    {version: "0.1.0", sha256: "b".repeat(64), bytes: 1024, relation: "available", dependencies: [], capabilities: []},
  ]};
}
function market(item = marketItem()): PluginMarketViewGateway {
  return {list: vi.fn(async () => ({issues: [], plugins: [item]})),
    install: vi.fn(async (id, version) => ({...plugin, id, version, enabled: false}))};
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
