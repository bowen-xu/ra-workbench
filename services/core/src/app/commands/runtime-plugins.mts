// Core management commands are the only runtime-plugin commands exposed by
// the ordinary command boundary. Domain operations arrive through the
// package-declared request_plugin_operation transport.
import * as management from "../../runtime-plugins/management/commands.mts";
import * as catalog from "../../runtime-plugins/index.mts";

export const runtimePluginManagementCommands = [
  {order: 0, name: "list_runtime_plugin_packages", guard: null, handler: catalog.listRuntimePluginPackages},
  {order: 1, name: "list_managed_plugins", guard: null, handler: management.listManagedPlugins},
  {order: 2, name: "install_managed_plugin", guard: null, handler: management.installManagedPlugin},
  {order: 3, name: "set_managed_plugin_enabled", guard: null, handler: management.setManagedPluginEnabled},
  {order: 4, name: "uninstall_managed_plugin", guard: null, handler: management.uninstallManagedPlugin},
  {order: 5, name: "export_managed_plugin", guard: null, handler: management.exportManagedPlugin},
] as const;
