import {describe, expect, it, vi} from "vitest";
import {createPluginManagementGateway} from "./pluginManagementGateway";
import type {PluginMarketViewGateway} from "../features/settings/PluginMarketSettings";
import {RuntimePluginWorkbenchError} from "../../app/runtime/plugins/runtimePluginWorkbench";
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

/** Rows already started in this run; `runtime` is the App's live plugin state. */
function runningFixture(rows: ReturnType<typeof plugin>[], runtime: {readonly pluginId: string; readonly state: string; readonly error?: Error}[] = []) {
  const invoke = vi.fn(async (command: string): Promise<unknown> => command === "list_managed_plugins" ? {revision, plugins: rows} : undefined);
  const choosePackage = vi.fn(async (): Promise<string | null> => "/synthetic/manifest.json");
  const gateway = createPluginManagementGateway({coreCapabilities: [], readRuntime: () => runtime, isInitialLoadComplete: () => true}, {invoke, choosePackage});
  return {gateway, invoke, rows};
}
const started = (row: ReturnType<typeof plugin>) => ({...row, startupPackageKey: key});
const ready = (pluginId: string) => ({pluginId, state: "ready"});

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

/** A market whose `notes_fixture` 0.2.0 requires `base`, which the market lists under its own name. */
function dependencyMarket(rows = [plugin()]) {
  const digest = "c".repeat(64), other = "e".repeat(64), base = plugin("base");
  const state = {dependencies: [{id: "base", requirement: "API 1", optional: false, state: "install"}, {id: "extra", requirement: "API 1", optional: true, state: "absent"}] as unknown,
    additions: [{pluginId: "base", version: "1.0.0", sha256: digest}] as unknown, diagnostic: undefined as unknown};
  const invoke = vi.fn(async (command: string): Promise<unknown> => {
    if (command === "list_managed_plugins") return {revision, plugins: rows};
    if (command === "list_plugin_market") return {source: {kind: "directory", location: "/market"}, issues: [], plugins: [
      {id: "base", versions: [{version: "1.0.0", file: "base/1.0.0.rax", bytes: 12, sha256: digest, packageKey: "d".repeat(64), relation: "available",
        manifest: {...base.package.manifest, version: "1.0.0", displayName: "基础工具"}, dependencies: [], additions: []}]},
      {id: "notes_fixture", versions: [{version: "0.2.0", file: "notes_fixture/0.2.0.rax", bytes: 12, sha256: other, packageKey: "f".repeat(64), relation: "update",
        manifest: {...plugin().package.manifest, version: "0.2.0"}, dependencies: state.dependencies, additions: state.additions, dependencyDiagnostic: state.diagnostic}]}]};
    return undefined;
  });
  const gateway = createPluginManagementGateway({coreCapabilities: [], readRuntime: () => [], isInitialLoadComplete: () => true}, {invoke, choosePackage: async () => null});
  return {invoke, state, rows, digest, other, base, market: gateway.market! as PluginMarketViewGateway};
}

