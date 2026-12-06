// @vitest-environment happy-dom
import {afterEach, expect, it, vi} from "vitest";
import {decodePluginManifest, WORKBENCH_UI_RUNTIME} from "@research-assistant/workbench-sdk";
import type {PluginActivationContext, RuntimePluginModule} from "@research-assistant/workbench-sdk/activation";
import type {LoadedRuntimePlugin} from "./loader";
import type {AppRuntime} from "../appRuntime";
import {selectAppRuntime} from "../appRuntime";
import {createBrowserPluginCache, planEviction} from "./browserPluginCache";
import {createPluginCache, type HostPluginCache} from "./pluginCache";
import {createRuntimePluginWorkbench, type RuntimePluginWorkbench} from "../../../app/runtime/plugins/runtimePluginWorkbench";

const native = vi.hoisted(() => ({invoke: vi.fn()}));
vi.mock("../platformCore", () => ({invoke: native.invoke}));
const workbenches: RuntimePluginWorkbench[] = [];
const browser = (): AppRuntime => ({mode: "browser", storage: window.localStorage, gateways: {}, dispose() {}});
const desktop = (): AppRuntime => {const runtime: AppRuntime = {...browser(), mode: "desktop"}; selectAppRuntime(runtime); return runtime;};
afterEach(async () => {
  for (const workbench of workbenches.splice(0)) await workbench.dispose();
  native.invoke.mockReset(); selectAppRuntime(browser());
});
const key = "b".repeat(64);
function plugin(id: string, provides: readonly string[], module: RuntimePluginModule, packageKey: string | undefined = key): LoadedRuntimePlugin {
  return {...(packageKey === undefined ? {} : {packageKey}), entryUrl: `/plugins/${"a".repeat(64)}/${id}.js`, styles: [], module,
    manifest: decodePluginManifest({formatVersion: 1, id, apiVersion: 1, version: "1.0.0", entry: "entry.js", styles: [], uiRuntime: WORKBENCH_UI_RUNTIME,
      dependencies: {required: [], optional: []}, consumes: {required: [], optional: []}, provides: provides.map(value => ({id: value, version: 1}))})};
}
async function activate(...plugins: readonly LoadedRuntimePlugin[]): Promise<RuntimePluginWorkbench> {
  const workbench = createRuntimePluginWorkbench({storage: window.localStorage, lifecycleTimeoutMs: 1000}); workbenches.push(workbench);
  workbench.attachNavigation({open: async () => undefined, prepareClose: async () => true});
  await workbench.activate({plugins, bindings: [], unavailableOptional: []});
  return workbench;
}
const standalone = (packageKey: string | undefined = key): HostPluginCache => {
  let open = true;
  const cache = createPluginCache({pluginId: "example", packageKey, admit: () => {if (!open) throw Object.assign(new Error("plugin_activation_context_closed"), {code: "plugin_activation_context_closed"});}});
  return {...cache, close() {open = false; cache.close();}};
};
const picture = (bytes: number[], type = "image/webp"): Blob => new Blob([Uint8Array.from(bytes)], {type});

it("desktop stores through Core over the plugin transport, under the discovered package key", async () => {
  desktop();
  const cache = standalone();
  native.invoke.mockImplementation(async (_command: string, args: {operation: string; payload: {key: string}}) => {
    if (args.operation === "put") return {};
    if (args.operation === "remove") return {};
    return args.payload.key === "known" ? {found: true, type: "image/webp", bytes: [3, 1, 4]} : {found: false};
  });
  await cache.put("known", picture([3, 1, 4]));
  await expect(cache.get("known")).resolves.toEqual(picture([3, 1, 4]));
  await expect(cache.get("absent")).resolves.toBeUndefined();
  await cache.remove("known");
  expect(native.invoke.mock.calls).toEqual([
    ["request_plugin_operation", {packageKey: key, capability: "core.cache", operation: "put", payload: {key: "known", type: "image/webp", bytes: [3, 1, 4]}}],
    ["request_plugin_operation", {packageKey: key, capability: "core.cache", operation: "get", payload: {key: "known"}}],
    ["request_plugin_operation", {packageKey: key, capability: "core.cache", operation: "get", payload: {key: "absent"}}],
    ["request_plugin_operation", {packageKey: key, capability: "core.cache", operation: "remove", payload: {key: "known"}}],
  ]);
});

it("the same limits Core enforces are refused before any transport", async () => {
  desktop(); const cache = standalone(); native.invoke.mockResolvedValue({});
  for (const bad of ["", "k".repeat(513), "a\u0000b"])
    await expect(cache.put(bad, picture([1]))).rejects.toMatchObject({code: "plugin_cache_entry_invalid", pluginId: "example", packageKey: key});
  await expect(cache.put("k", new Blob([]))).rejects.toMatchObject({code: "plugin_cache_entry_invalid"});
  await expect(cache.put("k", new Blob([new Uint8Array(8 * 1024 * 1024 + 1)]))).rejects.toMatchObject({code: "plugin_cache_entry_invalid"});
  await expect(cache.put("k", picture([1], "t".repeat(129)))).rejects.toMatchObject({code: "plugin_cache_entry_invalid"});
  // The largest value is accepted.
  await expect(cache.put("k", new Blob([new Uint8Array(8 * 1024 * 1024)], {type: "image/webp"}))).resolves.toBeUndefined();
  expect((native.invoke.mock.calls[0] as {payload: {bytes: number[]}})[1].payload.bytes).toHaveLength(8 * 1024 * 1024);
});

