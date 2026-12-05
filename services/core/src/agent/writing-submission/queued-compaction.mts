// Original queued compact: exact proof wins before model credentials and mutable sources.
import type {WritingSubmissionRequest, WritingSubmissionService} from '../writing-submission.mts';
import {WritingSubmissionError} from '../writing-submission.mts';
import {AgentModelPreparationError, type AgentModelResolver} from '../model.mts';
import type {PrepareSource, PrepareIntent, ReadIntent, SettleIntent} from '../repository/input-queue/queued-compaction.mts';
import {rustTrim} from '@research-assistant/agent-core/primitives';
import {Error as E} from '../writing-queued-compaction.mts';
import {SqlImmediateDiagnostic, SqlImmediateFailure} from '../../data-interface/sql-immediate/types.mts';
import {confirmScope, queueRefusal, type ConfirmedScope, type Service} from './scope.mts';
export async function prepareQueuedCompaction(self: WritingSubmissionService, models: AgentModelResolver,
  intent: PrepareIntent, request: WritingSubmissionRequest) {
  intent = structuredClone(intent); request = structuredClone(request);
  if (rustTrim(request.text) !== '/compact' || request.conversationId !== intent.conversationId
    || request.requestId !== intent.requestId || request.context.manuscriptId !== intent.manuscriptId) throw new E('Invalid');
  const operation = intent.requestId, conversation = intent.conversationId, database = self.store.sharedAgentConnection();
  await using retention = self.workerRetention();
  let saved;
  try {saved = await retention.spawn(() => database.replayQueuedCompactionPrepare(intent));}
  catch (cause) {throw cause instanceof SqlImmediateFailure ? E.data(cause, conversation, operation, operation) : workerFailure(conversation, operation, operation, false, 'queued-compact-replay');}
  if (saved !== null && saved !== undefined) return saved;
  const selection = request.model; request = {...request, model: null}; let prepared;
  try {prepared = await models.prepareRetained('Writing', selection, retention);}
  catch (cause) {if (!(cause instanceof AgentModelPreparationError)) throw cause; throw E.preparation(new WritingSubmissionError('Model', cause));}
  const source = {store: self.store.clone(), request, model: {identity: structuredClone(prepared.identity()),
    reasoningEffort: prepared.reasoningEffort(), serviceTier: prepared.serviceTier()}};
  if (self.runtimeContext !== null) {
    try {return await self.runtimeContext.compact(database, structuredClone(intent), {...source, confirmed: await confirmed(self, intent, conversation, operation, operation)}, retention);}
    catch (cause) {if (!(cause instanceof WritingSubmissionError)) throw cause; throw E.source(cause, intent);}
  }
  try {return await retention.spawn(async () => database.prepareQueuedCompaction(intent, {...source, confirmed: await confirmed(self, intent, conversation, operation, operation)}));}
  catch (cause) {throw cause instanceof SqlImmediateFailure ? E.data(cause, conversation, operation, operation) : workerFailure(conversation, operation, operation, true, 'queued-compact-prepare');}
}
export async function readQueuedCompaction(self: WritingSubmissionService, intent: ReadIntent) {
  intent = structuredClone(intent); const operation = intent.requestId ?? intent.inputId, database = self.store.sharedAgentConnection();
  try {
    await using retention = self.workerRetention();
    return await retention.spawn(async () => {await confirmed(self, intent, intent.conversationId, intent.requestId, operation); return database.readQueuedCompaction(intent);});
  } catch (cause) {throw cause instanceof SqlImmediateFailure ? E.data(cause, intent.conversationId, intent.requestId, operation) : workerFailure(intent.conversationId, intent.requestId, operation, false, 'queued-compact-read');}
}
export async function settleQueuedCompaction(self: WritingSubmissionService, intent: SettleIntent) {
  intent = structuredClone(intent); const database = self.store.sharedAgentConnection();
  try {
    await using retention = self.workerRetention();
    return await retention.spawn(async () => {await confirmed(self, intent, intent.conversationId, intent.requestId, intent.operationId); return database.settleQueuedCompaction(intent);});
  } catch (cause) {throw cause instanceof SqlImmediateFailure ? E.data(cause, intent.conversationId, intent.requestId, intent.operationId) : workerFailure(intent.conversationId, intent.requestId, intent.operationId, true, 'queued-compact-settle');}
}
/** The package confirms the scope before Core reads, prepares or settles; its transaction then checks the binding alone. */
async function confirmed(self: Service, intent: PrepareIntent | ReadIntent | SettleIntent, conversation: string, request: string | null, operation: string): Promise<ConfirmedScope> {
  try {return await confirmScope(self, intent.conversationId, intent.manuscriptId);} catch (cause) {throw E.data(queueRefusal(cause), conversation, request, operation);}
}
function workerFailure(conversation: string, request: string | null, operation: string, writing: boolean, phase: string) {
  return E.data(new SqlImmediateFailure(writing ? 'Unknown' : 'Unavailable', SqlImmediateDiagnostic.forOperation(operation, undefined,
    phase, 'queued_compact_worker_result_unavailable')), conversation, request, operation);
}