describe("plugin market adapter", () => {
  it("names each requirement as this machine resolves it, and what an installation adds", async () => {
    const {market} = dependencyMarket();
    const [base, top] = (await market.list()).plugins;
    expect(base?.versions[0]).toMatchObject({dependencies: [], additions: []});
    expect(top?.versions[0]).toMatchObject({dependencies: ["base · API 1（将安装 1.0.0）", "extra · API 1（可选，未安装）"],
      additions: [{id: "base", name: "基础工具", version: "1.0.0"}]});
    expect(top?.versions[0]?.diagnostic).toBeUndefined();
  });
  it("shows why a dependency cannot be met and offers nothing to add", async () => {
    const {market, state} = dependencyMarket();
    state.dependencies = [{id: "base", requirement: "API 1", optional: false, state: "unavailable"}];
    state.additions = [];
    state.diagnostic = {code: "plugin_dependency_missing", message: "notes_fixture 需要依赖 base（API 1），插件市场没有提供满足该要求的版本。"};
    const version = (await market.list()).plugins[1]?.versions[0];
    expect(version?.dependencies).toEqual(["base · API 1（市场未提供）"]);
    expect(version?.additions).toEqual([]);
    expect(version?.diagnostic).toContain("plugin_dependency_missing：notes_fixture 需要依赖 base（API 1）");
  });
  it("repeats the listed dependencies in the request and reports the rows they became", async () => {
    const {market, invoke, rows, digest, other, base} = dependencyMarket();
    await market.list();
    const placed = {...plugin(), package: {packageKey: "f".repeat(64), manifest: {...plugin().package.manifest, version: "0.2.0"}}};
    invoke.mockImplementation(async (command: string, args?: Record<string, unknown>) => {
      if (command === "install_market_plugin") {
        expect(args).toEqual({pluginId: "notes_fixture", version: "0.2.0", sha256: other, expectedRevision: revision,
          dependencies: [{pluginId: "base", version: "1.0.0", sha256: digest}]});
        rows.splice(0, rows.length, placed, base);
        return {packageKey: placed.package.packageKey, manifest: placed.package.manifest,
          dependencies: [{packageKey: base.package.packageKey, manifest: base.package.manifest}]};
      }
      return {revision, plugins: rows};
    });
    const change = await market.install("notes_fixture", "0.2.0");
    expect(change.plugin).toMatchObject({id: "notes_fixture", version: "0.2.0", enabled: false});
    expect(change.installed.map(row => [row.id, row.version, row.enabled])).toEqual([["base", "0.1.0", false]]);
    expect(change.enabled).toEqual([]);
    expect(invoke.mock.calls.map(call => call[0])).toContain("install_market_plugin");
  });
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
    expect((await market.install("notes_fixture", "0.2.0")).plugin.enabled).toBe(true);
    expect(invoke).toHaveBeenCalledWith("install_market_plugin", {pluginId: "notes_fixture", version: "0.2.0", sha256: digest, expectedRevision: revision});
    expect(invoke).toHaveBeenCalledWith("set_managed_plugin_enabled", {pluginId: "notes_fixture", enabled: true, expectedRevision: revision});
  });
  it("leaves a plugin that was not enabled disabled", async () => {
    const {market, invoke} = marketFixture();
    await market.list();
    expect((await market.install("notes_fixture", "0.2.0")).plugin.enabled).toBe(false);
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

/** A package under the display name a user reads. */
function named(row: ReturnType<typeof plugin>, displayName: string): ReturnType<typeof plugin> {
  return {...row, package: {packageKey: key, manifest: {...row.package.manifest, displayName}}};
}

describe("local plugin management adapter", () => {
  it("enables the installed plugins the target requires with it, in one request", async () => {
    const base = plugin("base"), middle = plugin("middle", false, [{id: "base", apiVersion: 1}]), top = plugin("top", false, [{id: "middle", apiVersion: 1}]);
    const {gateway, invoke} = fixture([base, middle, top]);
    invoke.mockImplementation(async command => {
      // Core turns on the whole set in the same registry write.
      if (command === "set_managed_plugin_enabled") for (const row of [base, middle, top]) row.enabled = true;
      return {revision, plugins: [base, middle, top]};
    });
    await gateway.list();
    const change = await gateway.setEnabled("top", true);
    expect(invoke.mock.calls.map(call => call[0])).toEqual(["list_managed_plugins", "set_managed_plugin_enabled"]);
    expect(invoke).toHaveBeenLastCalledWith("set_managed_plugin_enabled", {pluginId: "top", enabled: true, expectedRevision: revision});
    expect(change.plugin).toMatchObject({id: "top", enabled: true, runtime: "restart"});
    expect(change.plugin.diagnostic).toBeUndefined();
    expect(change.installed).toEqual([]);
    expect(change.enabled.map(row => [row.id, row.enabled, row.runtime])).toEqual([["middle", true, "restart"], ["base", true, "restart"]]);
    // Nothing was lacking, so the plugin market was not consulted.
    expect(invoke.mock.calls.map(call => call[0])).not.toContain("install_plugin_dependencies");
    // Disabling remains the plugin's own decision and reports nothing along.
    expect((await gateway.setEnabled("top", false)).enabled).toEqual([]);
  });
  it("reports the dependencies a local import brought along", async () => {
    const {gateway, invoke, rows} = fixture();
    await gateway.list();
    invoke.mockImplementation(async command => {
      if (command === "install_managed_plugin") {rows.push(plugin("base")); return rows[0]?.package;}
      return {revision, plugins: rows};
    });
    const change = await gateway.importPackage();
    expect(change?.plugin.id).toBe("notes_fixture");
    expect(change?.installed.map(row => row.id)).toEqual(["base"]);
    expect(change?.enabled).toEqual([]);
  });
  it("names a dependency that nothing offers when the plugin market cannot bring it", async () => {
    const {gateway, invoke} = fixture([named(plugin("writing", false, [{id: "archive", apiVersion: 1}]), "写作管理")]);
    await gateway.list();
    invoke.mockImplementation(async command => {
      if (command === "install_plugin_dependencies") throw {code: "plugin_dependency_missing", message: "写作管理 需要依赖 archive（API 1），插件市场没有提供满足该要求的版本。"};
      return {revision, plugins: rows};
    });
    await expect(gateway.setEnabled("writing", true)).rejects.toThrow("plugin_dependency_missing：写作管理 需要依赖 archive（API 1），插件市场没有提供满足该要求的版本。");
    expect(invoke.mock.calls.map(call => call[0])).toEqual(["list_managed_plugins", "install_plugin_dependencies"]);
    invoke.mockRejectedValueOnce({code: "plugin_market_unreachable", message: "无法连接插件市场服务，请确认服务已启动。"});
    await expect(gateway.setEnabled("writing", true)).rejects.toThrow("plugin_market_unreachable：无法连接插件市场服务，请确认服务已启动。");
  });
  it("shows which required plugins a row lacks or has disabled, through the plugins it already has", async () => {
    // `top` requires `middle`, which is installed but disabled and itself requires the `leaf` scheduled for removal.
    const top = named(plugin("top", true, [{id: "middle", apiVersion: 1}, {id: "leaf", apiVersion: 1}]), "顶层");
    const middle = named(plugin("middle", false, [{id: "leaf", apiVersion: 1}]), "中间");
    const leaf = {...plugin("leaf", true), removed: true};
    const {gateway} = fixture([leaf, top, middle]);
    const rows = await gateway.list();
    expect(rows.find(row => row.id === "top")).toMatchObject({missingDependencies: ["leaf"], disabledDependencies: ["middle"],
      dependencies: ["middle · API 1（未启用）", "leaf · API 1（已安排卸载）"], diagnostic: "plugin_dependency_missing：顶层 需要插件 中间（API 1）。中间 未启用。"});
    expect(rows.find(row => row.id === "middle")).toMatchObject({missingDependencies: ["leaf"], runtime: "disabled"});
    expect(rows.find(row => row.id === "middle")?.disabledDependencies).toBeUndefined();
    expect(rows.find(row => row.id === "leaf")).toMatchObject({pendingRemoval: true, runtime: "restart"});
    expect(rows.find(row => row.id === "leaf")?.missingDependencies).toBeUndefined();
  });
  it("turns on a disabled dependency of an enabled plugin without consulting the market", async () => {
    const middle = plugin("middle"), top = plugin("top", true, [{id: "middle", apiVersion: 1}]);
    const {gateway, invoke} = fixture([middle, top]);
    invoke.mockImplementation(async command => {
      if (command === "set_managed_plugin_enabled") middle.enabled = true;
      return {revision, plugins: [middle, top]};
    });
    expect((await gateway.list()).find(row => row.id === "top")).toMatchObject({disabledDependencies: ["middle"]});
    invoke.mockClear();
    const change = await gateway.installDependencies("top");
    expect(invoke.mock.calls.map(call => call[0])).toEqual(["set_managed_plugin_enabled"]);
    expect(change.installed).toEqual([]);
    expect(change.enabled.map(row => [row.id, row.enabled])).toEqual([["middle", true]]);
    expect(change.plugin).toMatchObject({id: "top", runtime: "restart"});
  });
  it("names an installed dependency whose API version does not fit", async () => {
    // Such a package cannot be loaded by this workbench, which reports it as missing.
    const archive = {...plugin("archive", true), package: {packageKey: key, manifest: {...plugin("archive").package.manifest, displayName: "档案管理", apiVersion: 2}}};
    const {gateway, invoke} = fixture([archive, named(plugin("writing", false, [{id: "archive", apiVersion: 1}]), "写作管理")]);
    await gateway.list();
    await expect(gateway.setEnabled("writing", true)).rejects.toThrow(
      "plugin_dependency_missing：写作管理 需要插件 档案管理（API 1）。本机的 档案管理 为 API 2，不满足该要求。");
    expect(invoke.mock.calls.map(call => call[0])).toEqual(["list_managed_plugins"]);
  });
  it("no longer reports this run's failure of a plugin once its dependency waits for the next start", async () => {
    const failed = new Error("plugin_activation_failed");
    const top = started(plugin("top", true, [{id: "middle", apiVersion: 1}]));
    // `middle` was disabled at startup and is selected for the next one.
    const rows = [started(plugin("middle", false)), top];
    rows[1] = {...plugin("middle", true)};
    const {gateway} = runningFixture([rows[1]!, top], [{pluginId: "top", state: "failed", error: failed}]);
    const [view] = (await gateway.list()).filter(row => row.id === "top");
    expect(view).toMatchObject({runtime: "restart"});
    expect(view?.diagnostic).toBeUndefined();
  });
  it("keeps this run's failure of a plugin whose dependency did not change", async () => {
    const failed = new Error("plugin_activation_failed");
    const {gateway} = runningFixture([started(plugin("middle", true)), started(plugin("top", true, [{id: "middle", apiVersion: 1}]))], [{pluginId: "top", state: "failed", error: failed}]);
    const [view] = (await gateway.list()).filter(row => row.id === "top");
    expect(view?.runtime).toBe("blocked");
    expect(view?.diagnostic).toContain("plugin_activation_failed");
  });
  it("installs what an enabling lacks from the plugin market, then enables the plugin with it", async () => {
    const middle = plugin("middle"), top = plugin("top", false, [{id: "middle", apiVersion: 1}]);
    const {gateway, invoke, rows} = fixture([top]);
    invoke.mockImplementation(async command => {
      // Core adds the missing dependency first; it starts disabled.
      if (command === "install_plugin_dependencies") {rows.push(middle); return {pluginId: "top", dependencies: [{packageKey: middle.package.packageKey, manifest: middle.package.manifest}]};}
      if (command === "set_managed_plugin_enabled") for (const row of rows) row.enabled = true;
      return {revision, plugins: rows};
    });
    expect((await gateway.list())[0]?.missingDependencies).toEqual(["middle"]);
    const change = await gateway.setEnabled("top", true);
    expect(invoke.mock.calls.map(call => call[0])).toEqual(["list_managed_plugins", "install_plugin_dependencies", "list_managed_plugins", "set_managed_plugin_enabled"]);
    expect(invoke).toHaveBeenCalledWith("install_plugin_dependencies", {pluginId: "top", expectedRevision: revision});
    expect(invoke).toHaveBeenLastCalledWith("set_managed_plugin_enabled", {pluginId: "top", enabled: true, expectedRevision: revision});
    expect(change.plugin).toMatchObject({id: "top", enabled: true, runtime: "restart"});
    expect(change.plugin.missingDependencies).toBeUndefined();
    expect(change.installed.map(row => [row.id, row.enabled, row.runtime])).toEqual([["middle", true, "restart"]]);
    expect(change.enabled).toEqual([]);
  });
  it("leaves a brought dependency disabled when the plugin then fails its own check", async () => {
    const top = plugin("top", false, [{id: "middle", apiVersion: 1}]);
    const {gateway, invoke, rows} = fixture([top]);
    invoke.mockImplementation(async command => {
      // The market's package does not decode, so it cannot be turned on with the plugin.
      if (command === "install_plugin_dependencies") {rows.push({...plugin("middle"), package: {packageKey: key, manifest: {id: "middle"}}}); return {pluginId: "top", dependencies: [{packageKey: key, manifest: {id: "middle"}}]};}
      return {revision, plugins: rows};
    });
    await gateway.list();
    await expect(gateway.setEnabled("top", true)).rejects.toThrow("plugin_dependency_missing");
    expect(invoke.mock.calls.map(call => call[0])).toEqual(["list_managed_plugins", "install_plugin_dependencies", "list_managed_plugins"]);
    expect((await gateway.list()).find(row => row.id === "middle")?.enabled).toBe(false);
  });
  it("brings what an already enabled plugin still lacks and turns it on with the plugin", async () => {
    const middle = plugin("middle"), leaf = plugin("leaf"), top = plugin("top", true, [{id: "middle", apiVersion: 1}]);
    const {gateway, invoke, rows} = fixture([leaf, top]);
    invoke.mockImplementation(async command => {
      if (command === "install_plugin_dependencies") {rows.push(middle); return {pluginId: "top", dependencies: [{packageKey: middle.package.packageKey, manifest: middle.package.manifest}]};}
      if (command === "set_managed_plugin_enabled") for (const row of rows) row.enabled = true;
      return {revision, plugins: rows};
    });
    await gateway.list();
    const change = await gateway.installDependencies("top");
    expect(invoke).toHaveBeenLastCalledWith("set_managed_plugin_enabled", {pluginId: "top", enabled: true, expectedRevision: revision});
    expect([change.installed.map(row => [row.id, row.enabled]), change.enabled.map(row => row.id)]).toEqual([[["middle", true]], []]);
    // The failure of this run is superseded: the plugin is waiting for the next start.
    expect(change.plugin).toMatchObject({runtime: "restart"});
    expect(change.plugin.diagnostic).toBeUndefined();
  });
  it("names the consumer that keeps a required provider installed and enabled", async () => {
    const {gateway} = fixture([named(plugin("archive", true), "档案管理"), named(plugin("writing", true, [{id: "archive", apiVersion: 1}]), "写作管理")]);
    await gateway.list();
    await expect(gateway.setEnabled("archive", false)).rejects.toThrow("plugin_dependency_missing：写作管理 需要插件 档案管理（API 1）。请先禁用或卸载 写作管理。");
    await expect(gateway.uninstall("archive")).rejects.toThrow("请先禁用或卸载 写作管理。");
  });
  it("uses the persisted revision, and enabling affects the next startup", async () => {
    const {gateway, invoke, rows} = fixture();
    expect((await gateway.list())[0]?.runtime).toBe("disabled");
    await gateway.setEnabled("notes_fixture", true);
    expect(invoke).toHaveBeenLastCalledWith("set_managed_plugin_enabled", {pluginId: "notes_fixture", enabled: true, expectedRevision: revision});
    rows[0] = {...plugin(), enabled: true};
    expect((await gateway.list())[0]?.runtime).toBe("restart");
  });
  it("rejects enabling a plugin when the market cannot bring its missing dependency, before any write", async () => {
    const row = plugin("notes_fixture", false, [{id: "missing", apiVersion: 1}]);
    const {gateway, invoke} = fixture([row]);
    await gateway.list();
    await expect(gateway.setEnabled("notes_fixture", true)).rejects.toThrow("plugin_management_response_invalid");
    expect(invoke.mock.calls.map(call => call[0])).toEqual(["list_managed_plugins", "install_plugin_dependencies"]);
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
    expect((await gateway.importPackage())?.plugin.id).toBe("notes_fixture");
    expect(invoke).toHaveBeenCalledWith("install_managed_plugin", {source: "/synthetic/manifest.json", expectedRevision: revision});
  });
  it("diagnoses a broken plugin on its own row without marking healthy plugins blocked", async () => {
    const consumer = started(plugin("consumer", true, [{id: "missing", apiVersion: 1}]));
    const {gateway} = runningFixture([started(plugin("notes_fixture", true)), consumer], [ready("notes_fixture")]);
    const rows = await gateway.list();
    expect(rows.map(row => [row.id, row.runtime])).toEqual([["notes_fixture", "active"], ["consumer", "blocked"]]);
    expect(rows[0]?.diagnostic).toBeUndefined();
    expect(rows[1]?.diagnostic).toContain("plugin_dependency_missing");
  });
  it("shows a Core-diagnosed package and its consumer as blocked while unrelated plugins stay active", async () => {
    const damaged = {...plugin("damaged", true), diagnostic: {code: "runtime_plugin_resource_changed", message: "已安装插件的内容身份发生变化。"}};
    const consumer = started(plugin("consumer", true, [{id: "damaged", apiVersion: 1}]));
    const {gateway} = runningFixture([damaged, consumer, started(plugin("other", true))], [ready("other")]);
    const rows = await gateway.list();
    expect(rows.map(row => [row.id, row.runtime])).toEqual([["damaged", "blocked"], ["consumer", "blocked"], ["other", "active"]]);
    expect(rows[0]?.diagnostic).toBe("runtime_plugin_resource_changed：已安装插件的内容身份发生变化。");
    expect(rows[0]?.runtime).toBe("blocked");
    expect(rows[1]?.diagnostic).toContain("plugin_dependency_missing");
    expect(rows[2]?.diagnostic).toBeUndefined();
  });
  it("shows the App's compact failure chain for a plugin that failed during this run", async () => {
    const cause = new RuntimePluginWorkbenchError("plugin_view_invalid", "sample_library", "ra-workbench://app/plugins/" + key);
    const error = new RuntimePluginWorkbenchError("plugin_activation_failed", "sample_library", "ra-workbench://app/plugins/" + key, {cause});
    const {gateway} = runningFixture([started(plugin("sample_library", true))], [{pluginId: "sample_library", state: "failed", error}]);
    const [row] = await gateway.list();
    expect(row?.runtime).toBe("blocked");
    expect(row?.diagnostic).toBe("plugin_activation_failed: sample_library ← plugin_view_invalid: sample_library");
  });
  it("lets a healthy plugin be disabled or uninstalled while another plugin is broken", async () => {
    const broken = started(plugin("broken", true, [{id: "missing", apiVersion: 1}]));
    const provider = started(plugin("provider", true));
    const {gateway, invoke} = runningFixture([provider, broken], [ready("provider")]);
    await gateway.list();
    await gateway.setEnabled("provider", false);
    expect(invoke).toHaveBeenLastCalledWith("set_managed_plugin_enabled", {pluginId: "provider", enabled: false, expectedRevision: revision});
    await gateway.uninstall("broken");
    expect(invoke).toHaveBeenLastCalledWith("uninstall_managed_plugin", {pluginId: "broken", expectedRevision: revision});
  });
  it("enables a healthy plugin while another is broken, but never enables a plugin whose provider is broken", async () => {
    const broken = started(plugin("broken", true, [{id: "absent", apiVersion: 1}]));
    const orphan = started(plugin("orphan", false, [{id: "missing", apiVersion: 1}]));
    const provider = started(plugin("provider", true));
    const consumer = started(plugin("consumer", false, [{id: "provider", apiVersion: 1}]));
    const {gateway, invoke} = runningFixture([provider, broken, orphan, consumer], [ready("provider")]);
    await gateway.list();
    await gateway.setEnabled("consumer", true);
    expect(invoke).toHaveBeenLastCalledWith("set_managed_plugin_enabled", {pluginId: "consumer", enabled: true, expectedRevision: revision});
    invoke.mockClear();
    // The market is asked for what the plugin lacks; it has nothing to offer.
    invoke.mockImplementation(async command => {
      if (command === "install_plugin_dependencies") throw {code: "plugin_dependency_missing", message: "orphan 需要依赖 missing（API 1），插件市场没有提供满足该要求的版本。"};
      return {revision, plugins: rows};
    });
    await expect(gateway.setEnabled("orphan", true)).rejects.toThrow("plugin_dependency_missing：orphan 需要依赖 missing（API 1），插件市场没有提供满足该要求的版本。");
    expect(invoke.mock.calls.map(call => call[0])).toEqual(["install_plugin_dependencies"]);
  });
  it("still rejects disabling a healthy required provider whose consumer is healthy", async () => {
    const consumer = started(plugin("consumer", true, [{id: "provider", apiVersion: 1}]));
    const {gateway, invoke} = runningFixture([started(plugin("provider", true)), consumer], [ready("provider")]);
    await gateway.list();
    await expect(gateway.setEnabled("provider", false)).rejects.toThrow("plugin_dependency_missing");
    await expect(gateway.uninstall("provider")).rejects.toThrow("plugin_dependency_missing");
    expect(invoke.mock.calls.map(call => call[0])).toEqual(["list_managed_plugins"]);
  });
  it("removes a failed required provider once its consumer is already blocked in this run", async () => {
    const provider = started(plugin("provider", true)), consumer = started(plugin("consumer", true, [{id: "provider", apiVersion: 1}]));
    const {gateway, invoke} = runningFixture([provider, consumer], [{pluginId: "provider", state: "failed"}, {pluginId: "consumer", state: "failed"}]);
    await gateway.list();
    await gateway.uninstall("provider");
    expect(invoke).toHaveBeenLastCalledWith("uninstall_managed_plugin", {pluginId: "provider", expectedRevision: revision});
  });
  it("preserves the stable native conflict diagnostic", async () => {
    const {gateway, invoke} = fixture();
    await gateway.list();
    invoke.mockRejectedValueOnce({code: "plugin_registry_conflict", message: "请刷新后重试"});
    await expect(gateway.uninstall("notes_fixture")).rejects.toThrow("plugin_registry_conflict：请刷新后重试");
  });
  it("decodes presentation metadata, markdown docs, and safe manifest resources", async () => {
    const row = {
      ...plugin("meta_fixture", true),
      updatedAt: "2026-12-11",
      sizeBytes: 2048,
      readmeMarkdown: "# Meta Fixture\n\nOverview text.",
      changelogMarkdown: "## v0.1.0\n\n- Added feature.",
    };
    (row.package.manifest as Record<string, unknown>).resources = [
      {kind: "repository", label: "GitHub", url: "https://example.com/repo"},
      {kind: "link", label: "Unsafe", url: "javascript:alert(1)"},
    ];
    const {gateway} = fixture([row]);
    const [view] = await gateway.list();
    expect(view).toMatchObject({
      id: "meta_fixture",
      updatedAt: "2026-12-11",
      sizeBytes: 2048,
      readmeMarkdown: "# Meta Fixture\n\nOverview text.",
      changelogMarkdown: "## v0.1.0\n\n- Added feature.",
      resources: [{kind: "repository", label: "GitHub", url: "https://example.com/repo"}],
    });
  });
  it("exports a plugin package via export_managed_plugin and respects save dialog cancellation", async () => {
    const rows = [plugin("export_fixture", true)];
    const invoke = vi.fn(async (command: string, args?: Record<string, unknown>): Promise<unknown> => {
      if (command === "list_managed_plugins") return {revision, plugins: rows};
      if (command === "export_managed_plugin") return {destination: args?.destination, bytes: 512};
      return undefined;
    });
    const chooseExportDestination = vi.fn()
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce("/tmp/export_fixture-0.1.0.rax");
    const gateway = createPluginManagementGateway(
      {coreCapabilities: [], readRuntime: () => [], isInitialLoadComplete: () => true},
      {invoke, choosePackage: async () => null, chooseExportDestination},
    );
    await gateway.list();
    expect(await gateway.exportPackage?.("export_fixture")).toBeNull();
    expect(await gateway.exportPackage?.("export_fixture")).toBe("/tmp/export_fixture-0.1.0.rax");
    expect(chooseExportDestination).toHaveBeenCalledWith("export_fixture-0.1.0.rax");
    expect(invoke).toHaveBeenLastCalledWith("export_managed_plugin", {
      pluginId: "export_fixture",
      destination: "/tmp/export_fixture-0.1.0.rax",
    });
  });
});
