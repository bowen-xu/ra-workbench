// Original core/ai/portrait_run.rs, Workbench c54f796.
import type {AppStore} from '../storage/app-store.mts';
import type {AppHandle} from '../runtime/app-handle.mts';
import type {JsonCredentialStore} from './credential.mts';
import type {AiRunManager} from './index.mts';
import type {AiRun, AiTaskSpecDraft} from './generation-support.mts';
import {AiError} from './error.mts';
import {prepareSources} from './paper-generation.mts';
import {registerAndSpawn} from './commands.mts';
export function start(app: AppHandle, store: AppStore, credentials: JsonCredentialStore, manager: AiRunManager, draft: AiTaskSpecDraft): Promise<AiRun> {
  const accepted = (async () => {const binding = store.nativeNoteTrace(); if (!binding) throw new AiError('CapabilityUnavailable', 'literature_library.paper_generation_source'); const preview = await binding.service.previewAnalysisOverview(store.clone(), credentials.clone(), binding.packageKey, draft); if (draft.confirmedScopeHash !== preview.scopeHash) throw new AiError('InvalidInput', '任务范围已变化，请重新确认外发预览'); if (preview.requiresCloudConsent && draft.cloudConsentVersion !== 'ai-cloud-consent-v1') throw new AiError('InvalidInput', '启动云端任务前必须确认本次外发范围'); const paper = preview.scopeItems[0]?.parentObjectId; if (paper == null) throw new AiError('InvalidInput', '画像任务缺少所属文献'); const files = preview.scopeItems.map(value => value.objectId); await prepareSources(store, paper, files); const run = await binding.service.admitAnalysisOverview(store.clone(), credentials.clone(), binding.packageKey, draft, null); return registerAndSpawn(app, store, credentials, manager, run);})();
  // Retain admission independently from an IPC waiter, as the original spawned task.
  void accepted.catch(() => {}); return accepted;
}
