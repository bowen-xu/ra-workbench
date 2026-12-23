import {useEffect, useState} from "react";
import {WorkbenchApp} from "../WorkbenchApp";
import {assembleWorkbench} from "../workbenchComposition";
import {createRuntimePluginWorkbench, type RuntimePluginWorkbench} from "../runtime/plugins/runtimePluginWorkbench";
import {getAppRuntime, selectAppRuntime} from "../../core/runtime/appRuntime";
import {getAppStorage} from "../../core/runtime/appStorage";
import {getActiveThemeController, installThemeController} from "../../core/runtime/themeController";
import {notify} from "../../core/services/notifications";
import type {WorkspaceLocation} from "../../core/contracts/workbench";
import type {RuntimePluginLoadResult} from "../../core/runtime/plugins/loader";
import {createPreviewAgentGateways, type PreviewAgentGatewaysHandle} from "./agent/createPreviewAgentGateways";

const composition = assembleWorkbench();

export interface PreviewWorkbenchProps {
  readonly loadPlugins: () => Promise<RuntimePluginLoadResult>;
  readonly initialChatOpen?: boolean;
  readonly initialLocation?: WorkspaceLocation;
}

/** Use the production Workbench and activation lifecycle with a caller-owned catalog. */
export function PreviewWorkbench({loadPlugins, ...props}: PreviewWorkbenchProps) {
  const [workbench, setWorkbench] = useState<RuntimePluginWorkbench>();
  useEffect(() => {
    const ownedTheme = getActiveThemeController() === undefined ? installThemeController() : undefined;
    const priorRuntime = getAppRuntime();
    let previewAgent: PreviewAgentGatewaysHandle | undefined;
    if (priorRuntime.mode !== "desktop") {
      previewAgent = createPreviewAgentGateways();
      selectAppRuntime({
        ...priorRuntime,
        gateways: {
          ...previewAgent.gateways,
          ...priorRuntime.gateways,
        },
      });
    }
    const current = createRuntimePluginWorkbench({storage: getAppStorage()});
    let active = true;
    setWorkbench(current);
    void loadPlugins().then(result => active ? current.activate(result) : undefined)
      .catch((reason: unknown) => {
        console.error("[PreviewWorkbench] loadPlugins failed:", reason);
        if (active) notify.error(reason instanceof Error ? reason.message : String(reason));
      })
      .finally(current.completeInitialLoad);
    return () => {
      active = false;
      ownedTheme?.dispose();
      void current.dispose().catch((reason: unknown) => notify.error(reason instanceof Error ? reason.message : String(reason)));
      if (previewAgent) {
        previewAgent.dispose();
        selectAppRuntime(priorRuntime);
      }
    };
  }, [loadPlugins]);
  return workbench ? <WorkbenchApp composition={composition} runtimePlugins={workbench} {...props}/> : null;
}
