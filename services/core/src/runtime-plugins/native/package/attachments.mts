// Source-derived finite gate algorithms from apps/desktop/src-tauri/src/core/runtime_plugins/native/package/attachments.rs, c54f796.
import * as sdk from '@research-assistant/workbench-backend-sdk';
import * as readingEvidence from '../../reading-evidence.mts';
import type {RuntimePluginCatalog, RuntimePluginPackage} from '../../index.mts';
import {NativeHostError} from '../diagnostics.mts';
import {NativeProfile} from '../profile.mts';
import {accept, hasCapability} from '../package.mts';
export async function acceptAttachments(catalog: RuntimePluginCatalog, key: string): Promise<RuntimePluginPackage> {
  const package_ = await accept(catalog, key, NativeProfile.SourceTrace);
  for (const id of [sdk.attachments.CAPABILITY_ID]) if (!hasCapability(package_, id, 1)) throw NativeHostError.forProfile(NativeProfile.SourceTrace, 'plugin_host_capability_unavailable', "所选文献包未声明附件及阅读状态方法。").package(key);
  return package_;
}
export async function acceptPdfImport(catalog: RuntimePluginCatalog, key: string): Promise<RuntimePluginPackage> {
  const package_ = await acceptAttachments(catalog, key);
  for (const id of [sdk.pdf_import.CAPABILITY_ID, sdk.import_jobs.CAPABILITY_ID, sdk.catalog.CAPABILITY_ID, sdk.catalog_save.CAPABILITY_ID]) if (!hasCapability(package_, id, 1)) throw NativeHostError.forProfile(NativeProfile.SourceTrace, 'plugin_host_capability_unavailable', `所选文献包未声明PDF导入依赖：${id}。`).package(key);
  return package_;
}
