// @vitest-environment happy-dom
import {expect, it, vi} from "vitest";
import {decodePluginManifest, WORKBENCH_UI_RUNTIME} from "@research-assistant/workbench-sdk";
import type {PluginActivationContext} from "@research-assistant/workbench-sdk/activation";
import {getAppRuntime, selectAppRuntime, type AppRuntime} from "../../../core/runtime/appRuntime";
import type {LoadedRuntimePlugin} from "../../../core/runtime/plugins/loader";
import {createRuntimePluginWorkbench} from "./runtimePluginWorkbench";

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
    const base = decodePluginManifest({formatVersion:1,id:"synthetic",version:"1.0.0",apiVersion:1,entry:"assets/index.js",
      styles:[],uiRuntime:WORKBENCH_UI_RUNTIME,dependencies:{required:[],optional:[]},provides:[{id:"sample.storage",version:1}],
      consumes:{required:[],optional:[]}});
    const manifest = {...base,formatVersion:3,data:{backgroundWork:[{name:"fetch"}]}} as LoadedRuntimePlugin["manifest"];
    const plugin: LoadedRuntimePlugin = {manifest,packageKey:"a".repeat(64),entryUrl:"/synthetic.js",styles:[],module:{activate(value) {
      context = value; value.registerView({id:"synthetic",title:"Synthetic",render:() => null}); value.onDispose(cleanup);
    },deactivate}};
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
