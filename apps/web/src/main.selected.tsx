import {createRoot} from "react-dom/client";
import {hasPluginFrontend} from "@research-assistant/workbench-sdk";
import {hasElectronBridge, invoke} from "./core/runtime/platformCore";
import {composition} from "virtual:workbench-composition";
import {WorkbenchApp} from "./app/WorkbenchApp";
import {ProductionWorkbenchRoot} from "./app/ProductionWorkbenchRoot";
import {selectAppRuntime, type AppRuntime} from "./core/runtime/appRuntime";
import {AppRuntimeProvider} from "./core/runtime/AppRuntimeProvider";
import {StructuredResourceStartupGate} from "./core/runtime/StructuredResourceStartupGate";
import {DeveloperModeProvider} from "./core/features/settings/DeveloperMode";
import {ApplicationScrollbars} from "./core/components/scroll/ApplicationScrollbars";
import {notify} from "./core/services/notifications";
import {desktopCoreCapabilities} from "./app/coreCapabilities";
import {createRuntimePluginWorkbench} from "./app/runtime/plugins/runtimePluginWorkbench";
import {pluginFailureText} from "./core/runtime/plugins/pluginFailureText";
import {getAppStorage} from "./core/runtime/appStorage";
import {readWorkspaceState} from "./core/runtime/workspaceState";
import {setCapabilityActivationTrigger} from "./core/runtime/plugins/capabilityServices";
import {installThemeController} from "./core/runtime/themeController";
import "./core/styles/tailwind.css";
import "./core/styles.css";

function readSavedViewId(sortedPluginIds: readonly string[]): string | undefined {
  const decodeView = (value: unknown): string | undefined =>
    value && typeof value === "object" && !Array.isArray(value) && typeof (value as {view?: unknown}).view === "string"
      ? (value as {view: string}).view : undefined;
  const fallback = readWorkspaceState("location", undefined, decodeView);
  const compositionKey = `location:composition:${sortedPluginIds.join(",") || "core"}`;
  return readWorkspaceState(compositionKey, fallback, decodeView);
}

