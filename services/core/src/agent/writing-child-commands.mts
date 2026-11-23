import {isJsonObject} from '@research-assistant/agent-core/primitives';
// Original core/agent/writing_child_commands.rs, c54f796. Children use the ordinary frozen writing submission/runner.
import {randomUUID} from 'node:crypto';
import {defineSerde} from '@research-assistant/workbench-backend-sdk/serde';
import {decodeJsonValue, type JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {childSubmissionRequestId, type CatalogError, type ConversationId} from '@research-assistant/agent-core/conversation';
import {SpawnRequest, validateChild} from '@research-assistant/agent-core/subtasks';
import {withCallBudget} from '@research-assistant/agent-core/runner';
import type {AppStore} from '../storage/index.mts';
import {ChildSubmissionIntent} from '../data-interface/sql-immediate/child-submission-write.mts';
import {executionModeForModel, executionProfileForHost, type AgentExecutionProfile} from './execution-profile.mts';
import {AgentHost, type AgentModelResolver} from './model.mts';
import {SqliteSubmissionStore} from './repository/submissions.mts';
import type {SqliteConversationCatalog} from './repository/catalog.mts';
import {AgentServiceError, SubmissionRunError, type AgentSessionService} from './service.mts';
import {WritingStartError, type WritingSubmissionService, type WritingSubmissionReceipt, type WritingExecutionConfirmation} from './writing-submission.mts';
import * as childCreation from './child-creation.mts';
import * as childSubmission from './child-submission.mts';
import * as childArchive from './child-archive.mts';
import * as runtime from './child-runtime.mts';
import {CatalogMutationCommandError} from './catalog-commands.mts';
export interface Request {parentConversationId: string; parentTurnId: string; manuscriptId: string; prompt: string; approvedServers: ReadonlySet<string>}
export const RequestSerde = defineSerde<Request>({kind: 'transform', shape: {kind: 'struct', denyUnknown: true, fields: {parentConversationId: {shape: {kind: 'uuid'}}, parentTurnId: {shape: {kind: 'uuid'}}, manuscriptId: {shape: {kind: 'uuid'}}, prompt: {shape: {kind: 'string'}}, approvedServers: {shape: {kind: 'array', item: {kind: 'string'}}, default: []}}}, decode(value) {const v = value as Omit<Request, 'approvedServers'> & {approvedServers: readonly string[]}; return {...v, approvedServers: new Set(v.approvedServers)};}, encode(value) {const v = value as Request; return {...v, approvedServers: [...v.approvedServers]};}});
export interface Response {schemaVersion: number; childConversationId: string; requestId: string; turnId: string; contextSnapshotId: string}
export const ResponseSerde = defineSerde<Response>({kind: 'struct', denyUnknown: false, fields: {schemaVersion: {shape: {kind: 'u8'}}, childConversationId: {shape: {kind: 'uuid'}}, requestId: {shape: {kind: 'uuid'}}, turnId: {shape: {kind: 'uuid'}}, contextSnapshotId: {shape: {kind: 'uuid'}}}});
export type ErrorKind = 'InvalidRequest' | 'ParentNotRunning' | 'ParentNotFound' | 'StorageUnavailable' | 'CatalogMutation' | 'ChildSubmissionUnconfirmed' | 'ArchiveMutation' | 'ChildTrackingUnconfirmed' | 'ExecutionUnavailable' | 'RecoveryUnavailable' | 'RecoveryRestoreUnavailable' | 'RecoveryAdmissionUnavailable' | 'RecoveryTrackingUnavailable' | 'RecoveryParentBindingUnavailable' | 'RecoveryChildBindingUnavailable' | 'RecoveryTaskUnavailable' | 'RecoverySubmissionUnavailable' | 'RecoveryContextUnavailable' | 'RecoveryTurnUnavailable' | 'RecoveryValidationUnavailable' | 'RecoveryModelUnavailable' | 'ChildPreparationUnavailable' | 'ChildAdmissionUnavailable' | 'ChildTrackingUnavailable';
export class WritingChildError extends Error {
  readonly original: childCreation.CreationFailure | childSubmission.SubmissionFailure | childArchive.ArchiveFailure | runtime.TrackingFailure | null;
  constructor(readonly kind: ErrorKind, original: unknown = null) {if (original !== null && !(original instanceof childCreation.CreationFailure || original instanceof childSubmission.SubmissionFailure || original instanceof childArchive.ArchiveFailure || original instanceof runtime.TrackingFailure)) throw original; super(original instanceof Error ? original.message : kind); this.name = 'WritingChildError'; this.original = original;}
  toJSON(): Record<string, JsonValue> {
    const code = this.kind[0]!.toLowerCase() + this.kind.slice(1);
    switch (this.kind) {
      case 'CatalogMutation': return {code, ...objectFields(decodeJsonValue(childCreation.CreationFailureSerde.encode(this.original as childCreation.CreationFailure)))};
      case 'ChildSubmissionUnconfirmed': return {code, ...objectFields(decodeJsonValue(childSubmission.SubmissionFailureSerde.encode(this.original as childSubmission.SubmissionFailure)))};
      case 'ArchiveMutation': return {code, ...objectFields(decodeJsonValue(childArchive.ArchiveFailureSerde.encode(this.original as childArchive.ArchiveFailure)))};
      case 'ChildTrackingUnconfirmed': return {code, ...objectFields(decodeJsonValue(runtime.TrackingFailureSerde.encode(this.original as runtime.TrackingFailure)))};
      default: return {code};
    }
  }
}
function objectFields(value:JsonValue):Record<string,JsonValue>{if(!isJsonObject(value))throw new globalThis.Error('serialized child failure must be an object');return value;}
export {WritingChildError as Error};
export const ErrorSerde = defineSerde<WritingChildError>({kind: 'custom', read() {throw new Error('writing child error is serialize-only');}, write(value) {return (value as WritingChildError).toJSON();}});
export const agentSpawnWritingChild = (store: AppStore, catalog: SqliteConversationCatalog, service: WritingSubmissionService, models: AgentModelResolver, sessions: AgentSessionService, request: Request): Promise<Response> => spawnWritingChild(store, catalog, service, models, sessions, request);
export async function spawnWritingChild(store: AppStore, catalog: SqliteConversationCatalog, service: WritingSubmissionService, models: AgentModelResolver, sessions: AgentSessionService, request: Request): Promise<Response> {return spawnWritingChildWithId(store, catalog, service, models, sessions, request, randomUUID());}
export async function spawnWritingChildWithId(store: AppStore, catalog: SqliteConversationCatalog, service: WritingSubmissionService, models: AgentModelResolver, sessions: AgentSessionService, request: Request, childId: string): Promise<Response> {
  const parent = request.parentConversationId as ConversationId; let active;
  try {active = sessions.tasks().hasActive(parent);} catch {throw new WritingChildError('ExecutionUnavailable');}
  if (!active) throw new WritingChildError('ParentNotRunning');
  try {await catalog.read(parent, {kind: 'manuscript', resourceId: request.manuscriptId});} catch (cause) {throw new WritingChildError((cause as CatalogError).code === 'NotFound' ? 'ParentNotFound' : 'StorageUnavailable');}
  const submissions = SqliteSubmissionStore.forApp(store); let parentRecord;
  try {parentRecord = await submissions.getByTurn(request.parentConversationId, request.parentTurnId);} catch {throw new WritingChildError('ParentNotFound');}
  if (parentRecord.conversation_id !== request.parentConversationId) throw new WritingChildError('InvalidRequest');
  // As in the original, the renderer's approvedServers is not authority: use the parent's installed, rechecked runtime.
  await using selectedMcp = await runtime.mcpRuntimeForConversation(store, sessions, request.parentConversationId); const approved = selectedMcp?.approvedServers() ?? new Set<string>();
  const spawn = new SpawnRequest({prompt: request.prompt, context_snapshot_id: parentRecord.context_snapshot_id, model_calls: 1n, tool_calls: 1n, approved_servers: approved});
  try {spawn.validate();} catch {throw new WritingChildError('InvalidRequest');}
  const creation = childCreation.intent(childId, {kind: 'manuscript', resourceId: request.manuscriptId}, childCreation.Host.Writing);
  try {await childCreation.create(catalog, creation);} catch (cause) {throw new WritingChildError('CatalogMutation', cause);}
  const requestId = childSubmissionRequestId(childId), input = {...structuredClone(parentRecord.input), text: spawn.prompt};
  const intent = new ChildSubmissionIntent(request.parentConversationId, childId, requestId, structuredClone(creation.binding), input), operation = intent.operation(); let childRecord;
  try {childRecord = await catalog.prepareChildSubmission(intent);} catch (cause) {
    if (childSubmission.uncertain(cause)) throw new WritingChildError('ChildSubmissionUnconfirmed', new childSubmission.SubmissionFailure(childId, requestId, operation, CatalogMutationCommandError.from(cause)));
    try {await childArchive.archiveUnsubmitted(store, catalog, childId, requestId);} catch (archive) {throw new WritingChildError('ArchiveMutation', archive);} throw new WritingChildError('StorageUnavailable');
  }
  let profile: AgentExecutionProfile;
  try {profile = executionProfileForHost(childRecord.input.model, executionModeForModel(childRecord.input.model, childRecord.input.reasoningEffort), AgentHost.Writing).withSubmissionCompaction(childRecord.input);} catch {
    try {await runtime.failAndArchive(store, catalog, childId, requestId);} catch (cause) {throw new WritingChildError('ArchiveMutation', cause);} throw new WritingChildError('ExecutionUnavailable');
  }
  let bounds; try {bounds = await runtime.resolveParentBounds(store, request.parentConversationId, parentRecord.context_snapshot_id, profile.limits);} catch {
    try {await runtime.failAndArchive(store, catalog, childId, requestId);} catch (cause) {throw new WritingChildError('ArchiveMutation', cause);} throw new WritingChildError('ExecutionUnavailable');
  }
  const childModelCalls = spawn.model_calls < bounds.model_calls ? spawn.model_calls : bounds.model_calls, childToolCalls = spawn.tool_calls < bounds.tool_calls ? spawn.tool_calls : bounds.tool_calls;
  profile.limits = withCallBudget(profile.limits, childModelCalls, childToolCalls);
  const [parentSpec, childSpec] = runtime.boundedSpecs({parent_conversation_id: request.parentConversationId, child_conversation_id: childId, parent_context_snapshot_id: parentRecord.context_snapshot_id, child_context_snapshot_id: childRecord.context_snapshot_id, parent_depth: bounds.depth, parent_model_calls: bounds.model_calls, parent_tool_calls: bounds.tool_calls, child_model_calls: childModelCalls, child_tool_calls: childToolCalls, parent_approved_servers: new Set(spawn.approved_servers), child_approved_servers: new Set(spawn.approved_servers)});
  try {validateChild(parentSpec, childSpec);} catch {try {await runtime.failAndArchive(store, catalog, childId, requestId);} catch (cause) {throw new WritingChildError('ArchiveMutation', cause);} throw new WritingChildError('ExecutionUnavailable');}
  try {await runtime.persistRunning(store, childSpec);} catch {try {await runtime.failAndArchive(store, catalog, childId, requestId);} catch (cause) {throw new WritingChildError('ArchiveMutation', cause);} throw new WritingChildError('StorageUnavailable');}
  let prepared; try {prepared = await service.restore(models, {conversation_id: childId, request_id: requestId, manuscript_id: request.manuscriptId});} catch {try {await runtime.failAndArchive(store, catalog, childId, requestId);} catch (cause) {throw new WritingChildError('ArchiveMutation', cause);} throw new WritingChildError('ChildPreparationUnavailable');}
  const confirmation: WritingExecutionConfirmation = {receipt: {conversation_id: childId, request_id: requestId, manuscript_id: request.manuscriptId}, contextSnapshotId: childRecord.context_snapshot_id, model: structuredClone(childRecord.input.model)}; let admission;
  try {admission = await service.startConfirmed(sessions, prepared, confirmation, profile);} catch {try {await runtime.failAndArchive(store, catalog, childId, requestId);} catch (cause) {throw new WritingChildError('ArchiveMutation', cause);} throw new WritingChildError('ChildAdmissionUnavailable');}
  if (admission.kind !== 'Started') {try {await runtime.failAndArchive(store, catalog, childId, requestId);} catch (cause) {throw new WritingChildError('ArchiveMutation', cause);} throw new WritingChildError('ExecutionUnavailable');}
  const owned = admission.owned, tracking = new runtime.TrackingFailure(childId, requestId, owned.turn_id, childRecord.context_snapshot_id);
  try {runtime.trackStarted(store, sessions, parent, childId, owned);} catch {throw new WritingChildError('ChildTrackingUnconfirmed', tracking);}
  return {schemaVersion: 1, childConversationId: childId, requestId, turnId: childRecord.turn_id, contextSnapshotId: childRecord.context_snapshot_id};
}
export const agentResumeWritingChild = (store: AppStore, catalog: SqliteConversationCatalog, service: WritingSubmissionService, models: AgentModelResolver, sessions: AgentSessionService, parentConversationId: string, childConversationId: string, manuscriptId: string): Promise<Response> => resumeWritingChild(store, catalog, service, models, sessions, parentConversationId, childConversationId, manuscriptId);
export async function resumeWritingChild(store: AppStore, catalog: SqliteConversationCatalog, service: WritingSubmissionService, models: AgentModelResolver, sessions: AgentSessionService, parentConversationId: string, childConversationId: string, manuscriptId: string): Promise<Response> {
  let childRecord, record; try {[childRecord, record] = await runtime.prepareResume(store, catalog, parentConversationId, childConversationId, {kind: 'manuscript', resourceId: manuscriptId});} catch (cause) {const codes = {ParentBinding: 'RecoveryParentBindingUnavailable', ChildBinding: 'RecoveryChildBindingUnavailable', Task: 'RecoveryTaskUnavailable', Submission: 'RecoverySubmissionUnavailable', ContextSnapshot: 'RecoveryContextUnavailable', InvalidIdentity: 'RecoveryUnavailable'} as const; throw new WritingChildError(codes[(cause as runtime.ResumePreparationError).kind]);}
  let profile: AgentExecutionProfile; try {profile = executionProfileForHost(record.input.model, executionModeForModel(record.input.model, record.input.reasoningEffort), AgentHost.Writing).withSubmissionCompaction(record.input);} catch {throw new WritingChildError('ExecutionUnavailable');}
  profile.limits = withCallBudget(profile.limits, BigInt(childRecord.model_calls), BigInt(childRecord.tool_calls));
  if (profile.limits.model_calls === 0n || profile.limits.tool_calls === 0n) throw new WritingChildError('RecoveryUnavailable');
  let claimed; try {claimed = await runtime.claimResume(store, childConversationId);} catch {throw new WritingChildError('StorageUnavailable');} if (!claimed) throw new WritingChildError('RecoveryUnavailable');
  // Original writing retry deliberately supplies |_, _| Ok(()): no additional host scope rows are copied here.
  let retry; try {retry = await runtime.createRetrySubmission(store, childConversationId, record, async () => {});} catch {await runtime.releaseResume(store, childConversationId); throw new WritingChildError('RecoverySubmissionUnavailable');}
  const receipt: WritingSubmissionReceipt = {conversation_id: childConversationId, request_id: retry.request_id, manuscript_id: manuscriptId}; let prepared;
  try {prepared = await service.restore(models, receipt);} catch {await runtime.releaseResume(store, childConversationId); throw new WritingChildError('RecoveryRestoreUnavailable');}
  const confirmation: WritingExecutionConfirmation = {receipt, contextSnapshotId: retry.context_snapshot_id, model: structuredClone(retry.input.model)}; let admission;
  try {admission = await service.startConfirmed(sessions, prepared, confirmation, profile);} catch (cause) {
    await runtime.releaseResume(store, childConversationId);
    if (cause instanceof WritingStartError) {if (cause.kind === 'Mismatch') throw new WritingChildError('RecoveryValidationUnavailable'); if (cause.kind === 'Preparation') throw new WritingChildError('RecoveryRestoreUnavailable'); if (cause.kind === 'Model') throw new WritingChildError('RecoveryModelUnavailable'); if (cause.kind === 'Run' && cause.original instanceof SubmissionRunError && cause.original.kind === 'Session' && cause.original.original instanceof AgentServiceError && cause.original.original.kind === 'NotOpen') throw new WritingChildError('RecoveryTurnUnavailable');}
    throw new WritingChildError('RecoveryAdmissionUnavailable');
  }
  if (admission.kind !== 'Started') {await runtime.releaseResume(store, childConversationId); throw new WritingChildError('RecoveryAdmissionUnavailable');}
  try {runtime.trackStartedAfterRestart(store, sessions, parentConversationId as ConversationId, childConversationId, admission.owned);} catch {throw new WritingChildError('RecoveryTrackingUnavailable');}
  return {schemaVersion: 1, childConversationId, requestId: retry.request_id, turnId: retry.turn_id, contextSnapshotId: retry.context_snapshot_id};
}
