// Original agent/note_child_commands.rs, c54f796: copy the exact frozen input; never widen via mutable Note reread.
import { randomUUID } from 'node:crypto';
import { defineSerde, type Shape } from '@research-assistant/workbench-backend-sdk/serde';
import { decodeJsonValue, type JsonValue } from '@research-assistant/workbench-backend-sdk/json-wire';
import { isNilUuid, rustTrim } from '@research-assistant/agent-core/primitives';
import { childSubmissionRequestId, type ConversationBinding, type CatalogError } from '@research-assistant/agent-core/conversation';
import type { ModelIdentity } from '@research-assistant/agent-core/protocol';
import { validateChild } from '@research-assistant/agent-core/subtasks';
import type { AppStore } from '../storage/index.mts';
import { ChildSubmissionIntent } from '../data-interface/sql-immediate/child-submission-write.mts';
import { ArchiveCommandError } from './catalog-commands.mts';
import { executionModeForModel, executionProfileForHost, type AgentExecutionMode } from './execution-profile.mts';
import type { AgentModelResolver } from './model.mts';
import * as startOwner from './note-start.mts';
import * as readingStart from './linked-note-start.mts';
import type { SqliteConversationCatalog } from './repository/catalog.mts';
import { SqliteSubmissionStore } from './repository/submissions.mts';
import type { AgentSessionService, SubmissionAdmission } from './service.mts';
import * as creation from './child-creation.mts';
import * as runtime from './child-runtime.mts';
import { SubmissionFailure, uncertain } from './child-submission.mts';
import { archiveUnsubmitted, ArchiveFailure } from './child-archive.mts';

export interface Request {
  parentConversationId: string;
  parentTurnId: string;
  pageId: string;
  prompt: string;
  approvedServers: ReadonlySet<string>;
}

export interface ReadingRequest {
  parentConversationId: string;
  parentTurnId: string;
  readingNoteId: string;
  prompt: string;
  approvedServers: ReadonlySet<string>;
}
const requestShape = (id: 'pageId' | 'readingNoteId'): Shape => ({
  kind: 'struct',
  denyUnknown: true,
  fields: {
    parentConversationId: { shape: { kind: 'uuid' } },
    parentTurnId: { shape: { kind: 'uuid' } },
    [id]: { shape: { kind: 'uuid' } },
    prompt: { shape: { kind: 'string' } },
    approvedServers: { shape: { kind: 'array', item: { kind: 'string' } }, default: [] },
  },
});
export const RequestSerde = defineSerde<Request>({
  kind: 'transform',
  shape: requestShape('pageId'),
  decode(value) {
    const request = value as Omit<Request, 'approvedServers'> & {
      approvedServers: readonly string[];
    };
    return { ...request, approvedServers: new Set(request.approvedServers) };
  },
  encode(value) {
    const request = value as Request;
    return { ...request, approvedServers: [...request.approvedServers] };
  },
});
export const ReadingRequestSerde = defineSerde<ReadingRequest>({
  kind: 'transform',
  shape: requestShape('readingNoteId'),
  decode(value) {
    const request = value as Omit<ReadingRequest, 'approvedServers'> & {
      approvedServers: readonly string[];
    };
    return { ...request, approvedServers: new Set(request.approvedServers) };
  },
  encode(value) {
    const request = value as ReadingRequest;
    return { ...request, approvedServers: [...request.approvedServers] };
  },
});

export class ChildResource {
  private constructor(readonly kind: 'page' | 'reading', private readonly resourceId: string) { }
  static Page(id: string): ChildResource {
    return new ChildResource('page', id);
  }
  static Reading(id: string): ChildResource {
    return new ChildResource('reading', id);
  }
  id(): string {
    return this.resourceId;
  }
  binding(): ConversationBinding {
    return {
      kind: this.kind === 'page' ? 'note' : 'readingNote',
      resourceId: this.resourceId,
    };
  }
}

interface SpawnChild {
  parentConversationId: string;
  parentTurnId: string;
  resource: ChildResource;
  prompt: string;
  approvedServers: ReadonlySet<string>;
}

interface StartChild {
  conversationId: string;
  requestId: string;
  resource: ChildResource;
  contextSnapshotId: string;
  model: ModelIdentity;
  mode: AgentExecutionMode;
  modelCalls: bigint;
  toolCalls: bigint;
}

