import {createRoot} from "react-dom/client";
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
import "./core/styles.css";

async function bootstrap() {
  const target = document.getElementById("root");
  if (!target) throw new Error("Root element was not found");
  if (import.meta.env.DEV && !hasElectronBridge() && new URLSearchParams(location.search).get("preview") === "plugin-settings") {
    const {mountPluginSettingsPreview} = await import("./app/previews/settings/PluginSettingsPreview");
    mountPluginSettingsPreview(target);
    return;
  }
  let runtimeDisposed = false;
  let runtimePluginLoading: {dispose(): void} | undefined;
  const runtime: AppRuntime = {mode: hasElectronBridge() ? "desktop" : "browser", storage: localStorage, gateways: {}, dispose() {
    runtimeDisposed = true;
    runtimePluginLoading?.dispose();
  }};
  selectAppRuntime(runtime); composition.configureRuntime(runtime);
  // One broken package fails alone: unrelated plugins still start, and only
  // its required dependents are reported as blocked.
  const runtimePlugins = __RUNTIME_PLUGINS__ && hasElectronBridge()
    ? createRuntimePluginWorkbench({storage: getAppStorage(), isolateActivationFailures: true}) : undefined;
  addEventListener("pagehide", () => runtime.dispose(), {once: true});
  addEventListener("pageshow", event => {if (event.persisted) location.reload();});
  createRoot(target).render(<><ApplicationScrollbars/><AppRuntimeProvider runtime={runtime}>
    <StructuredResourceStartupGate runtime={runtime}><DeveloperModeProvider><ProductionWorkbenchRoot>
      <WorkbenchApp composition={composition} {...(runtimePlugins ? {runtimePlugins} : {})}/>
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
      const loading = installRuntimePluginLoading({
        loader: createRuntimePluginLoader({
          gateway: {discover: () => invoke("list_runtime_plugin_packages")},
          coreCapabilities: desktopCoreCapabilities,
          isolateFailures: true,
        }),
        isolateFailures: true,
        onLoaded: result => runtimePlugins?.activate(result),
        onDeactivate: pluginId => runtimePlugins?.deactivate(pluginId)
          ?? Promise.reject(new Error(`plugin_workbench_unavailable: ${pluginId}`)),
        retainPluginStyles: entryUrl => runtimePlugins?.retainPluginStyles(entryUrl) ?? false,
        onError: report,
      });
      runtimePluginLoading = loading;
      // Package discovery/import errors must not replace the running Core UI.
      void loading.load().catch(report).finally(() => runtimePlugins?.completeInitialLoad());
    } catch (reason) { runtimePlugins?.completeInitialLoad(); report(reason); }
  }
}
void bootstrap().catch(error => {const target = document.getElementById("root"); if (target) target.textContent = error instanceof Error ? error.message : "应用启动失败";});
