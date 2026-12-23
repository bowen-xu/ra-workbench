// @vitest-environment happy-dom
import {afterEach, describe, expect, it, vi} from "vitest";
import {WORKBENCH_UI_RUNTIME} from "@research-assistant/workbench-sdk";
import {createRuntimePluginLoader} from "../../../core/runtime/plugins/loader";
import {
  getCapabilityProviders, getCapabilityServiceRevision, setCapabilityActivationTrigger,
} from "../../../core/runtime/plugins/capabilityServices";
import {selectAppRuntime} from "../../../core/runtime/appRuntime";
import {createRuntimePluginWorkbench} from "./runtimePluginWorkbench";
import {installRuntimePluginLoading} from "./installRuntimePluginLoading";
import type {GlobalWindow} from "happy-dom";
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

  it("isolates independent lazy plugin activations so a hung plugin never blocks unrelated lazy views", async () => {
    const packages = [
      pkg("slow_lazy", "a", {
        contributes: {views: [{id: "slow", title: "Slow", priority: 200}]},
        activationEvents: ["onView:slow"],
      }),
      pkg("fast_lazy", "b", {
        contributes: {views: [{id: "fast", title: "Fast", priority: 180}]},
        activationEvents: ["onView:fast"],
      }),
    ];
    let releaseSlow!: () => void;
    const slowEntered = new Promise<void>(resolve => {
      // resolved when slow_lazy.activate starts
      releaseSlow = resolve;
    });
    const loader = createRuntimePluginLoader({
      gateway: {discover: async () => ({packages})},
      coreCapabilities: [],
      isolateFailures: true,
      isDeferred: () => true,
      importModule: async url => {
        if (url.includes("a".repeat(64))) {
          return {
            activate() {
              releaseSlow();
              // Never resolves; will eventually hit lifecycleTimeoutMs.
              return new Promise<void>(() => {});
            },
          };
        }
        return {
          activate(ctx: import("@research-assistant/workbench-sdk/activation").PluginActivationContext) {
            ctx.registerView({id: "fast", title: "Fast", priority: 180, render: () => null});
          },
        };
      },
    });

    selectAppRuntime({mode: "desktop", storage: localStorage, gateways: {}, dispose() {}});
    const workbench = createRuntimePluginWorkbench({
      storage: localStorage,
      lifecycleTimeoutMs: 5_000,
      isolateActivationFailures: true,
    });
    const releaseNav = workbench.attachNavigation({open: async () => undefined, prepareClose: async () => true});
    const releaseActivator = workbench.attachDeferredActivator(async pluginId => {
      const loaded = await loader.loadPlugin!(pluginId);
      await workbench.activateDeferred(loaded);
    });
    try {
      await workbench.activate(await loader.load());
      const slowActivation = workbench.ensureViewActivated("slow");
      await slowEntered;

      // While slow_lazy is hung inside activate(), fast_lazy must activate immediately.
      const started = Date.now();
      await workbench.ensureViewActivated("fast");
      expect(Date.now() - started).toBeLessThan(1_000);
      expect(workbench.getSnapshot().find(s => s.pluginId === "fast_lazy")?.state).toBe("ready");
      expect(workbench.views.getSnapshot().some(v => v.id === "fast")).toBe(true);
      expect(workbench.getDeferredViews().find(v => v.id === "slow")?.state).toBe("activating");

      // Prevent unhandled rejection when slow_lazy stays pending during cleanup.
      void slowActivation.catch(() => undefined);
    } finally {
      releaseActivator();
      releaseNav();
    }
  });

  it("retains failed deferred views with diagnostics, retries after activation or import failure, and removes only on deactivate", async () => {
    let failImport = true;
    let failActivate = true;
    const packages = [
      pkg("flaky_import", "a", {
        contributes: {views: [{id: "flaky-import", title: "Flaky Import", priority: 200}]},
        activationEvents: ["onView:flaky-import"],
      }),
      pkg("flaky_activate", "b", {
        contributes: {views: [{id: "flaky-activate", title: "Flaky Activate", priority: 190}]},
        activationEvents: ["onView:flaky-activate"],
      }),
    ];
    const loader = createRuntimePluginLoader({
      gateway: {discover: async () => ({packages})},
      coreCapabilities: [],
      isolateFailures: true,
      isDeferred: () => true,
      importModule: async url => {
        if (url.includes("a".repeat(64))) {
          if (failImport) throw new Error("network_chunk_404");
          return {
            activate(ctx: import("@research-assistant/workbench-sdk/activation").PluginActivationContext) {
              ctx.registerView({id: "flaky-import", title: "Flaky Import", priority: 200, render: () => null});
            },
          };
        }
        return {
          activate(ctx: import("@research-assistant/workbench-sdk/activation").PluginActivationContext) {
            if (failActivate) throw new Error("init_boom");
            ctx.registerView({id: "flaky-activate", title: "Flaky Activate", priority: 190, render: () => null});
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
    try {
      await workbench.activate(await loader.load());
      expect(workbench.getDeferredViews().map(v => [v.id, v.state])).toEqual([
        ["flaky-import", "pending"],
        ["flaky-activate", "pending"],
      ]);

      // 1) Import failure keeps the view routable with state === "failed" and real error details.
      await workbench.ensureViewActivated("flaky-import");
      const failedImportView = workbench.getDeferredViews().find(v => v.id === "flaky-import");
      expect(failedImportView?.state).toBe("failed");
      expect(failedImportView?.error?.code).toBe("plugin_import_failed");
      expect(failedImportView?.error?.message).toContain("network_chunk_404");
      expect(workbenchNavigationItems({plugins: []}, workbench.views.getSnapshot(), workbench.getDeferredViews())
        .some(item => item.id === "flaky-import")).toBe(true);

      // 2) Activation failure keeps the view routable with state === "failed" and real error details.
      await workbench.ensureViewActivated("flaky-activate");
      const failedActivateView = workbench.getDeferredViews().find(v => v.id === "flaky-activate");
      expect(failedActivateView?.state).toBe("failed");
      expect(failedActivateView?.error?.code).toBe("plugin_activation_failed");
      expect(failedActivateView?.error?.message).toContain("init_boom");

      // 3) Retry succeeds for both import-failed and activation-failed plugins.
      failImport = false;
      failActivate = false;
      await workbench.retryDeferredView("flaky-import");
      await workbench.retryDeferredView("flaky-activate");
      expect(workbench.getDeferredViews()).toEqual([]);
      expect(workbench.getSnapshot().find(s => s.pluginId === "flaky_import")?.state).toBe("ready");
      expect(workbench.getSnapshot().find(s => s.pluginId === "flaky_activate")?.state).toBe("ready");
      expect(workbench.views.getSnapshot().map(v => v.id).sort()).toEqual(["flaky-activate", "flaky-import"]);
    } finally {
      releaseActivator();
      await workbench.dispose();
      releaseNav();
    }
  });

  it("removes a failed deferred view only when the plugin is deactivated", async () => {
    const packages = [
      pkg("broken_lazy", "c", {
        contributes: {views: [{id: "broken", title: "Broken", priority: 180}]},
        activationEvents: ["onView:broken"],
      }),
    ];
    const loader = createRuntimePluginLoader({
      gateway: {discover: async () => ({packages})},
      coreCapabilities: [],
      isolateFailures: true,
      isDeferred: () => true,
      importModule: async () => ({
        activate() { throw new Error("broken_forever"); },
      }),
    });

    selectAppRuntime({mode: "desktop", storage: localStorage, gateways: {}, dispose() {}});
    const workbench = createRuntimePluginWorkbench({storage: localStorage, isolateActivationFailures: true});
    const releaseNav = workbench.attachNavigation({open: async () => undefined, prepareClose: async () => true});
    const releaseActivator = workbench.attachDeferredActivator(async pluginId => {
      const loaded = await loader.loadPlugin!(pluginId);
      await workbench.activateDeferred(loaded);
    });
    try {
      await workbench.activate(await loader.load());
      await workbench.ensureViewActivated("broken");
      expect(workbench.getDeferredViews().find(v => v.id === "broken")?.state).toBe("failed");

      await workbench.deactivate("broken_lazy");
      expect(workbench.getDeferredViews()).toEqual([]);
      expect(workbench.getSnapshot().find(s => s.pluginId === "broken_lazy")?.state).toBe("disabled");
    } finally {
      releaseActivator();
      await workbench.dispose();
      releaseNav();
    }
  });

  it("notifies capability subscribers when initial discovery registers deferred capability providers", async () => {
    const packages = [
      pkg("lazy_ext", "d", {
        provides: [{id: "note.editor-extensions", version: 1}],
        activationEvents: ["onCapability:note.editor-extensions"],
      }),
    ];
    const loader = createRuntimePluginLoader({
      gateway: {discover: async () => ({packages})},
      coreCapabilities: [],
      isolateFailures: true,
      isDeferred: () => true,
      importModule: async () => ({
        activate(ctx: import("@research-assistant/workbench-sdk/activation").PluginActivationContext) {
          ctx.provideCapability({
            id: "note.editor-extensions",
            version: 1,
            service: {loadExtensionPack: async () => ({packId: "lazy_ext"})},
          });
        },
      }),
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
      // Consumer mounts and queries before initial discovery completes.
      expect(getCapabilityProviders("note.editor-extensions", 1)).toEqual([]);
      const revBeforeDiscovery = getCapabilityServiceRevision();

      await workbench.activate(await loader.load());
      expect(getCapabilityServiceRevision()).toBeGreaterThan(revBeforeDiscovery);

      // Re-reading after discovery notification now triggers lazy activation.
      expect(getCapabilityProviders("note.editor-extensions", 1)).toEqual([]);
      await workbench.ensureCapabilityActivated("note.editor-extensions");
      expect(getCapabilityProviders("note.editor-extensions", 1)).toHaveLength(1);
    } finally {
      releaseCap();
      releaseActivator();
      await workbench.dispose();
      releaseNav();
    }
  });

  it("preserves an active deferred plugin's stylesheet across full rescans and cleans up after deactivation/upgrade", async () => {
    const browser = window as unknown as GlobalWindow;
    const originalInterceptor = browser.happyDOM.settings.fetch.interceptor;
    document.head.replaceChildren();
    browser.happyDOM.settings.fetch.interceptor = {
      beforeAsyncRequest: ({window: win}) => Promise.resolve(new win.Response("")),
    };
    const eagerPkg = pkg("eager_home", "a", {
      contributes: {views: [{id: "home", title: "Home", priority: 300}]},
      activationEvents: ["onView:home"],
    });
    const lazyV1 = pkg("lazy_writer", "b", {
      version: "1.0.0",
      contributes: {views: [{id: "writer", title: "Writer", priority: 200}]},
      activationEvents: ["onView:writer"],
    });
    const lazyV2 = pkg("lazy_writer", "c", {
      version: "2.0.0",
      contributes: {views: [{id: "writer", title: "Writer", priority: 200}]},
      activationEvents: ["onView:writer"],
    });
    let catalog = [eagerPkg, lazyV1];
    const loader = createRuntimePluginLoader({
      gateway: {discover: async () => ({packages: catalog})},
      coreCapabilities: [],
      isolateFailures: true,
      isDeferred: item => item.manifest.id === "lazy_writer",
      importModule: async url => {
        if (url.includes(eagerPkg.packageKey)) {
          return {
            activate(ctx: import("@research-assistant/workbench-sdk/activation").PluginActivationContext) {
              ctx.registerView({id: "home", title: "Home", priority: 300, render: () => null});
            },
          };
        }
        return {
          activate(ctx: import("@research-assistant/workbench-sdk/activation").PluginActivationContext) {
            ctx.registerView({id: "writer", title: "Writer", priority: 200, render: () => null});
          },
        };
      },
    });
    selectAppRuntime({mode: "desktop", storage: localStorage, gateways: {}, dispose() {}});
    const workbench = createRuntimePluginWorkbench({storage: localStorage, isolateActivationFailures: true});
    const releaseNav = workbench.attachNavigation({open: async () => undefined, prepareClose: async () => true});
    const onError = vi.fn();
    const loading = installRuntimePluginLoading({
      loader,
      isolateFailures: true,
      onLoaded: result => workbench.activate(result),
      onDeferredLoaded: result => workbench.activateDeferred(result),
      onDeactivate: pluginId => workbench.deactivate(pluginId),
      retainPluginStyles: entryUrl => workbench.retainPluginStyles(entryUrl),
      onError,
      target: window,
      document,
    });
    const releaseActivator = workbench.attachDeferredActivator(pluginId => loading.activatePlugin(pluginId));
    const styleHrefs = () => [...document.head.querySelectorAll<HTMLLinkElement>('link[rel="stylesheet"]')]
      .map(link => link.getAttribute("href"));
    const eagerHref = `ra-workbench://app/plugins/${eagerPkg.packageKey}/style.css`;
    const lazyV1Href = `ra-workbench://app/plugins/${lazyV1.packageKey}/style.css`;
    const lazyV2Href = `ra-workbench://app/plugins/${lazyV2.packageKey}/style.css`;
    try {
      await loading.load();
      expect(styleHrefs()).toEqual([eagerHref]);

      await workbench.ensureViewActivated("writer");
      expect(workbench.getSnapshot().find(s => s.pluginId === "lazy_writer")?.state).toBe("ready");
      expect(styleHrefs()).toEqual([eagerHref, lazyV1Href]);
      const lazyLink = document.head.querySelector<HTMLLinkElement>(`link[href="${lazyV1Href}"]`);

      // Full rescan (e.g. plugin refresh) must keep the already-active deferred plugin's <link>.
      await loading.load();
      expect(lazyLink?.isConnected).toBe(true);
      expect(styleHrefs()).toEqual([eagerHref, lazyV1Href]);
      expect(workbench.getSnapshot().find(s => s.pluginId === "lazy_writer")?.state).toBe("ready");

      // Deactivating releases v1 stylesheet; upgrading catalog to v2 and reactivating mounts only v2.
      await loading.deactivate("lazy_writer");
      expect(lazyLink?.isConnected).toBe(false);
      expect(styleHrefs()).toEqual([eagerHref]);

      catalog = [eagerPkg, lazyV2];
      await loading.load();
      expect(styleHrefs()).toEqual([eagerHref]);
      await workbench.ensureViewActivated("writer");
      expect(styleHrefs()).toEqual([eagerHref, lazyV2Href]);
      expect(onError).not.toHaveBeenCalled();
    } finally {
      releaseActivator();
      loading.dispose();
      await workbench.dispose();
      releaseNav();
      await browser.happyDOM.waitUntilComplete();
      browser.happyDOM.settings.fetch.interceptor = originalInterceptor;
      document.head.replaceChildren();
    }
  });
});