export interface Response {
  schemaVersion: number;
  childConversationId: string;
  requestId: string;
  turnId: string;
  contextSnapshotId: string;
}
export const ResponseSerde = defineSerde<Response>({
  kind: 'struct',
  denyUnknown: false,
  fields: {
    schemaVersion: { shape: { kind: 'u8' } },
    childConversationId: { shape: { kind: 'uuid' } },
    requestId: { shape: { kind: 'uuid' } },
    turnId: { shape: { kind: 'uuid' } },
    contextSnapshotId: { shape: { kind: 'uuid' } },
  },
});

export class Error extends globalThis.Error {
  constructor(readonly kind: 'InvalidRequest' | 'ParentNotRunning' | 'ParentNotFound' | 'StorageUnavailable' | 'CatalogMutation' | 'ChildSubmissionUnconfirmed' | 'ArchiveMutation' | 'ChildTrackingUnconfirmed' | 'ExecutionUnavailable' | 'RecoveryUnavailable', readonly detail: creation.CreationFailure | SubmissionFailure | ArchiveFailure | runtime.TrackingFailure | null = null) {
    super(kind);
    this.name = 'NoteChildError';
  }
  toJSON(): JsonValue {
    const code = this.kind.slice(0, 1).toLowerCase() + this.kind.slice(1);
    if (this.kind === 'CatalogMutation') {
      return { code, ...(this.detail as creation.CreationFailure).toJSON() };
    }
    if (this.kind === 'ChildSubmissionUnconfirmed') {
      return { code, ...(this.detail as SubmissionFailure).toJSON() };
    }
    if (this.kind === 'ArchiveMutation') {
      return { code, ...(this.detail as ArchiveFailure).toJSON() };
    }
    if (this.kind === 'ChildTrackingUnconfirmed') {
      return { code, ...(this.detail as runtime.TrackingFailure).toJSON() };
    }
    return { code };
  }
}
export const ErrorSerde = defineSerde<Error>({
  kind: 'custom',
  read() {
    throw new globalThis.Error('note child error is serialize-only');
  },
  write(value) {
    return (value as Error).toJSON();
  },
});
export const agentSpawnNoteChild = (store: AppStore, catalog: SqliteConversationCatalog, models: AgentModelResolver, sessions: AgentSessionService, request: Request): Promise<Response> => spawnNoteChild(store, catalog, models, sessions, request);
export const agentSpawnReadingNoteChild = (store: AppStore, catalog: SqliteConversationCatalog, models: AgentModelResolver, sessions: AgentSessionService, request: ReadingRequest): Promise<Response> => spawnReadingNoteChild(store, catalog, models, sessions, request);
export const spawnNoteChild = (store: AppStore, catalog: SqliteConversationCatalog, models: AgentModelResolver, sessions: AgentSessionService, request: Request): Promise<Response> => spawnNoteChildWithId(store, catalog, models, sessions, request, randomUUID());
export const spawnNoteChildWithId = (store: AppStore, catalog: SqliteConversationCatalog, models: AgentModelResolver, sessions: AgentSessionService, request: Request, child: string): Promise<Response> => spawnChild(store, catalog, models, sessions, { ...request, resource: ChildResource.Page(request.pageId) }, child);
export const spawnReadingNoteChild = (store: AppStore, catalog: SqliteConversationCatalog, models: AgentModelResolver, sessions: AgentSessionService, request: ReadingRequest): Promise<Response> => spawnLinkedNoteChildWithId(store, catalog, models, sessions, request, randomUUID());
export const spawnLinkedNoteChildWithId = (store: AppStore, catalog: SqliteConversationCatalog, models: AgentModelResolver, sessions: AgentSessionService, request: ReadingRequest, child: string): Promise<Response> => spawnChild(store, catalog, models, sessions, { ...request, resource: ChildResource.Reading(request.readingNoteId) }, child);

async function cleanup(operation: () => Promise<void>): Promise<void> {
  try {
    await operation();
  } catch (cause) {
    if (!(cause instanceof ArchiveFailure))
      throw cause;
    throw new Error('ArchiveMutation', cause);
  }
}

