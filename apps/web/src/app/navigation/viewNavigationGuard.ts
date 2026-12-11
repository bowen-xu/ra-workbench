import type {WorkspacePresentation, WorkspaceView} from "../../core/contracts/workbench";
import type {PluginViewRegistry} from "../../core/runtime/plugins/viewRegistry";
import type {DeferredPluginView} from "../runtime/plugins/runtimePluginWorkbench";

/** Capture the actual registration before awaiting preservation. A reused ID
 * is a different target; Core document routes do not depend on a manager. */
export function captureViewNavigationGuard({view, presentation, registry, deferred}: {
  readonly view: WorkspaceView;
  readonly presentation: WorkspacePresentation;
  readonly registry?: Pick<PluginViewRegistry, "getSnapshot">;
  readonly deferred?: () => readonly DeferredPluginView[];
}): () => boolean {
  const coreDocument = view === "notes" && presentation === "document";
  const registration = coreDocument ? undefined : registry?.getSnapshot().find(target => target.id === view);
  if (registration) return () => registry?.getSnapshot().includes(registration) === true;
  const deferredView = coreDocument ? undefined : deferred?.().find(target => target.id === view);
  if (deferredView) {
    return () => deferred?.().some(target => target.key === deferredView.key) === true
      || registry?.getSnapshot().some(target => target.pluginId === deferredView.pluginId && target.id === deferredView.id) === true;
  }
  const coreRoute = view === "notes" || view === "plugins" || view === "settings";
  return () => coreRoute;
}
