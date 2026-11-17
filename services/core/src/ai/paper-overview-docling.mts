// Original core/ai/paper_overview_docling.rs. Dispatch through the application-selected paper owner.
import type {AppStore} from '../storage/app-store.mts';
import type {AgentModelResolver} from '../agent/model.mts';
import type {AgentSessionService} from '../agent/service.mts';
import type {JsonCredentialStore} from './credential.mts';
import type {AiRun, DoclingPaperOverviewDraft} from './model.mts';
import type {CancellationSignal} from './provider/cancellation.mts';
import {DoclingExecution, NativeDoclingHost, runDoclingPaperOverview as runNative} from './docling-execution.mts';
export async function runDoclingPaperOverview(store: AppStore, credentials: JsonCredentialStore, models: AgentModelResolver, draft: DoclingPaperOverviewDraft, cancellation: CancellationSignal | null, sessions: AgentSessionService | null): Promise<AiRun> {
  const binding = store.nativeNoteTrace();
  if (binding !== undefined) {
    const execution = new DoclingExecution(store.clone(), models, sessions), host = new NativeDoclingHost(store, credentials, binding.service, binding.packageKey, execution);
    return runNative(host, draft, cancellation);
  }
  return store.requireGenerationPolicySource().runDocling(store, credentials, models, draft, cancellation, sessions);
}