async function spawnChild(store: AppStore, catalog: SqliteConversationCatalog, models: AgentModelResolver, sessions: AgentSessionService, request: SpawnChild, child: string): Promise<Response> {
  if (isNilUuid(request.resource.id()) || rustTrim(request.prompt) === '') {
    throw new Error('InvalidRequest');
  }
  await using selectedMcp = await runtime.mcpRuntimeForConversation(store, sessions, request.parentConversationId);
  const approved = selectedMcp?.approvedServers() ?? new Set<string>();
  let active;
  try {
    active = sessions.tasks().hasActive(request.parentConversationId);
  } catch {
    throw new Error('ExecutionUnavailable');
  }
  if (!active)
    throw new Error('ParentNotRunning');
  try {
    await catalog.read(request.parentConversationId, request.resource.binding());
  } catch (cause) {
    throw new Error((cause as CatalogError).code === 'NotFound' ? 'ParentNotFound' : 'StorageUnavailable');
  }
  let parentRecord;
  try {
    parentRecord = await SqliteSubmissionStore.forApp(store).getByTurn(request.parentConversationId, request.parentTurnId);
  } catch {
    throw new Error('ParentNotFound');
  }
  if (parentRecord.conversation_id !== request.parentConversationId) {
    throw new Error('InvalidRequest');
  }
  const command = creation.intent(child, request.resource.binding(), creation.Host.Note);
  try {
    await creation.create(catalog, command);
  } catch (cause) {
    if (!(cause instanceof creation.CreationFailure))
      throw cause;
    throw new Error('CatalogMutation', cause);
  }
  const requestId = childSubmissionRequestId(child);
  const input = { ...structuredClone(parentRecord.input), text: request.prompt };
  const intent = new ChildSubmissionIntent(request.parentConversationId, child, requestId, command.binding, input);
  const operation = intent.operation();
  let record;
  try {
    record = await catalog.prepareChildSubmission(intent);
  } catch (cause) {
    if (uncertain(cause)) {
      throw new Error('ChildSubmissionUnconfirmed', new SubmissionFailure(child, requestId, operation, ArchiveCommandError.from(cause)));
    }
    await cleanup(() => archiveUnsubmitted(store, catalog, child, requestId));
    throw new Error('StorageUnavailable');
  }
  const mode = executionModeForModel(record.input.model, record.input.reasoningEffort);
  let profile;
  try {
    profile = executionProfileForHost(record.input.model, mode, 'Notes').withSubmissionCompaction(record.input);
  } catch {
    await cleanup(() => runtime.failAndArchive(store, catalog, child, requestId));
    throw new Error('ExecutionUnavailable');
  }
  let bounds;
  try {
    bounds = await runtime.resolveParentBounds(store, request.parentConversationId, parentRecord.context_snapshot_id, profile.limits);
  } catch {
    await cleanup(() => runtime.failAndArchive(store, catalog, child, requestId));
    throw new Error('ExecutionUnavailable');
  }
  const [parentSpec, childSpec] = runtime.boundedSpecs({
    parent_conversation_id: request.parentConversationId,
    child_conversation_id: child,
    parent_context_snapshot_id: parentRecord.context_snapshot_id,
    child_context_snapshot_id: record.context_snapshot_id,
    parent_depth: bounds.depth,
    parent_model_calls: bounds.model_calls,
    parent_tool_calls: bounds.tool_calls,
    child_model_calls: bounds.model_calls < 1n ? bounds.model_calls : 1n,
    child_tool_calls: bounds.tool_calls < 1n ? bounds.tool_calls : 1n,
    parent_approved_servers: approved,
    child_approved_servers: approved,
  });
  try {
    validateChild(parentSpec, childSpec);
    await runtime.persistRunning(store, childSpec);
  } catch {
    await cleanup(() => runtime.failAndArchive(store, catalog, child, requestId));
    throw new Error('StorageUnavailable');
  }
  let admitted;
  try {
    admitted = await startBoundedChild(store, models, sessions, {
      conversationId: child,
      requestId,
      resource: request.resource,
      contextSnapshotId: record.context_snapshot_id,
      model: record.input.model,
      mode,
      modelCalls: childSpec.model_calls,
      toolCalls: childSpec.tool_calls,
    });
  } catch {
    await cleanup(() => runtime.failAndArchive(store, catalog, child, requestId));
    throw new Error('ExecutionUnavailable');
  }
  if (admitted.kind !== 'Started') {
    await cleanup(() => runtime.failAndArchive(store, catalog, child, requestId));
    throw new Error('ExecutionUnavailable');
  }
  const tracking = new runtime.TrackingFailure(child, requestId, admitted.owned.turn_id, record.context_snapshot_id);
  try {
    runtime.trackStarted(store, sessions, request.parentConversationId, child, admitted.owned);
  } catch {
    throw new Error('ChildTrackingUnconfirmed', tracking);
  }
  return {
    schemaVersion: 1,
    childConversationId: child,
    requestId,
    turnId: record.turn_id,
    contextSnapshotId: record.context_snapshot_id,
  };
}

