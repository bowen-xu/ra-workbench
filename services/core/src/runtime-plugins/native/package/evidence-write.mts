// Source-derived finite gate algorithms from apps/desktop/src-tauri/src/core/runtime_plugins/native/package/evidence_write.rs, c54f796.
import * as sdk from '@research-assistant/workbench-backend-sdk';
import * as readingEvidence from '../../reading-evidence.mts';
import type {RuntimePluginCatalog, RuntimePluginPackage} from '../../index.mts';
import {NativeHostError} from '../diagnostics.mts';
import {NativeProfile} from '../profile.mts';
import {accept, hasCapability} from '../package.mts';
export async function acceptEvidenceWrite(catalog: RuntimePluginCatalog, key: string): Promise<RuntimePluginPackage> {
  const package_ = await accept(catalog, key, NativeProfile.NoteTraceDecision);
  for (const id of [sdk.evidence_write.CAPABILITY_ID]) if (!hasCapability(package_, id, 1)) throw NativeHostError.forProfile(NativeProfile.NoteTraceDecision, 'plugin_host_capability_unavailable', "所选文献包未声明人工观点与原文证据保存方法。").package(key);
  return package_;
}
