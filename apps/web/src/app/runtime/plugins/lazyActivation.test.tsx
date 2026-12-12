// @vitest-environment happy-dom
import {afterEach, describe, expect, it, vi} from "vitest";
import {WORKBENCH_UI_RUNTIME} from "@research-assistant/workbench-sdk";
import {createRuntimePluginLoader} from "../../../core/runtime/plugins/loader";
import {
  getCapabilityProviders, getCapabilityServiceRevision, setCapabilityActivationTrigger,
} from "../../../core/runtime/plugins/capabilityServices";
import {selectAppRuntime} from "../../../core/runtime/appRuntime";
import {createRuntimePluginWorkbench} from "./runtimePluginWorkbench";
import {workbenchNavigationItems} from "../../navigation/workbenchNavigation";
import {createPluginManagementGateway} from "../../../core/services/pluginManagementGateway";

afterEach(() => {
  vi.useRealTimers();
  localStorage.clear();
});

function pkg(id: string, keyChar: string, extra: Record<string, unknown> = {}) {
  return {
    packageKey: keyChar.repeat(64),
    manifest: {
      formatVersion: 1,
      id,
      version: "1.0.0",
      apiVersion: 1,
      entry: "entry.js",
      styles: ["style.css"],
      uiRuntime: WORKBENCH_UI_RUNTIME,
      dependencies: {required: [], optional: []},
      provides: [],
      consumes: {required: [], optional: []},
      ...extra,
    },
  };
}

describe("VS Code-style static contributes.views and lazy activation", () => {
  it("defers non-eager plugins on initial load, promotes required dependencies, and loads deferred plugins on demand", async () => {
    const imported: string[] = [];
    const packages = [
      pkg("eager_alpha", "a", {
        dependencies: {required: [{id: "shared_dep", apiVersion: 1}], optional: []},
        contributes: {views: [{id: "alpha", title: "Alpha", icon: "library-big", priority: 300}]},
        activationEvents: ["onView:alpha"],
      }),
      pkg("shared_dep", "b", {
        activationEvents: ["onCapability:shared.base"],
      }),
      pkg("lazy_beta", "c", {
        contributes: {views: [{id: "beta", title: "Beta", icon: "shapes", priority: 180}]},
        activationEvents: ["onView:beta", "onCapability:note.embeds"],
        provides: [{id: "note.embeds", version: 1}],
      }),
    ];
    const loader = createRuntimePluginLoader({
      gateway: {discover: async () => ({packages})},
      coreCapabilities: [],
      isolateFailures: true,
      isDeferred: item => item.manifest.id !== "eager_alpha",
      importModule: async url => {
        imported.push(url);
        return {activate() {}};
      },
    });

    const initial = await loader.load();
    expect(initial.plugins.map(p => p.manifest.id)).toEqual(["shared_dep", "eager_alpha"]);
    expect(initial.deferred?.map(p => p.manifest.id)).toEqual(["lazy_beta"]);
    expect(imported).toEqual([
      `ra-workbench://app/plugins/${"b".repeat(64)}/entry.js`,
      `ra-workbench://app/plugins/${"a".repeat(64)}/entry.js`,
    ]);

    const onDemand = await loader.loadPlugin!("lazy_beta");
    expect(onDemand.plugins.map(p => p.manifest.id)).toEqual(["lazy_beta"]);
    expect(imported).toHaveLength(3);
  });

  it("renders static nav entries before activation and activates seamlessly on view or capability trigger", async () => {
    const activated: string[] = [];
    const packages = [
      pkg("eager_view", "a", {
        contributes: {views: [{id: "home", title: "首页", icon: "library-big", priority: 300}]},
        activationEvents: ["onView:home"],
      }),
      pkg("lazy_canvas", "b", {
        provides: [{id: "note.embeds", version: 1}],
        contributes: {views: [{id: "canvas", title: "画布", icon: "shapes", priority: 180}]},
        activationEvents: ["onView:canvas", "onCapability:note.embeds"],
      }),
    ];
    const loader = createRuntimePluginLoader({
      gateway: {discover: async () => ({packages})},
      coreCapabilities: [],
      isolateFailures: true,
      isDeferred: item => item.manifest.id === "lazy_canvas",
      importModule: async url => {
        if (url.includes("a".repeat(64))) {
          return {
            activate(ctx: import("@research-assistant/workbench-sdk/activation").PluginActivationContext) {
              activated.push("eager_view");
              ctx.registerView({id: "home", title: "首页", priority: 300, render: () => null});
            },
          };
        }
        return {
          activate(ctx: import("@research-assistant/workbench-sdk/activation").PluginActivationContext) {
            activated.push("lazy_canvas");
            ctx.registerView({id: "canvas", title: "画布", priority: 180, render: () => null});
            ctx.provideCapability({id: "note.embeds", version: 1, service: {render: () => "ok"}});
          },
        };
      },
    });

    selectAppRuntime({mode: "desktop", storage: localStorage, gateways: {}, dispose() {}});
    const workbench = createRuntimePluginWorkbench({storage: localStorage, isolateActivationFailures: true});
    const releaseNav = workbench.attachNavigation({open: async () => undefined, prepareClose: async () => true});
    const releaseActivator = workbench.attachDeferredActivator(async pluginId => {
      const loaded = await loader.loadPlugin!(pluginId);
      await workbench.activateDeferred(loaded);
    });
    const releaseCap = setCapabilityActivationTrigger(capId => {
      void workbench.ensureCapabilityActivated(capId);
    });
    try {
      await workbench.activate(await loader.load());
      expect(activated).toEqual(["eager_view"]);
      expect(workbench.getSnapshot().find(s => s.pluginId === "lazy_canvas")?.state).toBe("deferred");

      // Both views appear in navigation immediately with static metadata before lazy_canvas loads.
      const navBefore = workbenchNavigationItems({plugins: []}, workbench.views.getSnapshot(), workbench.getDeferredViews());
      expect(navBefore.map(item => item.id)).toEqual(["home", "canvas", "plugins", "settings"]);

      // Settings gateway treats deferred plugins as healthy "standby", not "blocked".
      const gateway = createPluginManagementGateway({
        coreCapabilities: [],
        readRuntime: workbench.getSnapshot,
        isInitialLoadComplete: workbench.isInitialLoadComplete,
      }, {
        invoke: async () => ({
          revision: "0".repeat(64),
          plugins: packages.map(item => ({
            package: item,
            enabled: true,
            removed: false,
            startupPackageKey: item.packageKey,
            origin: "installed" as const,
            diagnostic: null,
          })),
        }),
        choosePackage: async () => null,
      });
      const managed = await gateway.list();
      expect(managed.find(p => p.id === "lazy_canvas")?.runtime).toBe("standby");
      expect(managed.find(p => p.id === "lazy_canvas")?.diagnostic).toBeUndefined();

      // Reading note.embeds triggers lazy activation on demand and bumps capability revision once ready.
      const revBefore = getCapabilityServiceRevision();
      expect(getCapabilityProviders("note.embeds", 1)).toEqual([]);
      await workbench.ensureCapabilityActivated("note.embeds");
      expect(activated).toEqual(["eager_view", "lazy_canvas"]);
      expect(workbench.getSnapshot().find(s => s.pluginId === "lazy_canvas")?.state).toBe("ready");
      expect(workbench.getDeferredViews()).toEqual([]);
      expect(getCapabilityServiceRevision()).toBeGreaterThan(revBefore);
      expect(getCapabilityProviders("note.embeds", 1)).toHaveLength(1);
    } finally {
      releaseCap();
      releaseActivator();
      await workbench.dispose();
      releaseNav();
    }
  });
});