async function startBoundedChild(store: AppStore, models: AgentModelResolver, sessions: AgentSessionService, request: StartChild): Promise<SubmissionAdmission> {
  return request.resource.kind === 'page' ? startOwner.startBounded(store, models, sessions, {
    conversationId: request.conversationId,
    requestId: request.requestId,
    pageId: request.resource.id(),
    contextSnapshotId: request.contextSnapshotId,
    model: request.model,
    mode: request.mode,
  }, request.modelCalls, request.toolCalls) : readingStart.startBounded(store, models, sessions, {
    conversationId: request.conversationId,
    requestId: request.requestId,
    readingNoteId: request.resource.id(),
    contextSnapshotId: request.contextSnapshotId,
    model: request.model,
    mode: request.mode,
  }, request.modelCalls, request.toolCalls);
}
export const agentResumeNoteChild = (store: AppStore, catalog: SqliteConversationCatalog, models: AgentModelResolver, sessions: AgentSessionService, parent: string, child: string, page: string): Promise<Response> => resumeNoteChild(store, catalog, models, sessions, parent, child, page);
export const agentResumeLinkedNoteChild = (store: AppStore, catalog: SqliteConversationCatalog, models: AgentModelResolver, sessions: AgentSessionService, parent: string, child: string, readingNote: string): Promise<Response> => resumeReadingNoteChild(store, catalog, models, sessions, parent, child, readingNote);
export const resumeNoteChild = (store: AppStore, catalog: SqliteConversationCatalog, models: AgentModelResolver, sessions: AgentSessionService, parent: string, child: string, page: string): Promise<Response> => resumeChild(store, catalog, models, sessions, parent, child, ChildResource.Page(page));
export const resumeReadingNoteChild = (store: AppStore, catalog: SqliteConversationCatalog, models: AgentModelResolver, sessions: AgentSessionService, parent: string, child: string, readingNote: string): Promise<Response> => resumeChild(store, catalog, models, sessions, parent, child, ChildResource.Reading(readingNote));

async function resumeChild(store: AppStore, catalog: SqliteConversationCatalog, models: AgentModelResolver, sessions: AgentSessionService, parent: string, child: string, resource: ChildResource): Promise<Response> {
  if (isNilUuid(resource.id()))
    throw new Error('InvalidRequest');
  let task, record;
  try {
    [task, record] = await runtime.prepareResume(store, catalog, parent, child, resource.binding());
  } catch {
    throw new Error('RecoveryUnavailable');
  }
  if (task.child_context_snapshot_id !== record.context_snapshot_id) {
    throw new Error('RecoveryUnavailable');
  }
  const mode = executionModeForModel(record.input.model, record.input.reasoningEffort);
  let claimed;
  try {
    claimed = await runtime.claimResume(store, child);
  } catch {
    throw new Error('StorageUnavailable');
  }
  if (!claimed)
    throw new Error('RecoveryUnavailable');
  let retry;
  try {
    retry = await runtime.createRetrySubmission(store, child, record, async () => {
      /* Original Note callback has no separately keyed business scope to copy. */
    });
  } catch {
    await runtime.releaseResume(store, child);
    throw new Error('RecoveryUnavailable');
  }
  let admitted;
  try {
    admitted = await startBoundedChild(store, models, sessions, {
      conversationId: child,
      requestId: retry.request_id,
      resource,
      contextSnapshotId: retry.context_snapshot_id,
      model: retry.input.model,
      mode,
      modelCalls: BigInt(task.model_calls),
      toolCalls: BigInt(task.tool_calls),
    });
  } catch {
    await runtime.releaseResume(store, child);
    throw new Error('ExecutionUnavailable');
  }
  if (admitted.kind !== 'Started') {
    await runtime.releaseResume(store, child);
    throw new Error('ExecutionUnavailable');
  }
  try {
    runtime.trackStartedAfterRestart(store, sessions, parent, child, admitted.owned);
  } catch {
    throw new Error('ExecutionUnavailable');
  }
  return {
    schemaVersion: 1,
    childConversationId: child,
    requestId: retry.request_id,
    turnId: retry.turn_id,
    contextSnapshotId: retry.context_snapshot_id,
  };
}