async function bootstrap() {
  const target = document.getElementById("root");
  if (!target) throw new Error("Root element was not found");
  if (import.meta.env.DEV && !hasElectronBridge()) {
    const preview = new URLSearchParams(location.search).get("preview");
    if (preview === "plugin-settings") {
      const {mountPluginSettingsPreview} = await import("./app/previews/settings/PluginSettingsPreview");
      mountPluginSettingsPreview(target);
      return;
    }
    if (preview === "ui-kit") {
      const {mountUiKitPreview} = await import("./app/previews/ui-kit/UiKitPreview");
      mountUiKitPreview(target);
      return;
    }
  }
  let runtimeDisposed = false;
  let runtimePluginLoading: {dispose(): void} | undefined;
  let releaseCapabilityTrigger: (() => void) | undefined;
  let releaseDeferredActivator: (() => void) | undefined;
  const themeController = installThemeController();
  const runtime: AppRuntime = {mode: hasElectronBridge() ? "desktop" : "browser", storage: localStorage, gateways: {}, dispose() {
    runtimeDisposed = true;
    themeController.dispose();
    releaseCapabilityTrigger?.();
    releaseDeferredActivator?.();
    runtimePluginLoading?.dispose();
  }};
  selectAppRuntime(runtime); composition.configureRuntime(runtime);
  // One broken package fails alone: unrelated plugins still start, and only
  // its required dependents are reported as blocked.
  const runtimePlugins = __RUNTIME_PLUGINS__ && hasElectronBridge()
    ? createRuntimePluginWorkbench({storage: getAppStorage(), isolateActivationFailures: true}) : undefined;
  const previewPluginManagement = import.meta.env.DEV && !hasElectronBridge()
    ? (await import("./app/previews/settings/PluginSettingsPreview")).createPluginHubPreviewGateway() : undefined;
  addEventListener("pagehide", () => runtime.dispose(), {once: true});
  addEventListener("pageshow", event => {if (event.persisted) location.reload();});
  createRoot(target).render(<><ApplicationScrollbars/><AppRuntimeProvider runtime={runtime}>
    <StructuredResourceStartupGate runtime={runtime}><DeveloperModeProvider><ProductionWorkbenchRoot>
      <WorkbenchApp composition={composition} {...(runtimePlugins ? {runtimePlugins} : {})} {...(previewPluginManagement ? {pluginManagementOverride: previewPluginManagement, pluginManagementPreview: true} : {})}/>
    </ProductionWorkbenchRoot></DeveloperModeProvider></StructuredResourceStartupGate>
  </AppRuntimeProvider></>);
  if (__RUNTIME_PLUGINS__ && hasElectronBridge()) {
    const report = (reason: unknown): void => {
      if (runtimeDisposed) return;
      // Each aggregated plugin failure keeps its own actionable report.
      if (reason instanceof AggregateError) {
        for (const item of reason.errors) report(item);
        return;
      }
      notify.error(pluginFailureText(reason));
    };
    try {
      const [{createRuntimePluginLoader}, {installRuntimePluginLoading}] = await Promise.all([
        import("./core/runtime/plugins/loader"), import("./app/runtime/plugins/installRuntimePluginLoading"),
      ]);
      if (runtimeDisposed) return;
      let cachedInitialViewKey: string | undefined;
      let cachedInitialViewId: string | undefined;
      const resolveInitialViewId = (allPackages: readonly {readonly manifest: import("@research-assistant/workbench-sdk").RuntimePluginManifest}[]): string | undefined => {
        const frontend = allPackages.filter(pkg => hasPluginFrontend(pkg.manifest));
        const sortedIds = [...new Set(frontend.map(pkg => pkg.manifest.id))].sort();
        const cacheKey = sortedIds.join(",");
        if (cachedInitialViewKey === cacheKey) return cachedInitialViewId;
        cachedInitialViewKey = cacheKey;
        const allViews = frontend.flatMap(pkg => pkg.manifest.contributes?.views ?? []);
        const saved = readSavedViewId(sortedIds);
        if (saved === "settings" || saved === "plugins" || (saved !== undefined && allViews.some(view => view.id === saved))) {
          cachedInitialViewId = saved;
          return saved;
        }
        const highest = [...allViews].sort((left, right) => (right.priority ?? 0) - (left.priority ?? 0) || left.id.localeCompare(right.id, "en"))[0];
        cachedInitialViewId = highest?.id;
        return cachedInitialViewId;
      };
      const loading = installRuntimePluginLoading({
        loader: createRuntimePluginLoader({
          gateway: {discover: () => invoke("list_runtime_plugin_packages")},
          coreCapabilities: desktopCoreCapabilities,
          isolateFailures: true,
          isDeferred: (pkg, allPackages) => {
            const events = pkg.manifest.activationEvents;
            if (!events || events.length === 0 || events.includes("*")) return false;
            const initialViewId = resolveInitialViewId(allPackages);
            if (initialViewId !== undefined && (events.includes(`onView:${initialViewId}`)
              || (pkg.manifest.contributes?.views?.some(view => view.id === initialViewId) ?? false))) {
              return false;
            }
            return true;
          },
        }),
        isolateFailures: true,
        onLoaded: result => runtimePlugins?.activate(result),
        onDeferredLoaded: result => runtimePlugins?.activateDeferred(result),
        onDeactivate: pluginId => runtimePlugins?.deactivate(pluginId)
          ?? Promise.reject(new Error(`plugin_workbench_unavailable: ${pluginId}`)),
        retainPluginStyles: entryUrl => runtimePlugins?.retainPluginStyles(entryUrl) ?? false,
        onError: report,
      });
      runtimePluginLoading = loading;
      if (runtimePlugins) {
        releaseDeferredActivator = runtimePlugins.attachDeferredActivator(pluginId => loading.activatePlugin(pluginId));
        releaseCapabilityTrigger = setCapabilityActivationTrigger(capabilityId => {
          void runtimePlugins.ensureCapabilityActivated(capabilityId);
        });
      }
      // Package discovery/import errors must not replace the running Core UI.
      void loading.load().then(result => {
        if (runtimeDisposed || !result.deferred) return;
        const onStartupFinished = result.deferred.filter(item => item.activationEvents.includes("onStartupFinished"));
        if (onStartupFinished.length === 0) return;
        window.setTimeout(() => {
          if (runtimeDisposed) return;
          for (const item of onStartupFinished) void loading.activatePlugin(item.manifest.id);
        }, 500);
      }).catch(report).finally(() => runtimePlugins?.completeInitialLoad());
    } catch (reason) { runtimePlugins?.completeInitialLoad(); report(reason); }
  }
}
void bootstrap().catch(error => {const target = document.getElementById("root"); if (target) target.textContent = error instanceof Error ? error.message : "应用启动失败";});
