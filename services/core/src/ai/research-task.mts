// Original core/ai/research_task.rs: selected Native policy and the existing Core runtime.
import type {ApplicationEventTransport} from '../runtime-events.mts';
import type {AppStore} from '../storage/app-store.mts';
import type {JsonCredentialStore} from './credential.mts';
import type {AiRun} from './model.mts';
import type {CancellationSignal} from './provider/cancellation.mts';
import type {SequenceCounter} from './generation-policy.mts';
import {OverviewExecution} from './generation-support.mts';
import {NativeOverviewHost} from './overview-execution/native.mts';
import {executeResearchTask as executeNative} from './research-execution.mts';
export async function executeResearchTask(app: ApplicationEventTransport, store: AppStore, credentials: JsonCredentialStore, run: AiRun, signal: CancellationSignal, sequence: SequenceCounter): Promise<void> {
  const binding = store.nativeNoteTrace();
  if (['reference_extraction', 'matrix_synthesis'].includes(run.taskKind) && binding !== undefined) {
    const host = new NativeOverviewHost(new OverviewExecution(app, store, credentials, run, signal, sequence), store, binding);
    return executeNative(host, run, signal);
  }
  return store.requireGenerationPolicySource().executeResearchTask(app, store, credentials, run, signal, sequence);
}
