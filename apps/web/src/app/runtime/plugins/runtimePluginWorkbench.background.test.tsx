// @vitest-environment happy-dom
import {expect, it, vi} from "vitest";
import {decodePluginManifest, WORKBENCH_UI_RUNTIME} from "@research-assistant/workbench-sdk";
import type {PluginActivationContext} from "@research-assistant/workbench-sdk/activation";
import {getAppRuntime, selectAppRuntime, type AppRuntime} from "../../../core/runtime/appRuntime";
import type {LoadedRuntimePlugin} from "../../../core/runtime/plugins/loader";
import {createRuntimePluginWorkbench, RuntimePluginWorkbenchError} from "./runtimePluginWorkbench";

function createBackgroundPlugin(overrides?: {activate?: LoadedRuntimePlugin["module"]["activate"]; deactivate?: LoadedRuntimePlugin["module"]["deactivate"]}): LoadedRuntimePlugin {
  const base = decodePluginManifest({formatVersion:1,id:"synthetic",version:"1.0.0",apiVersion:1,entry:"assets/index.js",
    styles:[],uiRuntime:WORKBENCH_UI_RUNTIME,dependencies:{required:[],optional:[]},provides:[{id:"sample.storage",version:1}],
    consumes:{required:[],optional:[]}});
  const manifest = {...base,formatVersion:3,data:{backgroundWork:[{name:"fetch"}]}} as LoadedRuntimePlugin["manifest"];
  return {manifest,packageKey:"a".repeat(64),entryUrl:"/synthetic.js",styles:[],module:{
    activate: overrides?.activate ?? (() => undefined),
    ...(overrides?.deactivate ? {deactivate: overrides.deactivate} : {}),
  }};
}

it("holds the plugin view and defers its cleanup until accepted background work settles", async () => {
  const original = getAppRuntime();
  const gate = Promise.withResolvers<void>();
  const invoke = vi.fn(async (command: string) => {
    if (command === "close_plugin_background_work") await gate.promise;
    if (command === "start_plugin_background_work") return {workId:"ticket"};
    return null;
  });
  selectAppRuntime({mode:"preview", nativeAgentPreview:{} as NonNullable<AppRuntime["nativeAgentPreview"]>, invoke,
    storage:localStorage, gateways:{}, dispose() {}});
  try {
    let context: PluginActivationContext | undefined;
    const deactivate = vi.fn(), cleanup = vi.fn();
    const plugin = createBackgroundPlugin({
      activate(value) {
        context = value; value.registerView({id:"synthetic",title:"Synthetic",render:() => null}); value.onDispose(cleanup);
      },
      deactivate,
    });
    const workbench = createRuntimePluginWorkbench({storage:localStorage,lifecycleTimeoutMs:1000});
    workbench.attachNavigation({open:async () => undefined,prepareClose:async () => true});
    await workbench.activate({plugins:[plugin],bindings:[],unavailableOptional:[]});
    expect(invoke).toHaveBeenCalledWith("open_plugin_background_work",expect.anything());
    expect(context!.transport).not.toHaveProperty("openBackgroundWork");
    expect(context!.transport).not.toHaveProperty("closeBackgroundWork");
    expect(await context!.transport.startBackground!({capability:"sample.storage",name:"fetch",requestId:"one",input:{}})).toEqual({workId:"ticket"});
    const stop = workbench.deactivate("synthetic");
    await vi.waitFor(() => expect(invoke).toHaveBeenCalledWith("close_plugin_background_work",expect.anything()));
    expect(workbench.views.getSnapshot()).toHaveLength(1);
    expect(deactivate).not.toHaveBeenCalled(); expect(cleanup).not.toHaveBeenCalled();
    await expect(context!.transport.startBackground!({capability:"sample.storage",name:"fetch",requestId:"late",input:{}}))
      .rejects.toMatchObject({code:"plugin_transport_closed"});
    gate.resolve(); await stop;
    expect(deactivate).toHaveBeenCalledOnce(); expect(cleanup).toHaveBeenCalledOnce();
    expect(workbench.views.getSnapshot()).toHaveLength(0);
    await workbench.activate({plugins:[plugin],bindings:[],unavailableOptional:[]});
    expect(invoke.mock.calls.filter(([command]) => command === "open_plugin_background_work")).toHaveLength(2);
    await workbench.dispose();
  } finally {gate.resolve(); selectAppRuntime(original);}
});

