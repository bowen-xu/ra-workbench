// Source-derived finite gate algorithms from apps/desktop/src-tauri/src/core/runtime_plugins/native/package/metadata.rs, c54f796.
import * as sdk from '@research-assistant/workbench-backend-sdk';
import * as readingEvidence from '../../reading-evidence.mts';
import type {RuntimePluginCatalog, RuntimePluginPackage} from '../../index.mts';
import {NativeHostError} from '../diagnostics.mts';
import {NativeProfile} from '../profile.mts';
import {accept, hasCapability} from '../package.mts';
export async function acceptMetadata(catalog: RuntimePluginCatalog, key: string): Promise<RuntimePluginPackage> {
  const package_ = await accept(catalog, key, NativeProfile.NoteTraceDecision);
  for (const id of [sdk.metadata.CAPABILITY_ID, sdk.catalog.CAPABILITY_ID, sdk.catalog_save.CAPABILITY_ID]) if (!hasCapability(package_, id, null)) throw NativeHostError.forProfile(NativeProfile.NoteTraceDecision, 'plugin_host_capability_unavailable', "所选文献包未声明完整的元数据准备、题录投影和保存方法。").package(key);
  return package_;
}
