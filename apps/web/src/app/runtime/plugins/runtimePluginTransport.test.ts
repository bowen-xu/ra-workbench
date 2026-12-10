// @vitest-environment happy-dom
import {afterEach, expect, it, vi} from "vitest";
import {decodePluginManifest, WORKBENCH_UI_RUNTIME} from "@research-assistant/workbench-sdk";
import type {PluginActivationContext, RuntimePluginModule} from "@research-assistant/workbench-sdk/activation";
import type {LoadedRuntimePlugin} from "../../../core/runtime/plugins/loader";
import type {AppRuntime} from "../../../core/runtime/appRuntime";
import {selectAppRuntime} from "../../../core/runtime/appRuntime";
import {getCapabilityService} from "../../../core/runtime/plugins/capabilityServices";
import {getOptionalCapability} from "../../../core/public/domainCapabilities";
import {resolveHostPort} from "../../../core/public/hostPorts";
import {createRuntimePluginWorkbench, type RuntimePluginWorkbench} from "./runtimePluginWorkbench";

const native = vi.hoisted(() => ({invoke: vi.fn(), invokeExact: vi.fn()}));
vi.mock("../../../core/runtime/platformCore", () => ({invoke: native.invoke, invokeExact: native.invokeExact}));
const workbenches: RuntimePluginWorkbench[] = [];
const browser = (): AppRuntime => ({mode: "browser", storage: window.localStorage, gateways: {}, dispose() {}});
const desktop = (): AppRuntime => {const runtime: AppRuntime = {...browser(), mode: "desktop"}; selectAppRuntime(runtime); return runtime;};
afterEach(async () => {
  for (const workbench of workbenches.splice(0)) await workbench.dispose();
  native.invoke.mockReset(); native.invokeExact.mockReset(); selectAppRuntime(browser());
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

it("sends one Core command with the discovered key, whatever the plugin id", async () => {
  desktop(); const contexts: PluginActivationContext[] = [];
  const module: RuntimePluginModule = {activate(value) {contexts.push(value);}};
  await activate(plugin("any_plugin", ["example.read"], module), plugin("second_plugin", ["other.read"], module, "c".repeat(64)));
  native.invoke.mockResolvedValue("ok");
  await expect(contexts[0]!.transport.request({capability: "example.read", operation: "list", payload: {query: "a"}})).resolves.toBe("ok");
  await contexts[1]!.transport.request({capability: "other.read", operation: "list"});
  expect(native.invoke.mock.calls).toEqual([
    ["request_plugin_operation", {packageKey: key, capability: "example.read", operation: "list", payload: {query: "a"}}],
    ["request_plugin_operation", {packageKey: "c".repeat(64), capability: "other.read", operation: "list", payload: {}}],
  ]);
  // One plugin cannot use the capability of another.
  await expect(contexts[0]!.transport.request({capability: "other.read", operation: "list"})).rejects.toMatchObject({code: "plugin_capability_unavailable", pluginId: "any_plugin", capability: "other.read"});
  for (const payload of [{packageKey: "d".repeat(64)}, [], null, "text"])
    await expect(contexts[0]!.transport.request({capability: "example.read", operation: "list", payload: payload as never})).rejects.toMatchObject({code: "plugin_transport_payload_invalid"});
  expect(native.invoke).toHaveBeenCalledTimes(2);
});

it("routes opted-in exact requests with the same identity and capability checks", async () => {
  desktop(); let context!: PluginActivationContext;
  await activate(plugin("any_plugin", ["example.read"], {activate(value) {context = value;}}));
  native.invokeExact.mockResolvedValueOnce({large: 9007199254740993n, zero: -0});
  const request = context.transport.requestExact!;
  await expect(request({capability: "example.read", operation: "list", payload: {large: 9007199254740993n, zero: -0}, requestId: "read-1"}))
    .resolves.toEqual({large: 9007199254740993n, zero: -0});
  expect(native.invokeExact).toHaveBeenCalledExactlyOnceWith("request_plugin_operation", {
    packageKey: key, capability: "example.read", operation: "list", payload: {large: 9007199254740993n, zero: -0},
    requestId: "read-1", valueFormat: "exact-json",
  });
  await expect(request({capability: "other.read", operation: "list"})).rejects.toMatchObject({code: "plugin_capability_unavailable"});
  await expect(request({capability: "example.read", operation: "list", payload: {packageKey: "other"}})).rejects.toMatchObject({code: "plugin_transport_payload_invalid"});
  expect(native.invokeExact).toHaveBeenCalledOnce(); expect(native.invoke).not.toHaveBeenCalled();
});

it("does not send exact requests to preview or a replaced runtime", async () => {
  const preview = {...browser(), mode: "preview" as const, nativeAgentPreview: {} as NonNullable<AppRuntime["nativeAgentPreview"]>, invoke: vi.fn()};
  selectAppRuntime(preview); let context!: PluginActivationContext;
  await activate(plugin("example", ["example.read"], {activate(value) {context = value;}}));
  await expect(context.transport.requestExact!({capability: "example.read", operation: "list"})).rejects.toMatchObject({code: "plugin_transport_unavailable"});
  expect(preview.invoke).not.toHaveBeenCalled();
  desktop();
  await expect(context.transport.requestExact!({capability: "example.read", operation: "list"})).rejects.toMatchObject({code: "plugin_transport_runtime_replaced"});
  expect(native.invokeExact).not.toHaveBeenCalled();
});

it("drops only the exact caller observation on cancellation and refuses requests after close", async () => {
  desktop(); let context!: PluginActivationContext, finish!: (value: unknown) => void;
  const workbench = await activate(plugin("example", ["example.read"], {activate(value) {context = value;}}));
  native.invokeExact.mockReturnValueOnce(new Promise(resolve => {finish = resolve;}));
  const controller = new AbortController();
  const pending = context.transport.requestExact!({capability: "example.read", operation: "save", requestId: "r", signal: controller.signal});
  controller.abort(); await expect(pending).rejects.toMatchObject({code: "plugin_transport_aborted"});
  finish({revision: 9007199254740993n});
  await expect(context.transport.requestExact!({capability: "example.read", operation: "save", signal: controller.signal})).rejects.toMatchObject({code: "plugin_transport_aborted"});
  await workbench.deactivate("example");
  await expect(context.transport.requestExact!({capability: "example.read", operation: "save"})).rejects.toMatchObject({code: "plugin_transport_closed"});
  expect(native.invokeExact).toHaveBeenCalledOnce();
});

it("passes domain failures through unchanged", async () => {
  desktop(); let context!: PluginActivationContext;
  await activate(plugin("example", ["example.read"], {activate(value) {context = value;}}));
  const failure = {code: "domain_conflict", message: "已更新", requestId: "r1", currentRevision: 3};
  native.invoke.mockRejectedValueOnce(failure);
  await expect(context.transport.request({capability: "example.read", operation: "save"})).rejects.toBe(failure);
});

it("stays open for saves while closing, then ends; a prepared settlement is sent once", async () => {
  desktop(); let context!: PluginActivationContext; const closed = vi.fn(), order: string[] = [];
  native.invoke.mockImplementation(async (_command: string, args: {operation: string}) => {order.push(args.operation); return args.operation;});
  const workbench = await activate(plugin("example", ["example.read"], {activate(value) {
    context = value; value.transport.onClose(closed);
    value.onDispose(async () => {
      expect(value.transport.isActive()).toBe(false);
      await value.transport.request({capability: "example.read", operation: "save-on-close"});
    });
  }}));
  expect(context.transport.isActive()).toBe(true);
  // A settlement reserved for a declared write carries its request id; an
  // invalid id is refused now, while the plugin can still report it.
  const settlement = context.transport.prepareSettlement({capability: "example.read", operation: "reject", requestId: "reject-1"});
  const released = context.transport.prepareSettlement({capability: "example.read", operation: "released"}); released.release();
  expect(() => context.transport.prepareSettlement({capability: "other", operation: "x"})).toThrow("plugin_capability_unavailable");
  expect(() => context.transport.prepareSettlement({capability: "example.read", operation: "bad", requestId: ""})).toThrow("plugin_transport_payload_invalid");
  expect(() => context.transport.prepareSettlement({capability: "example.read", operation: "bad", requestId: "r".repeat(129)})).toThrow("plugin_transport_payload_invalid");
  await workbench.deactivate("example");
  expect(closed).toHaveBeenCalledOnce(); expect(order).toEqual(["save-on-close"]);
  await expect(context.transport.request({capability: "example.read", operation: "later"})).rejects.toMatchObject({code: "plugin_transport_closed"});
  expect(() => context.transport.prepareSettlement({capability: "example.read", operation: "later"})).toThrow("plugin_transport_closed");
  await expect(settlement.settle({id: "candidate"})).resolves.toBe("reject");
  await expect(settlement.settle({id: "candidate"})).rejects.toMatchObject({code: "plugin_transport_closed"});
  await expect(released.settle()).rejects.toMatchObject({code: "plugin_transport_closed"});
  expect(order).toEqual(["save-on-close", "reject"]);
  expect(native.invoke).toHaveBeenLastCalledWith("request_plugin_operation", {packageKey: key, capability: "example.read", operation: "reject", payload: {id: "candidate"}, requestId: "reject-1"});
  const late = vi.fn(); context.transport.onClose(late); expect(late).toHaveBeenCalledOnce();
});

it("cancellation drops the observation only, and a replaced runtime is never written to", async () => {
  desktop(); let context!: PluginActivationContext, finish!: (value: string) => void;
  await activate(plugin("example", ["example.read"], {activate(value) {context = value;}}));
  native.invoke.mockReturnValueOnce(new Promise(resolve => {finish = resolve;}));
  const controller = new AbortController();
  const pending = context.transport.request({capability: "example.read", operation: "save", signal: controller.signal});
  controller.abort();
  await expect(pending).rejects.toMatchObject({code: "plugin_transport_aborted", operation: "save"});
  finish("accepted");
  await expect(context.transport.request({capability: "example.read", operation: "save", signal: controller.signal})).rejects.toMatchObject({code: "plugin_transport_aborted"});
  expect(native.invoke).toHaveBeenCalledOnce();
  const settlement = context.transport.prepareSettlement({capability: "example.read", operation: "reject"});
  desktop();
  await expect(context.transport.request({capability: "example.read", operation: "save"})).rejects.toMatchObject({code: "plugin_transport_runtime_replaced"});
  await expect(settlement.settle()).rejects.toMatchObject({code: "plugin_transport_runtime_replaced"});
  expect(native.invoke).toHaveBeenCalledOnce();
});

it("activates without a package or host, reporting data access as unavailable", async () => {
  for (const [runtime, packageKey] of [[browser(), key], [{...browser(), mode: "preview" as const}, key], [{...browser(), mode: "desktop" as const}, undefined]] as const) {
    selectAppRuntime(runtime); let context!: PluginActivationContext;
    const loaded = plugin("example", ["example.read"], {activate(value) {context = value;}}); const {packageKey: _key, ...rest} = loaded;
    const workbench = await activate(packageKey === undefined ? rest : loaded);
    expect(workbench.getSnapshot()[0]?.state).toBe("ready");
    await expect(context.transport.request({capability: "example.read", operation: "list"})).rejects.toMatchObject({code: "plugin_transport_unavailable"});
  }
  expect(native.invoke).not.toHaveBeenCalled();
});

it("offers declared capabilities only while their provider is ready and never rebinds a captured member", async () => {
  desktop(); const contexts: PluginActivationContext[] = [], get = vi.fn(async (id: string) => ({id}));
  const module: RuntimePluginModule = {activate(value) {
    contexts.push(value); value.provideCapability({id: "source.citations", version: 1, service: {get, secret: "not callable"}});
    expect(getOptionalCapability<{get(id: string): Promise<{id: string}>}>("source.citations", 1)).toBeUndefined();
  }};
  const provider = plugin("renamed-library", ["source.citations"], module);
  const workbench = await activate(provider);
  const selected = getOptionalCapability<{get(id: string): Promise<{id: string}>}>("source.citations", 1)!;
  expect(Object.keys(selected)).toEqual(["get"]);
  await expect(selected.get("source")).resolves.toEqual({id: "source"});
  await workbench.deactivate("renamed-library");
  expect(getOptionalCapability<{get(id: string): Promise<{id: string}>}>("source.citations", 1)).toBeUndefined();
  await expect(selected.get("later")).rejects.toMatchObject({code: "plugin_capability_ended", capability: "source.citations", pluginId: "renamed-library", packageKey: key});
  await workbench.activate({plugins: [provider], bindings: [], unavailableOptional: []});
  expect(getOptionalCapability<{get(id: string): Promise<{id: string}>}>("source.citations", 1)).not.toBe(selected);
  await expect(selected.get("later")).rejects.toMatchObject({code: "plugin_capability_ended"});
  expect(() => contexts[0]!.provideCapability({id: "source.citations", version: 1, service: {get}})).toThrow("plugin_activation_context_closed");
  expect(get).toHaveBeenCalledOnce();
  desktop(); expect(getCapabilityService("source.citations", 1)).toBeUndefined();
});

it("rejects undeclared, empty and duplicate capability services and rolls the activation back", async () => {
  desktop();
  for (const contribution of [{id: "other.service", version: 1, service: {run() {}}}, {id: "example.service", version: 2, service: {run() {}}}, {id: "example.service", version: 1, service: {}}])
    await expect(activate(plugin("example", ["example.service"], {activate(value) {value.provideCapability(contribution);}}))).rejects.toMatchObject({code: "plugin_activation_failed"});
  await activate(plugin("first", ["example.service"], {activate(value) {value.provideCapability({id: "example.service", version: 1, service: {run() {}}});}}));
  await expect(activate(plugin("second", ["example.service"], {activate(value) {value.provideCapability({id: "example.service", version: 1, service: {run() {}}});}})))
    .rejects.toMatchObject({code: "plugin_activation_failed", cause: expect.objectContaining({code: "plugin_capability_conflict"})});
});

it("resolves application ports by id without exposing Core gateways", () => {
  const fallback = {read: () => "browser"}, port = {read: () => "selected"};
  selectAppRuntime(browser()); expect(resolveHostPort("example.port", fallback)).toBe(fallback);
  selectAppRuntime({...browser(), mode: "preview", hostPorts: {"example.port": port}}); expect(resolveHostPort("example.port", fallback)).toBe(port);
  expect(() => resolveHostPort("missing", fallback)).toThrow("预览未覆盖业务网关：missing");
  selectAppRuntime({...browser(), mode: "desktop", gateways: {getNotesGateway: {} as never}});
  for (const id of ["missing", "getNotesGateway", "gateways"]) expect(() => resolveHostPort(id, fallback)).toThrow(expect.objectContaining({code: "host_port_unavailable", portId: id}));
});
