// Original queued compact: exact proof wins before model credentials and mutable sources.
import type {WritingSubmissionRequest, WritingSubmissionService} from '../writing-submission.mts';
import {WritingSubmissionError} from '../writing-submission.mts';
import {AgentModelPreparationError, type AgentModelResolver} from '../model.mts';
import type {PrepareSource, PrepareIntent, ReadIntent, SettleIntent} from '../repository/input-queue/queued-compaction.mts';
import {rustTrim} from '@research-assistant/agent-core/primitives';
import {Error as E} from '../writing-queued-compaction.mts';
import {SqlImmediateDiagnostic, SqlImmediateFailure} from '../../data-interface/sql-immediate/types.mts';
import {confirmScope, queueRefusal, type ConfirmedScope, type Service} from './scope.mts';
import {WritingPrepareIntent, identity as writingIdentity} from '../../data-interface/sql-immediate/writing-prepare/types.mts';
import {wireRequest} from './prepare-owned.mts';
import {readUserLayer} from '../config.mts';
import {freezeApplication} from '../skills/injection.mts';
import {decodeJsonValue, encodeJsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {PrepareRequestSerde} from '../writing-commands.mts';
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
  const kindProvider = self.store.sessionKinds()?.provider('manuscript') ?? null;
  if (kindProvider !== null && kindProvider.prepare !== undefined) {
    const writingIntent = new WritingPrepareIntent(wireRequest(request), intent.expectedRevision);
    const compactionId = writingIdentity(writingIntent);
    const userLayer = await readUserLayer(self.store.agentConfigurationDirectory());
    const appFacts = await freezeApplication(self.store.agentConfigurationDirectory(), request.text, structuredClone(request.userInput)) as never as {[key: string]: unknown};
    const host = decodeJsonValue(encodeJsonValue({remoteCompactionV2: null, userInput: request.userInput, skillInstructions: (appFacts as {skillInstructions?: unknown}).skillInstructions ?? [], text: request.text, model: structuredClone(prepared.identity()), reasoningEffort: prepared.reasoningEffort(), serviceTier: prepared.serviceTier(), context: [], instructions: [], instructionConfigs: [], skills: (appFacts as {skills?: unknown}).skills ?? []} as never));
    const stated = {conversationId: intent.conversationId, requestId: intent.requestId, receipt: {kind: compactionId.kind, version: compactionId.version, fingerprint: Buffer.from(compactionId.fingerprint).toString('hex')}, expectedEpoch: null, request: decodeJsonValue(PrepareRequestSerde.encode(wireRequest(request) as never)), userLayer: userLayer === null ? null : decodeJsonValue(encodeJsonValue(userLayer as never)), inputId: intent.inputId, expectedQueueRevision: intent.expectedQueueRevision.toString(), expectedRevision: intent.expectedRevision === null ? null : intent.expectedRevision.toString(), previousRequestId: intent.previousRequestId};
    try {await retention.spawn(async () => self.store.sessionKinds()!.prepare('manuscript', {...stated, host} as never));}
    catch (cause) {throw E.source(new WritingSubmissionError('Unavailable', cause) as never, intent);}
    const saved = await retention.spawn(async () => database.replayWritingPrepare(writingIntent));
    if (saved !== null && saved !== undefined) return saved as never;
    throw E.data(workerFailure(conversation, intent.requestId, operation, true, 'queued-compact-prepare') as never, conversation, intent.requestId, operation);
  }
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
