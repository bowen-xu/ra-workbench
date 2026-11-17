// Original core/ai/suggestion_task.rs. Accepted admission survives the IPC waiter leaving.
import type {ApplicationEventTransport} from '../runtime-events.mts';
import type {AppStore} from '../storage/app-store.mts';
import type {JsonCredentialStore} from './credential.mts';
import type {AiRun, AiTaskSpecDraft} from './model.mts';
import type {CancellationSignal} from './provider/cancellation.mts';
import type {SequenceCounter} from './generation-policy.mts';
import type {AiRunManager} from './run-manager.mts';
import {AiError} from './error.mts';
import {OverviewExecution} from './generation-support.mts';
import {NativeOverviewHost} from './overview-execution/native.mts';
import {executeSuggestions as executeNative} from './suggestion-execution.mts';
import {registerAndSpawn} from './commands.mts';
export async function executeSuggestions(app: ApplicationEventTransport, store: AppStore, credentials: JsonCredentialStore, run: AiRun, signal: CancellationSignal, sequence: SequenceCounter): Promise<void> {
  const binding = store.nativeNoteTrace();
  if (binding !== undefined) return executeNative(new NativeOverviewHost(new OverviewExecution(app, store, credentials, run, signal, sequence), store, binding), run, signal);
  return store.requireGenerationPolicySource().executeSuggestions(app, store, credentials, run, signal, sequence);
}
export async function start(app: ApplicationEventTransport, store: AppStore, credentials: JsonCredentialStore, manager: AiRunManager, draft: AiTaskSpecDraft): Promise<AiRun> {
  // The promise owns admission and dispatch; dropping an IPC observer does not cancel it.
  const accepted = (async () => {
    const binding = store.nativeNoteTrace(); if (binding === undefined) throw new AiError('CapabilityUnavailable', 'literature_library.generation_policy_source');
    const run = await binding.service.admitAnalysisOverview(store.clone(), credentials.clone(), binding.packageKey, draft, null);
    return registerAndSpawn(app, store, credentials, manager, run);
  })();
  return accepted;
}
