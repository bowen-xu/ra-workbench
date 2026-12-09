// Source-derived finite gate algorithms from apps/desktop/src-tauri/src/core/runtime_plugins/native/package/analysis_workflow.rs, c54f796.
import type {RuntimePluginCatalog, RuntimePluginPackage} from '../../index.mts';
import {NativeHostError} from '../diagnostics.mts';
import {NativeProfile} from '../profile.mts';
import {accept, hasCapability} from '../package.mts';
const ANALYSIS_WORKFLOW_CAPABILITY_ID = 'literature.analysis-workflow';
const ANALYSIS_WORKFLOW_CAPABILITY_VERSION = 1;
export async function acceptAnalysisWorkflow(catalog: RuntimePluginCatalog, key: string): Promise<RuntimePluginPackage> {
  const package_ = await accept(catalog, key, NativeProfile.SourceTrace);
  for (const id of [ANALYSIS_WORKFLOW_CAPABILITY_ID]) if (!hasCapability(package_, id, ANALYSIS_WORKFLOW_CAPABILITY_VERSION)) throw NativeHostError.forProfile(NativeProfile.SourceTrace, 'plugin_host_capability_unavailable', "所选文献包未声明原论文分析工作流能力。").package(key);
  return package_;
}
