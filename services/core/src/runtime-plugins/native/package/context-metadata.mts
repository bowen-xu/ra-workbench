// Source-derived finite gate algorithms from apps/desktop/src-tauri/src/core/runtime_plugins/native/package/context_metadata.rs, c54f796.
import * as sdk from '@research-assistant/workbench-backend-sdk';
import * as readingEvidence from '../../reading-evidence.mts';
import type {RuntimePluginCatalog, RuntimePluginPackage} from '../../index.mts';
import {NativeHostError} from '../diagnostics.mts';
import {NativeProfile} from '../profile.mts';
import {accept, hasCapability} from '../package.mts';
export async function acceptContextMetadata(catalog: RuntimePluginCatalog, key: string): Promise<RuntimePluginPackage> {
  const package_ = await accept(catalog, key, NativeProfile.NoteTraceDecision);
  for (const id of [sdk.context_metadata.CAPABILITY_ID]) if (!hasCapability(package_, id, sdk.context_metadata.CAPABILITY_VERSION)) throw NativeHostError.forProfile(NativeProfile.NoteTraceDecision, 'plugin_host_capability_unavailable', "所选文献包未声明文献上下文元数据的纯投影能力。").package(key);
  return package_;
}
