/** Complete original test-only Core Agent delegate and scoped-cancellation bodies.
 * Existing production owners and their state are consumed directly. */
import {OwnedToolRegistration} from '@research-assistant/agent-core/tool-registry';
import type {ConversationId} from '@research-assistant/agent-core/conversation';
import type {SubmissionRecord} from '@research-assistant/agent-core/submission';
import type {ModelTransport} from '@research-assistant/agent-core/model';
import type {AppStore} from '../../../../src/storage/app-store.mts';
import type {Connection} from '../../../../src/storage/connection.mts';
import type {AgentExecutionProfile} from '../../../../src/agent/execution-profile.mts';
import {WorkerRetention} from '../../../../src/agent/repository/catalog/worker-retention.mts';
import {AgentSessionService} from '../../../../src/agent/service.mts';
import {RejectingToolExecutor} from '../../../../src/agent/composed-tools.mts';
import {startPreparedRetaining, type StartRequest} from '../../../../src/agent/compaction-commands.mts';
import {validatePartsWithScope} from '../../../../src/agent/context-session/catalog.mts';
import type {Resource, Part} from '../../../../src/agent/context-session/sources.mts';
import {WritingScope, type WritingResourceSource} from '../../../../src/agent/writing-resources.mts';
import {AgentTaskRegistry, TaskRegistryError, type TaskEntry, type TaskCompletion} from '../../../../src/agent/tasks.mts';
import {verifyRunningInner, type Acknowledge} from '../../../../src/agent/writing-delivery-commands.mts';
export function startChecked(store: AppStore, sessions: AgentSessionService, request: StartRequest, factory: (record: SubmissionRecord, profile: AgentExecutionProfile) => Promise<ModelTransport>) {
  return startPreparedRetaining(store, sessions, request, new WorkerRetention(), async (record, profile) => [await factory(record, profile), null, new OwnedToolRegistration([], new RejectingToolExecutor())] as const);
}
export function validateParts(db: Connection, owner: Resource, id: string, parts: readonly Part[], writingSource: WritingResourceSource | null): Promise<void> {
  return validatePartsWithScope(db, owner, id, parts, writingSource === null ? null : WritingScope.Static(writingSource));
}
export async function cancelAndWaitScope(registry: AgentTaskRegistry, conversations: readonly ConversationId[]): Promise<readonly (readonly [ConversationId, TaskCompletion])[]> {
  const tasks: [ConversationId, TaskEntry, ReturnType<TaskEntry['cancellation']['cancel']>][] = [];
  // Original Mutex acquisition maps failure to Unavailable; the Node registry
  // currently owns this same state directly. Retain the failure boundary and
  // complete the synchronous capture/cancel prefix before awaiting any task.
  try {const state = registry.state; for (const id of conversations) {const task = state.tasks.get(id); if (task !== undefined) tasks.push([id, task, task.cancellation.cancel()]);}} catch {throw new TaskRegistryError('Unavailable');}
  const results: [ConversationId, TaskCompletion][] = [];
  for (const [id, task, canceled] of tasks) {await canceled; results.push([id, (await task.wait()).completion]);}
  return results;
}
export function verifyRunning(store: AppStore, request: Acknowledge, deliveryId: string) {return verifyRunningInner(store, request, deliveryId, null, null);}
