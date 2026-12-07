import type {RegisteredPluginView} from "../../../core/runtime/plugins/viewRegistry";
import type {WorkbenchComposition} from "../../workbenchComposition";
import type {RuntimePluginStatus} from "./runtimePluginWorkbench";

/** Source roles are owned by whichever package registers the contribution. */
export type SourceRole = "reader" | "editor";

export function providesCapability(value: {readonly provides: readonly {readonly id: string; readonly version: number}[]},
  capability: {readonly id: string; readonly version: number}): boolean {
  return value.provides.some(candidate => candidate.id === capability.id && candidate.version === capability.version);
}
function roleView(views: readonly RegisteredPluginView[], statuses: readonly RuntimePluginStatus[], role: SourceRole): RegisteredPluginView | undefined {
  const owners = new Set(statuses.map(status => status.pluginId));
  return views.find(view => view.sourceRole === role && owners.has(view.pluginId));
}

export function sourceWorkspaceContribution(views: readonly RegisteredPluginView[], statuses: readonly RuntimePluginStatus[], role: SourceRole) {
  return roleView(views, statuses, role);
}

/** Assembly availability only. Resource resolution and access still use Core. */
export function sourceRoleProvider(_composition: WorkbenchComposition,
  views: readonly RegisteredPluginView[], statuses: readonly RuntimePluginStatus[],
  role: SourceRole, editorReady?: RegisteredPluginView): RegisteredPluginView | undefined {
  const registered = roleView(views, statuses, role);
  if (!registered) return undefined;
  return (role !== "editor" || registered === editorReady)
    && statuses.some(status => status.pluginId === registered.pluginId && status.state === "ready") ? registered : undefined;
}
