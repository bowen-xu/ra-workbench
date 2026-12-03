import {describe, expect, it, vi} from "vitest";
import {createPluginManagementGateway} from "./pluginManagementGateway";
import {WORKBENCH_UI_RUNTIME} from "@research-assistant/workbench-sdk";

const key = "a".repeat(64), revision = "b".repeat(64);
function plugin(id = "notes_fixture", enabled = false, required: {id: string; apiVersion: number}[] = []) {
  // A package publishes its own display metadata; Core has no name table.
  return {package: {packageKey: key, manifest: {formatVersion: 1, id, version: "0.1.0", apiVersion: 1, displayName: "笔记管理", description: "组织笔记。",
    entry: "index.js", styles: [], uiRuntime: WORKBENCH_UI_RUNTIME,
    dependencies: {required, optional: []}, consumes: {required: [], optional: []}, provides: []}},
  enabled, removed: false, startupPackageKey: null, origin: "installed"};
}
function fixture(rows = [plugin()]) {
  const invoke = vi.fn(async (command: string): Promise<unknown> => command === "list_managed_plugins" ? {revision, plugins: rows} : undefined);
  const choosePackage = vi.fn(async (): Promise<string | null> => "/synthetic/manifest.json");
  const gateway = createPluginManagementGateway({coreCapabilities: [], readRuntime: () => [], isInitialLoadComplete: () => true}, {invoke, choosePackage});
  return {gateway, invoke, choosePackage, rows};
}

function marketFixture(rows = [plugin()]) {
  const digest = "c".repeat(64), next = "d".repeat(64), state = {relation: "update", diagnostic: undefined as unknown};
  const base = fixture(rows);
  base.invoke.mockImplementation(async command => {
    if (command === "list_managed_plugins") return {revision, plugins: rows};
    if (command === "list_plugin_market") return {source: {kind: "directory", location: "/market"}, issues: [{file: "x/y.rax", code: "plugin_archive_invalid", message: "坏包"}],
      plugins: [{id: "notes_fixture", versions: [{version: "0.2.0", file: "notes_fixture/0.2.0.rax", bytes: 12, sha256: digest, packageKey: next, relation: state.relation,
        manifest: {...plugin().package.manifest, version: "0.2.0"}, diagnostic: state.diagnostic}]}]};
    if (command === "install_market_plugin") {
      const row = {...plugin(), package: {packageKey: next, manifest: {...plugin().package.manifest, version: "0.2.0"}}};
      rows.splice(0, rows.length, row);
      return row.package;
    }
    if (command === "set_managed_plugin_enabled") rows[0]!.enabled = true;
    return undefined;
  });
  return {...base, digest, state, market: base.gateway.market!};
}

describe("plugin market adapter", () => {
  it("lists a package under its id and a generic description when it publishes no display metadata", async () => {
    const {gateway, rows} = fixture();
    delete (rows[0]!.package.manifest as {displayName?: string}).displayName;
    delete (rows[0]!.package.manifest as {description?: string}).description;
    expect((await gateway.list())[0]).toMatchObject({id: "notes_fixture", name: "notes_fixture", description: "独立安装的本地工作台插件。"});
  });
  it("shows only the display metadata a package publishes", async () => {
    const {gateway} = fixture();
    expect((await gateway.list())[0]).toMatchObject({name: "笔记管理", description: "组织笔记。"});
  });
  it("shows issues, versions and the installed version", async () => {
    const view = await marketFixture().market.list();
    expect(view.issues).toHaveLength(1);
    expect(view.plugins[0]).toMatchObject({id: "notes_fixture", name: "笔记管理", installedVersion: "0.1.0", versions: [{version: "0.2.0", relation: "update"}]});
  });
  it("installs the listed digest and keeps an enabled plugin enabled", async () => {
    const {market, invoke, digest} = marketFixture([plugin("notes_fixture", true)]);
    await market.list();
    expect((await market.install("notes_fixture", "0.2.0")).enabled).toBe(true);
    expect(invoke).toHaveBeenCalledWith("install_market_plugin", {pluginId: "notes_fixture", version: "0.2.0", sha256: digest, expectedRevision: revision});
    expect(invoke).toHaveBeenCalledWith("set_managed_plugin_enabled", {pluginId: "notes_fixture", enabled: true, expectedRevision: revision});
  });
  it("leaves a plugin that was not enabled disabled", async () => {
    const {market, invoke} = marketFixture();
    await market.list();
    expect((await market.install("notes_fixture", "0.2.0")).enabled).toBe(false);
    expect(invoke.mock.calls.map(call => call[0])).not.toContain("set_managed_plugin_enabled");
  });
  it("refuses a version that was never listed", async () => {
    const {market, invoke} = marketFixture();
    await market.list();
    await expect(market.install("notes_fixture", "9.0.0")).rejects.toThrow("plugin_market_refresh_required");
    expect(invoke.mock.calls.map(call => call[0])).not.toContain("install_market_plugin");
  });
  it("reports an incompatible version and a malformed response", async () => {
    const {market, state} = marketFixture();
    state.diagnostic = {code: "plugin_native_platform_incompatible", message: "平台不兼容"};
    expect((await market.list()).plugins[0]?.versions[0]?.diagnostic).toContain("plugin_native_platform_incompatible");
    state.relation = "unknown";
    await expect(market.list()).rejects.toThrow("plugin_market_response_invalid");
  });
});

