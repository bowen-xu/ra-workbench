import {Puzzle, Settings} from "lucide-react";
import {Component, type ReactNode} from "react";
import type {PluginViewIconProps} from "@research-assistant/workbench-sdk/activation";
import type {WorkbenchComposition} from "../workbenchComposition";
import type {RegisteredPluginView} from "../../core/runtime/plugins/viewRegistry";

const ICON: PluginViewIconProps = {size: 22, strokeWidth: 1.6};

/** An icon that fails to draw must not take the navigation with it. */
class ViewIcon extends Component<{readonly view: RegisteredPluginView}, {readonly failed: boolean}> {
  override readonly state = {failed: false};
  static getDerivedStateFromError(): {readonly failed: boolean} { return {failed: true}; }
  override render(): ReactNode {
    const Icon = this.state.failed ? undefined : this.props.view.icon;
    return Icon ? <Icon {...ICON}/> : <Puzzle {...ICON}/>;
  }
}

/** Presentation order is independent of registration and activation order. */
export function workbenchNavigationItems(_composition: Pick<WorkbenchComposition, "plugins">, registered: readonly RegisteredPluginView[]) {
  const items = [
    ...registered.map(view => ({id: view.id, label: view.title, priority: view.priority ?? 0, icon: <ViewIcon key={view.key} view={view}/> as ReactNode})),
    {id: "settings" as const, label: "设置", priority: -1000, icon: <Settings {...ICON}/> as ReactNode},
  ];
  return items.sort((left, right) => right.priority - left.priority || left.id.localeCompare(right.id, "en"));
}
