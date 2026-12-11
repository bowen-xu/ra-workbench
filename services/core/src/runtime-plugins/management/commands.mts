// Original management/commands.rs; IPC wiring and blocking-worker adapter are repaired after the whole-source pass.
import {RuntimePluginCatalog, RuntimePluginError} from '../index.mts';
import * as install from './install.mts';
import {installMissingDependencies} from '../market/index.mts';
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
/** A local import also brings the required dependencies the market has. Not
 * finding them never rejects the import; the package itself is installed. */
export const installManagedPlugin = (catalog: RuntimePluginCatalog, source: string, expectedRevision: string) => worker(async () => {
  const installed = await catalog.installManagedPlugin(source, expectedRevision), id = install.identity(installed);
  try {await installMissingDependencies(catalog, id);}
  catch (cause) {
    const failure = cause as RuntimePluginError;
    console.error(`已安装插件 ${id} 的依赖未能自动安装 [${failure.code ?? 'runtime_plugin_unavailable'}]：${failure.message ?? String(cause)}`);
  }
  return installed;
});
/** Enabling brings the installed plugins the target cannot start without. */
export const setManagedPluginEnabled = (catalog: RuntimePluginCatalog, pluginId: string, enabled: boolean, expectedRevision: string) => worker(() => enabled
  ? catalog.enableManagedPlugin(pluginId, expectedRevision) : catalog.setManagedPlugin(pluginId, false, false, expectedRevision));
export const uninstallManagedPlugin = (catalog: RuntimePluginCatalog, pluginId: string, expectedRevision: string) => worker(() => catalog.setManagedPlugin(pluginId, false, true, expectedRevision));
export const exportManagedPlugin = (catalog: RuntimePluginCatalog, pluginId: string, destination: string) => worker(() => catalog.exportManagedPlugin(pluginId, destination));
