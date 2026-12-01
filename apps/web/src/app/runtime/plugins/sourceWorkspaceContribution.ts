import type {RegisteredPluginView} from "../../../core/runtime/plugins/viewRegistry";
import type {WorkbenchComposition} from "../../workbenchComposition";
import type {RuntimePluginStatus} from "./runtimePluginWorkbench";

/** Source domains are owned by whichever package declares their capability. */
export type SourceDomain = "literature" | "writing";
export const SOURCE_DOMAINS = {
  literature: {capability: {id: "literature.catalog", version: 1}, viewId: "library"},
  writing: {capability: {id: "writing.projects", version: 1}, viewId: "writing"},
} as const satisfies Readonly<Record<SourceDomain, {readonly capability: {readonly id: string; readonly version: number}; readonly viewId: string}>>;

export function providesCapability(value: {readonly provides: readonly {readonly id: string; readonly version: number}[]},
  capability: {readonly id: string; readonly version: number}): boolean {
  return value.provides.some(candidate => candidate.id === capability.id && candidate.version === capability.version);
}
function domainView(views: readonly RegisteredPluginView[], statuses: readonly RuntimePluginStatus[], domain: SourceDomain): RegisteredPluginView | undefined {
  const {capability, viewId} = SOURCE_DOMAINS[domain];
  const owners = new Set(statuses.filter(status => providesCapability(status, capability)).map(status => status.pluginId));
  return views.find(view => view.id === viewId && owners.has(view.pluginId));
}

/** The existing finite library role, admitted through its capability owner. A
 * matching route name from another package does not supply this projection. */
export function libraryWorkspaceContribution(views: readonly RegisteredPluginView[], statuses: readonly RuntimePluginStatus[]) {
  return domainView(views, statuses, "literature");
}

/** Assembly availability only. Resource resolution and access still use Core. */
export function sourceDomainProvider(_composition: WorkbenchComposition,
  views: readonly RegisteredPluginView[], statuses: readonly RuntimePluginStatus[],
  domain: SourceDomain, writingReady?: RegisteredPluginView): object | undefined {
  const registered = domainView(views, statuses, domain);
  if (!registered) return undefined;
  return (domain !== "writing" || registered === writingReady)
    && statuses.some(status => status.pluginId === registered.pluginId && status.state === "ready") ? registered : undefined;
}
