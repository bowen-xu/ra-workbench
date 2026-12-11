import {
  BookOpen, Database, FilePenLine, FileText, Folder, Globe, Layers, LayoutGrid,
  LibraryBig, MessageSquare, Network, NotebookText, PenTool, Puzzle, Settings, Shapes, Sparkles, Waypoints,
} from "lucide-react";
import {Component, type ComponentType, type ReactNode} from "react";
import type {PluginViewIconProps} from "@research-assistant/workbench-sdk/activation";
import type {WorkbenchComposition} from "../workbenchComposition";
import type {RegisteredPluginView} from "../../core/runtime/plugins/viewRegistry";
import type {DeferredPluginView} from "../runtime/plugins/runtimePluginWorkbench";

const ICON: PluginViewIconProps = {size: 22, strokeWidth: 1.6};

/** Neutral built-in icon lookup for static manifest `contributes.views[].icon`.
 * Keeps navigation instant before a lazy plugin's module is imported. */
const STATIC_VIEW_ICONS: Readonly<Record<string, ComponentType<PluginViewIconProps>>> = {
  "book-open": BookOpen,
  "database": Database,
  "file-pen-line": FilePenLine,
  "file-text": FileText,
  "folder": Folder,
  "globe": Globe,
  "layers": Layers,
  "layout-grid": LayoutGrid,
  "library-big": LibraryBig,
  "message-square": MessageSquare,
  "network": Network,
  "notebook-text": NotebookText,
  "pen-tool": PenTool,
  "puzzle": Puzzle,
  "shapes": Shapes,
  "sparkles": Sparkles,
  "waypoints": Waypoints,
};

/** An icon that fails to draw must not take the navigation with it. */
class ViewIcon extends Component<{readonly view: RegisteredPluginView}, {readonly failed: boolean}> {
  override readonly state = {failed: false};
  static getDerivedStateFromError(): {readonly failed: boolean} { return {failed: true}; }
  override render(): ReactNode {
    const Icon = this.state.failed ? undefined : this.props.view.icon;
    return Icon ? <Icon {...ICON}/> : <Puzzle {...ICON}/>;
  }
}

function DeferredViewIcon({icon}: {readonly icon?: string | undefined}): ReactNode {
  const Icon = icon ? STATIC_VIEW_ICONS[icon] : undefined;
  return Icon ? <Icon {...ICON}/> : <Puzzle {...ICON}/>;
}

/** Presentation order is independent of registration and activation order. */
export function workbenchNavigationItems(
  _composition: Pick<WorkbenchComposition, "plugins">,
  registered: readonly RegisteredPluginView[],
  deferred: readonly DeferredPluginView[] = [],
) {
  const registeredIds = new Set(registered.map(view => view.id));
  const items = [
    ...registered.map(view => ({id: view.id, label: view.title, priority: view.priority ?? 0, icon: <ViewIcon key={view.key} view={view}/> as ReactNode})),
    ...deferred.filter(view => !registeredIds.has(view.id)).map(view => ({
      id: view.id, label: view.title, priority: view.priority ?? 0, icon: <DeferredViewIcon key={view.key} icon={view.icon}/> as ReactNode,
    })),
    {id: "plugins" as const, label: "插件中心", priority: -900, icon: <Puzzle {...ICON}/> as ReactNode},
    {id: "settings" as const, label: "设置", priority: -1000, icon: <Settings {...ICON}/> as ReactNode},
  ];
  return items.sort((left, right) => right.priority - left.priority || left.id.localeCompare(right.id, "en"));
}