it("Core failures become Errors with their code, and a malformed answer is not a miss", async () => {
  desktop(); const cache = standalone();
  native.invoke.mockRejectedValueOnce({code: "plugin_cache_entry_invalid", message: "缓存条目的大小无效。", field: "bytes"});
  await expect(cache.put("k", picture([1]))).rejects.toMatchObject({code: "plugin_cache_entry_invalid", message: "缓存条目的大小无效。", field: "bytes"});
  const runtime = Object.assign(new Error("Core plugin operation failed"), {code: "CORE_PLUGIN_OPERATION_FAILED"});
  native.invoke.mockRejectedValueOnce(runtime);
  await expect(cache.put("k", picture([1]))).rejects.toBe(runtime);
  native.invoke.mockResolvedValueOnce({found: true, type: "image/webp", bytes: [300]});
  await expect(cache.get("k")).rejects.toMatchObject({code: "plugin_cache_unavailable"});
  native.invoke.mockResolvedValueOnce("text");
  await expect(cache.get("k")).rejects.toMatchObject({code: "plugin_cache_unavailable"});
  native.invoke.mockResolvedValueOnce(new Error("broken bridge"));
  await expect(cache.get("k")).rejects.toMatchObject({code: "plugin_cache_unavailable"});
});

it("the cache ends with its instance and never follows a replaced runtime", async () => {
  desktop(); const cache = standalone(); native.invoke.mockResolvedValue({found: false});
  await expect(cache.get("k")).resolves.toBeUndefined();
  selectAppRuntime({...browser(), mode: "desktop"});
  await expect(cache.get("k")).rejects.toMatchObject({code: "plugin_cache_runtime_replaced"});
  cache.close();
  await expect(cache.get("k")).rejects.toMatchObject({code: "plugin_cache_closed", pluginId: "example", packageKey: key});
  await expect(cache.put("k", picture([1]))).rejects.toMatchObject({code: "plugin_cache_closed"});
  await expect(cache.remove("k")).rejects.toMatchObject({code: "plugin_cache_closed"});
  expect(native.invoke).toHaveBeenCalledTimes(1);
});

it("a browser or preview host keeps the same contract without Core", async () => {
  selectAppRuntime(browser());
  const cache = standalone(undefined);
  await expect(cache.get("k")).resolves.toBeUndefined();
  await cache.put("k", picture([1, 2, 3]));
  await expect(cache.get("k")).resolves.toEqual(picture([1, 2, 3]));
  // Another plugin's entry is out of reach even under the same key.
  const other = createPluginCache({pluginId: "second", packageKey: undefined, admit: () => undefined});
  await expect(other.get("k")).resolves.toBeUndefined();
  await cache.remove("k");
  await expect(cache.get("k")).resolves.toBeUndefined();
  expect(native.invoke).not.toHaveBeenCalled();
});

it("activation binds the cache to the instance; the desktop uses the package key, a preview does not call Core", async () => {
  desktop(); const contexts: PluginActivationContext[] = [];
  const module: RuntimePluginModule = {activate(context) {contexts.push(context);}};
  native.invoke.mockResolvedValue({found: false});
  await activate(plugin("any_plugin", ["example.read"], module), plugin("second_plugin", ["other.read"], module, "c".repeat(64)));
  await contexts[0]!.cache.get("k"); await contexts[1]!.cache.get("k");
  expect(native.invoke.mock.calls.map(call => (call[1] as {packageKey: string}).packageKey)).toEqual([key, "c".repeat(64)]);
  await workbenches[0]!.deactivate("any_plugin");
  // The cache ends with the instance.
  await expect(contexts[0]!.cache.get("k")).rejects.toMatchObject({code: "plugin_cache_closed", pluginId: "any_plugin", packageKey: key});
  await expect(contexts[1]!.cache.get("k")).resolves.toBeUndefined();

  selectAppRuntime(browser()); native.invoke.mockClear();
  const preview: PluginActivationContext[] = [];
  await activate(plugin("any_plugin", ["example.read"], {activate(context) {preview.push(context);}}, undefined));
  await preview[0]!.cache.put("k", picture([9]));
  await expect(preview[0]!.cache.get("k")).resolves.toEqual(picture([9]));
  expect(native.invoke).not.toHaveBeenCalled();
});

it("the browser storage drops idle entries, then the least recently used ones above the quota of a plugin", async () => {
  let now = 1_000;
  const limits = {pluginMaxBytes: 5, idleMs: 500};
  const meta = (key: string, accessedAt: number, size = 3) => ({key, accessedAt, size});
  expect(planEviction([meta("keep", now)], "keep", now, limits)).toEqual([]);
  expect(planEviction([meta("idle", 100), meta("keep", now)], "keep", now, limits)).toEqual(["idle"]);
  expect(planEviction([meta("old", 1), meta("new", 2), meta("keep", 3)], "keep", now, limits)).toEqual(["old", "new"]);
  // One entry alone is kept even above the quota, whatever its age.
  expect(planEviction([meta("huge", 1, 99)], "huge", now, limits)).toEqual([]);

  const cache = createBrowserPluginCache("example", {factory: undefined, now: () => now, limits});
  await cache.put("x", picture([1, 2])); now += 100;
  await cache.put("y", picture([3, 4])); now += 100;
  // Reading counts as use, so `x` outlives the unread `y`.
  await expect(cache.get("x")).resolves.toEqual(picture([1, 2])); now += 100;
  await cache.put("z", picture([5, 6]));
  expect(await cache.get("y")).toBeUndefined();
  expect(await cache.get("x")).toEqual(picture([1, 2]));
  expect(await cache.get("z")).toEqual(picture([5, 6]));
  // Nothing was read for longer than the idle time.
  now += 501;
  await cache.put("fresh", picture([7]));
  expect(await cache.get("x")).toBeUndefined();
  expect(await cache.get("z")).toBeUndefined();
  expect(await cache.get("fresh")).toEqual(picture([7]));
});
