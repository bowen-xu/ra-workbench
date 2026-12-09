// Source-derived finite gate algorithms from apps/desktop/src-tauri/src/core/runtime_plugins/native/package/attachments.rs, c54f796.
import type {RuntimePluginCatalog, RuntimePluginPackage} from '../../index.mts';
import {CAPABILITY_ID} from '../../literature-attachments/resources.mts';
import {NativeHostError} from '../diagnostics.mts';
import {NativeProfile} from '../profile.mts';
import {accept, hasCapability} from '../package.mts';
export async function acceptAttachments(catalog: RuntimePluginCatalog, key: string): Promise<RuntimePluginPackage> {
  const package_ = await accept(catalog, key, NativeProfile.SourceTrace);
  if (!hasCapability(package_, CAPABILITY_ID, 1)) throw NativeHostError.forProfile(NativeProfile.SourceTrace, 'plugin_host_capability_unavailable', "所选文献包未声明附件及阅读状态方法。").package(key);
  return package_;
}
