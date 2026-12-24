// @vitest-environment happy-dom
import {act} from "react";
import {createRoot, type Root} from "react-dom/client";
import {afterEach, beforeEach, describe, expect, it, vi} from "vitest";
import {PluginHubWorkspace} from "./PluginHubWorkspace";
import type {ManagedPluginView, PluginManagementViewGateway} from "./PluginManagementSettings";

function makePlugin(overrides: Partial<ManagedPluginView> & {readonly id: string; readonly name: string}): ManagedPluginView {
  return {
    description: `${overrides.name} 描述`,
    version: "1.0.0",
    enabled: true,
    runtime: "active",
    pendingRemoval: false,
    origin: "installed",
    dependencies: [],
    capabilities: [],
    ...overrides,
  };
}

let root: Root;
let host: HTMLDivElement;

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

async function flush(): Promise<void> {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

describe("PluginHubWorkspace", () => {
  it("orders restart-needed first, keeps restart scoped to that plugin, and wires real restart callback", async () => {
    const plugins: readonly ManagedPluginView[] = [
      makePlugin({id: "beta_disabled", name: "Beta 禁用", enabled: false, runtime: "disabled"}),
      makePlugin({id: "alpha_active", name: "Alpha 正常", enabled: true, runtime: "active"}),
      makePlugin({id: "gamma_restart", name: "Gamma 待重启", enabled: true, runtime: "restart"}),
    ];
    const onRestart = vi.fn();
    const gateway: PluginManagementViewGateway = {
      list: vi.fn(async () => plugins),
      importPackage: vi.fn(async () => null),
      setEnabled: vi.fn(async () => ({plugin: plugins[0]!, installed: [], enabled: []})),
      uninstall: vi.fn(async () => undefined),
    };

    await act(async () => {
      root.render(<PluginHubWorkspace gateway={gateway} active onRestart={onRestart} />);
    });
    await flush();

    const options = [...host.querySelectorAll<HTMLElement>('[role="option"]')];
    expect(options.map(node => node.textContent)).toEqual([
      expect.stringContaining("Gamma 待重启"),
      expect.stringContaining("Alpha 正常"),
      expect.stringContaining("Beta 禁用"),
    ]);

    const findRestartButtons = () => [...host.querySelectorAll<HTMLButtonElement>("button")].filter(
      button => ["立即重启", "正在重启…"].includes(button.textContent?.trim() ?? "")
        || ["立即重启", "正在重启…"].includes(button.getAttribute("aria-label") ?? ""),
    );
    const restartButtons = findRestartButtons();
    expect(restartButtons.length).toBeGreaterThanOrEqual(2);
    await act(async () => {restartButtons[0]!.click();});
    expect(onRestart).toHaveBeenCalledTimes(1);
    expect(findRestartButtons().every(button => button.disabled)).toBe(true);

    // Selecting Alpha (active, unrelated) must NOT show hero restart button.
    const alphaOption = options.find(node => node.textContent?.includes("Alpha 正常"))!;
    await act(async () => {alphaOption.click();});
    await flush();
    expect(host.querySelector("h2")?.textContent).toBe("Alpha 正常");
    expect(findRestartButtons()).toHaveLength(1);
  });

  it("refreshes listing between cascade disable steps so each Core write gets a fresh revision", async () => {
    const callOrder: string[] = [];
    const base = makePlugin({id: "base_plugin", name: "基础插件"});
    const consumer = makePlugin({id: "consumer_plugin", name: "消费插件", dependencies: ["base_plugin · API 1"]});
    const state = [base, consumer];

    const gateway: PluginManagementViewGateway = {
      list: vi.fn(async () => {
        callOrder.push("list");
        return [...state];
      }),
      importPackage: vi.fn(async () => null),
      setEnabled: vi.fn(async (id: string, enabled: boolean) => {
        callOrder.push(`setEnabled:${id}:${enabled}`);
        return {plugin: state.find(item => item.id === id)!, installed: [], enabled: []};
      }),
      uninstall: vi.fn(async () => undefined),
    };

    await act(async () => {
      root.render(<PluginHubWorkspace gateway={gateway} active />);
    });
    await flush();

    const disableBtn = [...host.querySelectorAll<HTMLButtonElement>("button")].find(button => button.textContent?.trim() === "禁用")!;
    await act(async () => {disableBtn.click();});
    await flush();

    const confirmBtn = [...document.body.querySelectorAll<HTMLButtonElement>("button")].find(button => button.textContent?.includes("一并禁用这 2 个插件"))!;
    expect(confirmBtn).toBeTruthy();

    callOrder.length = 0;
    await act(async () => {confirmBtn.click();});
    await flush();

    expect(callOrder).toEqual([
      "setEnabled:consumer_plugin:false",
      "list",
      "setEnabled:base_plugin:false",
      "list",
    ]);
  });

  it("renders real metadata, markdown readme/changelog tabs, and resource links", async () => {
    const plugin = makePlugin({
      id: "doc_plugin",
      name: "文档插件",
      updatedAt: "2026-12-11",
      sizeBytes: 2048,
      readmeMarkdown: "真实概览正文内容",
      changelogMarkdown: "真实更新日志条目",
      resources: [{kind: "repository", label: "GitHub", url: "https://example.com/repo"}],
    });
    const gateway: PluginManagementViewGateway = {
      list: vi.fn(async () => [plugin]),
      importPackage: vi.fn(async () => null),
      setEnabled: vi.fn(async () => ({plugin, installed: [], enabled: []})),
      uninstall: vi.fn(async () => undefined),
      exportPackage: vi.fn(async () => "/tmp/doc_plugin-1.0.0.rax"),
    };

    await act(async () => {
      root.render(<PluginHubWorkspace gateway={gateway} active />);
    });
    await flush();

    expect(host.textContent).toContain("真实概览正文内容");
    expect(host.textContent).toContain("2026-12-11");
    expect(host.textContent).toContain("2 KB");
    const repoLink = host.querySelector<HTMLAnchorElement>('a[href="https://example.com/repo"]');
    expect(repoLink?.textContent).toContain("GitHub");

    const changelogTab = [...host.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find(tab => tab.textContent?.trim() === "更新日志")!;
    await act(async () => {changelogTab.click();});
    await flush();
    expect(host.textContent).toContain("真实更新日志条目");
  });

  it("allows triggering actions on multiple plugins concurrently while serializing Core writes", async () => {
    const pluginA = makePlugin({id: "plugin_a", name: "插件 A"});
    const pluginB = makePlugin({id: "plugin_b", name: "插件 B"});
    const events: string[] = [];
    let releaseA: (() => void) | undefined;

    const gateway: PluginManagementViewGateway = {
      list: vi.fn(async () => {
        events.push("list");
        return [pluginA, pluginB];
      }),
      importPackage: vi.fn(async () => null),
      setEnabled: vi.fn(async (id: string) => {
        events.push(`start:${id}`);
        if (id === "plugin_a") {
          await new Promise<void>(resolve => {releaseA = resolve;});
        }
        events.push(`done:${id}`);
        return {plugin: id === "plugin_a" ? pluginA : pluginB, installed: [], enabled: []};
      }),
      uninstall: vi.fn(async () => undefined),
    };

    await act(async () => {
      root.render(<PluginHubWorkspace gateway={gateway} active />);
    });
    await flush();
    events.length = 0;

    // Trigger disable on plugin A (stays pending until releaseA is called).
    const disableBtnA = [...host.querySelectorAll<HTMLButtonElement>("button")].find(button => button.textContent?.trim() === "禁用")!;
    await act(async () => {disableBtnA.click();});
    await flush();
    expect(events).toEqual(["start:plugin_a"]);

    // Switch to plugin B while plugin A is still in-flight: plugin B's button must stay enabled!
    const optionB = [...host.querySelectorAll<HTMLElement>('[role="option"]')].find(node => node.textContent?.includes("插件 B"))!;
    await act(async () => {optionB.click();});
    await flush();
    const disableBtnB = [...host.querySelectorAll<HTMLButtonElement>("button")].find(button => button.textContent?.trim() === "禁用")!;
    expect(disableBtnB.disabled).toBe(false);

    // Click disable on plugin B while plugin A is still in-flight.
    await act(async () => {disableBtnB.click();});
    await flush();

    // Both rows show 处理中… simultaneously, while plugin_b waits for plugin_a's Core write + refresh.
    const busyBadges = [...host.querySelectorAll(".plugin-hub-row-busy")];
    expect(busyBadges).toHaveLength(2);
    expect(events).toEqual(["start:plugin_a"]);

    // Release plugin A -> refreshes, then executes plugin B -> refreshes.
    await act(async () => {releaseA?.();});
    await flush();
    await flush();

    expect(events).toEqual(["start:plugin_a", "done:plugin_a", "list", "start:plugin_b", "done:plugin_b", "list"]);
  });

  it("skips rerendering while inactive when host props stay referentially stable", async () => {
    const gateway: PluginManagementViewGateway = {
      list: vi.fn(async () => [makePlugin({id: "alpha", name: "Alpha"})]),
      importPackage: vi.fn(async () => null),
      setEnabled: vi.fn(async () => ({plugin: makePlugin({id: "alpha", name: "Alpha"}), installed: [], enabled: []})),
      uninstall: vi.fn(async () => undefined),
    };
    const onRestart = vi.fn();
    const onOpenPluginSettings = vi.fn();
    const renderSpy = vi.spyOn(
      PluginHubWorkspace as unknown as {type: (props: Record<string, unknown>) => React.JSX.Element},
      "type",
    );

    function Harness({tick, active}: {readonly tick: number; readonly active: boolean}) {
      return (
        <div data-tick={tick}>
          <PluginHubWorkspace
            gateway={gateway}
            active={active}
            preview={false}
            onRestart={onRestart}
            onOpenPluginSettings={onOpenPluginSettings}
          />
        </div>
      );
    }

    await act(async () => {root.render(<Harness tick={1} active />);});
    await flush();
    await act(async () => {root.render(<Harness tick={2} active={false} />);});
    renderSpy.mockClear();

    await act(async () => {root.render(<Harness tick={3} active={false} />);});
    await act(async () => {root.render(<Harness tick={4} active={false} />);});
    expect(renderSpy).not.toHaveBeenCalled();

    renderSpy.mockRestore();
  });
});