it("does not call close_plugin_background_work or retain the instance when open_plugin_background_work fails", async () => {
  const original = getAppRuntime();
  let failOpen = true;
  const openError = Object.assign(new Error("plugin_background_instance_stale: 插件后台实例已关闭或尚未完成关闭。"), {code: "plugin_background_instance_stale"});
  const invoke = vi.fn(async (command: string) => {
    if (command === "open_plugin_background_work" && failOpen) throw openError;
    if (command === "close_plugin_background_work") {
      throw Object.assign(new Error("plugin_background_instance_stale: 插件后台实例已变化。"), {code: "plugin_background_instance_stale"});
    }
    return null;
  });
  selectAppRuntime({mode:"preview", nativeAgentPreview:{} as NonNullable<AppRuntime["nativeAgentPreview"]>, invoke,
    storage:localStorage, gateways:{}, dispose() {}});
  try {
    const activate = vi.fn();
    const plugin = createBackgroundPlugin({activate});
    const workbench = createRuntimePluginWorkbench({storage:localStorage,lifecycleTimeoutMs:1000});
    workbench.attachNavigation({open:async () => undefined,prepareClose:async () => true});

    let thrown: unknown;
    try {
      await workbench.activate({plugins:[plugin],bindings:[],unavailableOptional:[]});
    } catch (cause) {
      thrown = cause;
    }
    expect(thrown).toBeInstanceOf(RuntimePluginWorkbenchError);
    expect((thrown as RuntimePluginWorkbenchError).code).toBe("plugin_activation_failed");
    expect((thrown as RuntimePluginWorkbenchError).cause).toBe(openError);
    expect(activate).not.toHaveBeenCalled();
    expect(invoke).not.toHaveBeenCalledWith("close_plugin_background_work", expect.anything());

    // Because open failed without a cleanup fault, the instance is not retained and can be cleanly retried.
    failOpen = false;
    await workbench.activate({plugins:[plugin],bindings:[],unavailableOptional:[]});
    expect(activate).toHaveBeenCalledOnce();
    expect(workbench.getSnapshot().find(item => item.pluginId === "synthetic")?.state).toBe("ready");
    await workbench.dispose().catch(() => undefined);
  } finally {selectAppRuntime(original);}
});

it("still closes an opened background instance when module.activate fails and preserves genuine cleanup failures", async () => {
  const original = getAppRuntime();
  let failClose = false;
  const closeError = new Error("close_failed_genuinely");
  const invoke = vi.fn(async (command: string) => {
    if (command === "close_plugin_background_work" && failClose) throw closeError;
    return null;
  });
  selectAppRuntime({mode:"preview", nativeAgentPreview:{} as NonNullable<AppRuntime["nativeAgentPreview"]>, invoke,
    storage:localStorage, gateways:{}, dispose() {}});
  try {
    const activateError = new Error("module_activate_boom");
    const plugin = createBackgroundPlugin({activate() {throw activateError;}});
    const workbench = createRuntimePluginWorkbench({storage:localStorage,lifecycleTimeoutMs:1000});
    workbench.attachNavigation({open:async () => undefined,prepareClose:async () => true});

    // When close succeeds after module.activate fails, report plugin_activation_failed and release the opened owner.
    await expect(workbench.activate({plugins:[plugin],bindings:[],unavailableOptional:[]}))
      .rejects.toMatchObject({code: "plugin_activation_failed", cause: activateError});
    expect(invoke.mock.calls.filter(([command]) => command === "close_plugin_background_work")).toHaveLength(1);

    // When close genuinely fails after open succeeded, surface plugin_activation_cleanup_failed with both causes.
    failClose = true;
    let cleanupThrown: unknown;
    try {
      await workbench.activate({plugins:[plugin],bindings:[],unavailableOptional:[]});
    } catch (cause) {
      cleanupThrown = cause;
    }
    expect(cleanupThrown).toBeInstanceOf(RuntimePluginWorkbenchError);
    expect((cleanupThrown as RuntimePluginWorkbenchError).code).toBe("plugin_activation_cleanup_failed");
    expect((cleanupThrown as RuntimePluginWorkbenchError).cause).toBeInstanceOf(AggregateError);
    expect(((cleanupThrown as RuntimePluginWorkbenchError).cause as AggregateError).errors).toEqual([activateError, closeError]);
    await workbench.dispose().catch(() => undefined);
  } finally {selectAppRuntime(original);}
});
