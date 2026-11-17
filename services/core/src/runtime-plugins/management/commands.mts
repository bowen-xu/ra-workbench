// Original management/commands.rs; IPC wiring and blocking-worker adapter are repaired after the whole-source pass.
import {RuntimePluginCatalog, RuntimePluginError} from '../index.mts';
import {OwnedTask} from '../native/owned-task.mts';
async function worker<T>(run: () => Promise<T>): Promise<T> {
  const task = new OwnedTask(async () => {
    try {return {Ok: await run()} as const;} catch (cause) {if (cause instanceof RuntimePluginError) return {Err: cause} as const; throw cause;}
  });
  let result;
  try {result = await task.take();} catch {throw RuntimePluginError.new('plugin_management_worker_failed', '本地插件管理任务未完成，请刷新核对安装记录。');}
  if ('Err' in result) throw result.Err; return result.Ok;
}
export const listManagedPlugins = (catalog: RuntimePluginCatalog) => worker(() => catalog.managedPlugins());
export const installManagedPlugin = (catalog: RuntimePluginCatalog, source: string, expectedRevision: string) => worker(() => catalog.installManagedPlugin(source, expectedRevision));
export const setManagedPluginEnabled = (catalog: RuntimePluginCatalog, pluginId: string, enabled: boolean, expectedRevision: string) => worker(() => catalog.setManagedPlugin(pluginId, enabled, false, expectedRevision));
export const uninstallManagedPlugin = (catalog: RuntimePluginCatalog, pluginId: string, expectedRevision: string) => worker(() => catalog.setManagedPlugin(pluginId, false, true, expectedRevision));