describe("local plugin management adapter", () => {
  it("uses the persisted revision, and enabling affects the next startup", async () => {
    const {gateway, invoke, rows} = fixture();
    expect((await gateway.list())[0]?.runtime).toBe("disabled");
    await gateway.setEnabled("notes_fixture", true);
    expect(invoke).toHaveBeenLastCalledWith("set_managed_plugin_enabled", {pluginId: "notes_fixture", enabled: true, expectedRevision: revision});
    rows[0] = {...plugin(), enabled: true};
    expect((await gateway.list())[0]?.runtime).toBe("restart");
  });
  it("rejects enabling a plugin with a missing required dependency before mutation", async () => {
    const row = plugin("notes_fixture", false, [{id: "missing", apiVersion: 1}]);
    const {gateway, invoke} = fixture([row]);
    await gateway.list();
    await expect(gateway.setEnabled("notes_fixture", true)).rejects.toThrow();
    expect(invoke.mock.calls.map(call => call[0])).toEqual(["list_managed_plugins"]);
  });
  it("rejects disabling a required provider without silently disabling consumers", async () => {
    const consumer = plugin("consumer", true, [{id: "notes_fixture", apiVersion: 1}]);
    const {gateway, invoke} = fixture([plugin("notes_fixture", true), consumer]);
    await gateway.list();
    await expect(gateway.setEnabled("notes_fixture", false)).rejects.toThrow();
    expect(invoke.mock.calls.map(call => call[0])).toEqual(["list_managed_plugins"]);
  });
  it("cancels package picking without invoking an installation", async () => {
    const {gateway, invoke, choosePackage} = fixture();
    await gateway.list();
    choosePackage.mockResolvedValueOnce(null);
    expect(await gateway.importPackage()).toBeNull();
    expect(invoke.mock.calls.map(call => call[0])).toEqual(["list_managed_plugins"]);
  });
  it("installs the selected source and reads the actual resulting record", async () => {
    const {gateway, invoke, rows} = fixture();
    await gateway.list();
    invoke.mockImplementation(async command => {
      if (command === "install_managed_plugin") return rows[0]?.package;
      return {revision, plugins: rows};
    });
    expect((await gateway.importPackage())?.id).toBe("notes_fixture");
    expect(invoke).toHaveBeenCalledWith("install_managed_plugin", {source: "/synthetic/manifest.json", expectedRevision: revision});
  });
  it("preserves the stable native conflict diagnostic", async () => {
    const {gateway, invoke} = fixture();
    await gateway.list();
    invoke.mockRejectedValueOnce({code: "plugin_registry_conflict", message: "请刷新后重试"});
    await expect(gateway.uninstall("notes_fixture")).rejects.toThrow("plugin_registry_conflict：请刷新后重试");
  });
});
