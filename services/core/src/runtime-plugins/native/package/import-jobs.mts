// Original core/runtime_plugins/native/package/import_jobs.rs, Workbench c54f796.
import * as sdk from '@research-assistant/workbench-backend-sdk';
import type {RuntimePluginCatalog, RuntimePluginPackage} from '../../index.mts';
import {accept, hasCapability} from '../package.mts';
import {NativeHostError} from '../diagnostics.mts';
import {NativeProfile} from '../profile.mts';
function requireCapabilities(package_: RuntimePluginPackage, key: string, capabilities: readonly string[]): void {
  for (const capability of capabilities) if (!hasCapability(package_, capability, null)) throw NativeHostError.forProfile(NativeProfile.NoteTraceDecision,
    'plugin_host_capability_unavailable', '所选文献包未声明本次导入任务所需的领域方法。').package(key);
}
export async function acceptImportJobs(catalog: RuntimePluginCatalog, key: string): Promise<RuntimePluginPackage> {
  const package_ = await accept(catalog, key, NativeProfile.NoteTraceDecision); requireCapabilities(package_, key, [sdk.import_jobs.CAPABILITY_ID]); return package_;
}
export async function acceptBibtex(catalog: RuntimePluginCatalog, key: string): Promise<RuntimePluginPackage> {
  const package_ = await acceptImportJobs(catalog, key); requireCapabilities(package_, key, [sdk.catalog.CAPABILITY_ID, sdk.catalog_save.CAPABILITY_ID]); return package_;
}
