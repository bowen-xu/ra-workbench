// Original core/ai/overview_task.rs: selected paper policy dispatch.
import type {ApplicationEventTransport} from '../runtime-events.mts';
import type {AppStore} from '../storage/app-store.mts';
import type {JsonCredentialStore} from './credential.mts';
import type {AiRun} from './model.mts';
import type {CancellationSignal} from './provider/cancellation.mts';
import type {SequenceCounter} from './generation-policy.mts';
import {OverviewExecution} from './generation-support.mts';
import {NativeOverviewHost} from './overview-execution/native.mts';
import {executeOverview as executeNative} from './overview-execution.mts';
export async function executeOverview(app: ApplicationEventTransport, store: AppStore, credentials: JsonCredentialStore, run: AiRun, signal: CancellationSignal, sequence: SequenceCounter): Promise<void> {
  const binding = store.nativeNoteTrace();
  if (run.taskKind === 'paper_profile_classification' && binding !== undefined) return executeNative(new NativeOverviewHost(new OverviewExecution(app, store, credentials, run, signal, sequence), store, binding), run, signal);
  return store.requireGenerationPolicySource().executeOverview(app, store, credentials, run, signal, sequence);
}
