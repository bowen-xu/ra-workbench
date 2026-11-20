import {text as sqlText} from '../storage/sql-values.mts';
// Original agent/reading_child_commands.rs, c54f796: paper-bound children reuse ordinary preparation/runner.
import {randomUUID} from 'node:crypto';
import {defineSerde} from '@research-assistant/workbench-backend-sdk/serde';
import {decodeJsonValue, type JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {isNilUuid, rustTrim} from '@research-assistant/agent-core/primitives';
import {childSubmissionRequestId, type CatalogError} from '@research-assistant/agent-core/conversation';
import {validateChild} from '@research-assistant/agent-core/subtasks';
import type {AppStore} from '../storage/index.mts';
import type {AgentModelResolver} from './model.mts';
import {executionModeForModel, executionProfileForHost} from './execution-profile.mts';
import * as readingStart from './reading-start.mts';
import * as submission from './reading-submission.mts';
import {SqliteSubmissionStore} from './repository/submissions.mts';
import type {SqliteConversationCatalog} from './repository/catalog.mts';
import type {AgentSessionService} from './service.mts';
import * as childCreation from './child-creation.mts';
import * as runtime from './child-runtime.mts';
import {archive as archiveChild, ArchiveFailure} from './child-archive.mts';
export interface Request {parentConversationId: string; parentTurnId: string; paperId: string; paperContextSnapshotId: string; expectedContextHash: string | null; prompt: string; approvedServers: ReadonlySet<string>}
export const RequestSerde = defineSerde<Request>({kind: 'transform', shape: {kind: 'struct', denyUnknown: true, fields: {parentConversationId: {shape: {kind: 'uuid'}}, parentTurnId: {shape: {kind: 'uuid'}}, paperId: {shape: {kind: 'string'}}, paperContextSnapshotId: {shape: {kind: 'string'}}, expectedContextHash: {shape: {kind: 'option', item: {kind: 'string'}}}, prompt: {shape: {kind: 'string'}}, approvedServers: {shape: {kind: 'array', item: {kind: 'string'}}, default: []}}}, decode(value) {const request = value as Omit<Request, 'approvedServers'> & {approvedServers: readonly string[]}; return {...request, approvedServers: new Set(request.approvedServers)};}, encode(value) {const request = value as Request; return {...request, approvedServers: [...request.approvedServers]};}});
export interface Response {schemaVersion: number; childConversationId: string; requestId: string; turnId: string; contextSnapshotId: string}
export const ResponseSerde = defineSerde<Response>({kind: 'struct', denyUnknown: false, fields: {schemaVersion: {shape: {kind: 'u8'}}, childConversationId: {shape: {kind: 'uuid'}}, requestId: {shape: {kind: 'uuid'}}, turnId: {shape: {kind: 'uuid'}}, contextSnapshotId: {shape: {kind: 'uuid'}}}});
export type ChildPreparationReason = {type: 'creationReplayed'} | {type: 'preparation'; reason: submission.Error};
export interface PreparationFailure {childId: string; requestId: string; reason: ChildPreparationReason}
export class Error extends globalThis.Error {
  constructor(readonly kind: 'InvalidRequest' | 'ParentNotRunning' | 'ParentNotFound' | 'StorageUnavailable' | 'CatalogMutation' | 'ChildPreparationUnconfirmed' | 'ArchiveMutation' | 'ChildTrackingUnconfirmed' | 'ExecutionUnavailable' | 'RecoveryUnavailable', readonly detail: childCreation.CreationFailure | PreparationFailure | ArchiveFailure | runtime.TrackingFailure | null = null) {super(kind); this.name = 'ReadingChildError';}
  toJSON(): JsonValue {
    const code = this.kind.slice(0, 1).toLowerCase() + this.kind.slice(1);
    if (this.kind === 'CatalogMutation') return {code, ...(this.detail as childCreation.CreationFailure).toJSON()};
    if (this.kind === 'ArchiveMutation') return {code, ...(this.detail as ArchiveFailure).toJSON()};
    if (this.kind === 'ChildTrackingUnconfirmed') return {code, ...(this.detail as runtime.TrackingFailure).toJSON()};
    if (this.kind === 'ChildPreparationUnconfirmed') {const detail = this.detail as PreparationFailure; return {code, childId: detail.childId, requestId: detail.requestId, reason: detail.reason.type === 'creationReplayed' ? {type: 'creationReplayed'} : {type: 'preparation', reason: detail.reason.reason.toJSON()}};}
    return {code};
  }
}
export const ErrorSerde = defineSerde<Error>({kind: 'custom', read() {throw new globalThis.Error('reading child error is serialize-only');}, write(value) {return (value as Error).toJSON();}});
export const agentSpawnPaperChild = (store: AppStore, catalog: SqliteConversationCatalog, models: AgentModelResolver, sessions: AgentSessionService, request: Request): Promise<Response> => spawnPaperChild(store, catalog, models, sessions, request);
export const spawnPaperChild = (store: AppStore, catalog: SqliteConversationCatalog, models: AgentModelResolver, sessions: AgentSessionService, request: Request): Promise<Response> => spawnPaperChildWithId(store, catalog, models, sessions, request, randomUUID());
async function cleanup(operation: () => Promise<void>): Promise<void> {try {await operation();} catch (cause) {if (!(cause instanceof ArchiveFailure)) throw cause; throw new Error('ArchiveMutation', cause);}}
async function readScope(store: AppStore, conversation: string, request: string, missing: 'ParentNotFound' | 'RecoveryUnavailable'): Promise<readonly [string, string, string]> {
  let guard; try {guard = await store.connection();} catch {throw new Error('StorageUnavailable');}
  try {let row; try {row = await guard.raw.get('select paper_id,paper_context_snapshot_id,context_hash from agent_paper_submission_scopes where conversation_id=?1 and request_id=?2', [conversation, request]); if (row !== undefined && [row.paper_id, row.paper_context_snapshot_id, row.context_hash].some(value => typeof value !== 'string')) throw new Error('StorageUnavailable');} catch {throw new Error('StorageUnavailable');} if (row === undefined) throw new Error(missing); return [sqlText(row.paper_id), sqlText(row.paper_context_snapshot_id), sqlText(row.context_hash)];} finally {await guard.close();}
}
export async function spawnPaperChildWithId(store: AppStore, catalog: SqliteConversationCatalog, models: AgentModelResolver, sessions: AgentSessionService, request: Request, child: string): Promise<Response> {
  let active; try {active = sessions.tasks().hasActive(request.parentConversationId);} catch {throw new Error('ExecutionUnavailable');} if (!active) throw new Error('ParentNotRunning');
  if (rustTrim(request.paperId) === '' || rustTrim(request.paperContextSnapshotId) === '' || request.expectedContextHash === '') throw new Error('InvalidRequest');
  // Approved servers derive from the parent's real runtime, never the request's supplied set.
  await using selectedMcp = await runtime.mcpRuntimeForConversation(store, sessions, request.parentConversationId); const approved = selectedMcp?.approvedServers() ?? new Set<string>();
  try {await catalog.read(request.parentConversationId, {kind: 'paper', resourceId: request.paperId});} catch (cause) {throw new Error((cause as CatalogError).code === 'NotFound' ? 'ParentNotFound' : 'StorageUnavailable');}
  let parentRecord; try {parentRecord = await SqliteSubmissionStore.forApp(store).getByTurn(request.parentConversationId, request.parentTurnId);} catch {throw new Error('ParentNotFound');}
  if (parentRecord.conversation_id !== request.parentConversationId || isNilUuid(parentRecord.context_snapshot_id)) throw new Error('InvalidRequest');
  const scope = await readScope(store, request.parentConversationId, parentRecord.request_id, 'ParentNotFound');
  if (scope[0] !== request.paperId || scope[1] !== request.paperContextSnapshotId || request.expectedContextHash !== null && request.expectedContextHash !== scope[2]) throw new Error('InvalidRequest');
  const creation = childCreation.intent(child, {kind: 'paper', resourceId: request.paperId}, childCreation.Host.Paper); let created;
  try {created = await childCreation.create(catalog, creation);} catch (cause) {if (!(cause instanceof childCreation.CreationFailure)) throw cause; throw new Error('CatalogMutation', cause);}
  const requestId = childSubmissionRequestId(child);
  // A replayed legacy preparation has no owned proof authorizing another dispatch.
  if (created.replayed) throw new Error('ChildPreparationUnconfirmed', {childId: child, requestId, reason: {type: 'creationReplayed'}});
  let prepared; try {prepared = await submission.prepare(store, models, {conversationId: child, requestId, paperId: request.paperId, paperContextSnapshotId: request.paperContextSnapshotId, expectedContextHash: scope[2], retrieval: null, text: request.prompt, userInput: [], model: {provider_id: parentRecord.input.model.providerId, model_id: parentRecord.input.model.modelId, reasoning_effort: parentRecord.input.reasoningEffort, service_tier: parentRecord.input.serviceTier}, sessionConfig: null, turnConfig: null});} catch (reason) {if (!(reason instanceof submission.Error)) throw reason; throw new Error('ChildPreparationUnconfirmed', {childId: child, requestId, reason: {type: 'preparation', reason}});}
  const mode = executionModeForModel(prepared.input.model, prepared.input.reasoningEffort); let profile;
  try {profile = executionProfileForHost(prepared.input.model, mode, 'Reading').withSubmissionCompaction(prepared.input);} catch {await cleanup(() => archiveChild(store, catalog, child, requestId)); throw new Error('ExecutionUnavailable');}
  let bounds; try {bounds = await runtime.resolveParentBounds(store, request.parentConversationId, parentRecord.context_snapshot_id, profile.limits);} catch {await cleanup(() => runtime.failAndArchive(store, catalog, child, requestId)); throw new Error('ExecutionUnavailable');}
  const [parentSpec, childSpec] = runtime.boundedSpecs({parent_conversation_id: request.parentConversationId, child_conversation_id: child, parent_context_snapshot_id: parentRecord.context_snapshot_id, child_context_snapshot_id: prepared.context_snapshot_id, parent_depth: bounds.depth, parent_model_calls: bounds.model_calls, parent_tool_calls: bounds.tool_calls, child_model_calls: bounds.model_calls < 1n ? bounds.model_calls : 1n, child_tool_calls: bounds.tool_calls < 1n ? bounds.tool_calls : 1n, parent_approved_servers: approved, child_approved_servers: approved});
  try {validateChild(parentSpec, childSpec); await runtime.persistRunning(store, childSpec);} catch {await cleanup(() => runtime.failAndArchive(store, catalog, child, requestId)); throw new Error('StorageUnavailable');}
  let admitted; try {admitted = await readingStart.startBounded(store, models, sessions, {conversationId: child, requestId, paperId: request.paperId, paperContextSnapshotId: request.paperContextSnapshotId, contextSnapshotId: prepared.context_snapshot_id, model: prepared.input.model, mode}, childSpec.model_calls, childSpec.tool_calls);} catch {await cleanup(() => runtime.failAndArchive(store, catalog, child, requestId)); throw new Error('ExecutionUnavailable');}
  if (admitted.kind !== 'Started') {await cleanup(() => runtime.failAndArchive(store, catalog, child, requestId)); throw new Error('ExecutionUnavailable');}
  const tracking = new runtime.TrackingFailure(child, requestId, admitted.owned.turn_id, prepared.context_snapshot_id);
  try {runtime.trackStarted(store, sessions, request.parentConversationId, child, admitted.owned);} catch {throw new Error('ChildTrackingUnconfirmed', tracking);}
  return {schemaVersion: 1, childConversationId: child, requestId, turnId: prepared.turn_id, contextSnapshotId: prepared.context_snapshot_id};
}
export const agentResumePaperChild = (store: AppStore, catalog: SqliteConversationCatalog, models: AgentModelResolver, sessions: AgentSessionService, parent: string, child: string, paper: string): Promise<Response> => resumePaperChild(store, catalog, models, sessions, parent, child, paper);
export async function resumePaperChild(store: AppStore, catalog: SqliteConversationCatalog, models: AgentModelResolver, sessions: AgentSessionService, parent: string, child: string, paper: string): Promise<Response> {
  if (rustTrim(paper) === '') throw new Error('InvalidRequest'); let task, record;
  try {[task, record] = await runtime.prepareResume(store, catalog, parent, child, {kind: 'paper', resourceId: paper});} catch {throw new Error('RecoveryUnavailable');}
  const scope = await readScope(store, child, record.request_id, 'RecoveryUnavailable'); if (scope[0] !== paper || task.child_context_snapshot_id !== record.context_snapshot_id) throw new Error('RecoveryUnavailable');
  const mode = executionModeForModel(record.input.model, record.input.reasoningEffort); let claimed; try {claimed = await runtime.claimResume(store, child);} catch {throw new Error('StorageUnavailable');} if (!claimed) throw new Error('RecoveryUnavailable');
  const sourceRequest = record.request_id; let retry;
  try {retry = await runtime.createRetrySubmission(store, child, record, async (tx, retry) => {
    try {await tx.run('insert into agent_paper_submission_scopes(\n                    conversation_id,request_id,turn_id,paper_id,paper_context_snapshot_id,context_hash\n                 ) select conversation_id,?1,?2,paper_id,paper_context_snapshot_id,context_hash\n                   from agent_paper_submission_scopes\n                  where conversation_id=?3 and request_id=?4', [retry.request_id, retry.turn_id, child, sourceRequest]); const row = await tx.get('select exists(select 1 from agent_paper_submission_scopes where conversation_id=?1 and request_id=?2 and paper_id=?3)', [retry.conversation_id, retry.request_id, scope[0]]); if (row === undefined || !Boolean(Object.values(row)[0])) throw new runtime.RuntimeUnavailable();} catch {throw new runtime.RuntimeUnavailable();}
  });} catch {await runtime.releaseResume(store, child); throw new Error('RecoveryUnavailable');}
  let admitted; try {admitted = await readingStart.startBounded(store, models, sessions, {conversationId: child, requestId: retry.request_id, paperId: scope[0], paperContextSnapshotId: scope[1], contextSnapshotId: retry.context_snapshot_id, model: retry.input.model, mode}, BigInt(task.model_calls), BigInt(task.tool_calls));} catch {await runtime.releaseResume(store, child); throw new Error('ExecutionUnavailable');}
  if (admitted.kind !== 'Started') {await runtime.releaseResume(store, child); throw new Error('ExecutionUnavailable');}
  try {runtime.trackStartedAfterRestart(store, sessions, parent, child, admitted.owned);} catch {throw new Error('ExecutionUnavailable');}
  return {schemaVersion: 1, childConversationId: child, requestId: retry.request_id, turnId: retry.turn_id, contextSnapshotId: retry.context_snapshot_id};
}
