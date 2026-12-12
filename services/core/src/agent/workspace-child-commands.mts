import { isJsonObject } from '@research-assistant/agent-core/primitives';
// Original core/agent/workspace_child_commands, c54f796. Children use the ordinary frozen workspace submission/runner.
import { randomUUID } from 'node:crypto';
import { defineSerde } from '@research-assistant/workbench-backend-sdk/serde';
import { decodeJsonValue, type JsonValue } from '@research-assistant/workbench-backend-sdk/json-wire';
import { childSubmissionRequestId, type CatalogError, type ConversationId } from '@research-assistant/agent-core/conversation';
import { SpawnRequest, validateChild } from '@research-assistant/agent-core/subtasks';
import { withCallBudget } from '@research-assistant/agent-core/runner';
import type { AppStore } from '../storage/index.mts';
import { ChildSubmissionIntent } from '../data-interface/sql-immediate/child-submission-write.mts';
import { executionModeForModel, executionProfileForHost, type AgentExecutionProfile } from './execution-profile.mts';
import { AgentHost, type AgentModelResolver } from './model.mts';
import { SqliteSubmissionStore } from './repository/submissions.mts';
import type { SqliteConversationCatalog } from './repository/catalog.mts';
import { AgentServiceError, SubmissionRunError, type AgentSessionService } from './service.mts';
import { WorkspaceStartError, type WorkspaceSubmissionService, type WorkspaceSubmissionReceipt, type WorkspaceExecutionConfirmation } from './workspace-submission.mts';
import * as childCreation from './child-creation.mts';
import * as childSubmission from './child-submission.mts';
import * as childArchive from './child-archive.mts';
import * as runtime from './child-runtime.mts';
import { CatalogMutationCommandError } from './catalog-commands.mts';

export interface Request {
  parentConversationId: string;
  parentTurnId: string;
  resourceId: string;
  prompt: string;
  approvedServers: ReadonlySet<string>;
}
export const RequestSerde = defineSerde<Request>({
  kind: 'transform',
  shape: {
    kind: 'struct',
    denyUnknown: true,
    fields: {
      parentConversationId: { shape: { kind: 'uuid' } },
      parentTurnId: { shape: { kind: 'uuid' } },
      resourceId: { shape: { kind: 'uuid' } },
      prompt: { shape: { kind: 'string' } },
      approvedServers: { shape: { kind: 'array', item: { kind: 'string' } }, default: [] },
    },
  },
  decode(value) {
    const v = value as Omit<Request, 'approvedServers'> & {
      approvedServers: readonly string[];
    };
    return { ...v, approvedServers: new Set(v.approvedServers) };
  },
  encode(value) {
    const v = value as Request;
    return { ...v, approvedServers: [...v.approvedServers] };
  },
});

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
export type ErrorKind = 'InvalidRequest' | 'ParentNotRunning' | 'ParentNotFound' | 'StorageUnavailable' | 'CatalogMutation' | 'ChildSubmissionUnconfirmed' | 'ArchiveMutation' | 'ChildTrackingUnconfirmed' | 'ExecutionUnavailable' | 'RecoveryUnavailable' | 'RecoveryRestoreUnavailable' | 'RecoveryAdmissionUnavailable' | 'RecoveryTrackingUnavailable' | 'RecoveryParentBindingUnavailable' | 'RecoveryChildBindingUnavailable' | 'RecoveryTaskUnavailable' | 'RecoverySubmissionUnavailable' | 'RecoveryContextUnavailable' | 'RecoveryTurnUnavailable' | 'RecoveryValidationUnavailable' | 'RecoveryModelUnavailable' | 'ChildPreparationUnavailable' | 'ChildAdmissionUnavailable' | 'ChildTrackingUnavailable';

export class WorkspaceChildError extends Error {
  readonly original: childCreation.CreationFailure | childSubmission.SubmissionFailure | childArchive.ArchiveFailure | runtime.TrackingFailure | null;
  constructor(readonly kind: ErrorKind, original: unknown = null) {
    if (original !== null && !(original instanceof childCreation.CreationFailure || original instanceof childSubmission.SubmissionFailure || original instanceof childArchive.ArchiveFailure || original instanceof runtime.TrackingFailure)) {
      throw original;
    }
    super(original instanceof Error ? original.message : kind);
    this.name = 'WorkspaceChildError';
    this.original = original;
  }
  toJSON(): Record<string, JsonValue> {
    const code = this.kind[0]!.toLowerCase() + this.kind.slice(1);
    switch (this.kind) {
      case 'CatalogMutation': return {
        code,
        ...objectFields(decodeJsonValue(childCreation.CreationFailureSerde.encode(this.original as childCreation.CreationFailure))),
      };
      case 'ChildSubmissionUnconfirmed': return {
        code,
        ...objectFields(decodeJsonValue(childSubmission.SubmissionFailureSerde.encode(this.original as childSubmission.SubmissionFailure))),
      };
      case 'ArchiveMutation': return {
        code,
        ...objectFields(decodeJsonValue(childArchive.ArchiveFailureSerde.encode(this.original as childArchive.ArchiveFailure))),
      };
      case 'ChildTrackingUnconfirmed': return {
        code,
        ...objectFields(decodeJsonValue(runtime.TrackingFailureSerde.encode(this.original as runtime.TrackingFailure))),
      };
      default: return { code };
    }
  }
}

function objectFields(value: JsonValue): Record<string, JsonValue> {
  if (!isJsonObject(value)) {
    throw new globalThis.Error('serialized child failure must be an object');
  }
  return value;
}
export { WorkspaceChildError as Error };
export const ErrorSerde = defineSerde<WorkspaceChildError>({
  kind: 'custom',
  read() {
    throw new Error('workspace child error is serialize-only');
  },
  write(value) {
    return (value as WorkspaceChildError).toJSON();
  },
});
export const agentSpawnWorkspaceChild = (store: AppStore, catalog: SqliteConversationCatalog, service: WorkspaceSubmissionService, models: AgentModelResolver, sessions: AgentSessionService, request: Request): Promise<Response> => spawnWorkspaceChild(store, catalog, service, models, sessions, request);

export async function spawnWorkspaceChild(store: AppStore, catalog: SqliteConversationCatalog, service: WorkspaceSubmissionService, models: AgentModelResolver, sessions: AgentSessionService, request: Request): Promise<Response> {
  return spawnWorkspaceChildWithId(store, catalog, service, models, sessions, request, randomUUID());
}

async function readParentBindingKind(store: AppStore, conversationId: string, resourceId: string): Promise<string | null> {
  const guard = await store.connection();
  try {
    const row = await guard.raw.get('select resource_kind from agent_conversation_bindings where conversation_id=?1 and resource_id=?2 limit 1', [conversationId, resourceId]) as {
      resource_kind?: unknown;
    } | undefined;
    return typeof row?.resource_kind === 'string' ? row.resource_kind : null;
  } finally {
    await guard.close();
  }
}

export async function spawnWorkspaceChildWithId(store: AppStore, catalog: SqliteConversationCatalog, service: WorkspaceSubmissionService, models: AgentModelResolver, sessions: AgentSessionService, request: Request, childId: string): Promise<Response> {
  const parent = request.parentConversationId as ConversationId;
  let active;
  try {
    active = sessions.tasks().hasActive(parent);
  } catch {
    throw new WorkspaceChildError('ExecutionUnavailable');
  }
  if (!active)
    throw new WorkspaceChildError('ParentNotRunning');
  const bindingKind = await readParentBindingKind(store, request.parentConversationId, request.resourceId).catch((): never => {
    throw new WorkspaceChildError('StorageUnavailable');
  });
  if (bindingKind === null)
    throw new WorkspaceChildError('ParentNotFound');
  try {
    await catalog.read(parent, { kind: bindingKind, resourceId: request.resourceId });
  } catch (cause) {
    throw new WorkspaceChildError((cause as CatalogError).code === 'NotFound' ? 'ParentNotFound' : 'StorageUnavailable');
  }
  const submissions = SqliteSubmissionStore.forApp(store);
  let parentRecord;
  try {
    parentRecord = await submissions.getByTurn(request.parentConversationId, request.parentTurnId);
  } catch {
    throw new WorkspaceChildError('ParentNotFound');
  }
  if (parentRecord.conversation_id !== request.parentConversationId) {
    throw new WorkspaceChildError('InvalidRequest');
  }
  // As in the original, the renderer's approvedServers is not authority: use the parent's installed, rechecked runtime.
  await using selectedMcp = await runtime.mcpRuntimeForConversation(store, sessions, request.parentConversationId);
  const approved = selectedMcp?.approvedServers() ?? new Set<string>();
  const spawn = new SpawnRequest({
    prompt: request.prompt,
    context_snapshot_id: parentRecord.context_snapshot_id,
    model_calls: 1n,
    tool_calls: 1n,
    approved_servers: approved,
  });
  try {
    spawn.validate();
  } catch {
    throw new WorkspaceChildError('InvalidRequest');
  }
  const creation = childCreation.intent(childId, { kind: bindingKind, resourceId: request.resourceId }, childCreation.Host.Workspace);
  try {
    await childCreation.create(catalog, creation);
  } catch (cause) {
    throw new WorkspaceChildError('CatalogMutation', cause);
  }
  const requestId = childSubmissionRequestId(childId);
  const input = { ...structuredClone(parentRecord.input), text: spawn.prompt };
  const intent = new ChildSubmissionIntent(request.parentConversationId, childId, requestId, structuredClone(creation.binding), input);
  const operation = intent.operation();
  let childRecord;
  try {
    childRecord = await catalog.prepareChildSubmission(intent);
  } catch (cause) {
    if (childSubmission.uncertain(cause)) {
      throw new WorkspaceChildError('ChildSubmissionUnconfirmed', new childSubmission.SubmissionFailure(childId, requestId, operation, CatalogMutationCommandError.from(cause)));
    }
    try {
      await childArchive.archiveUnsubmitted(store, catalog, childId, requestId);
    } catch (archive) {
      throw new WorkspaceChildError('ArchiveMutation', archive);
    }
    throw new WorkspaceChildError('StorageUnavailable');
  }
  let profile: AgentExecutionProfile;
  try {
    profile = executionProfileForHost(childRecord.input.model, executionModeForModel(childRecord.input.model, childRecord.input.reasoningEffort), AgentHost.Writing).withSubmissionCompaction(childRecord.input);
  } catch {
    try {
      await runtime.failAndArchive(store, catalog, childId, requestId);
    } catch (cause) {
      throw new WorkspaceChildError('ArchiveMutation', cause);
    }
    throw new WorkspaceChildError('ExecutionUnavailable');
  }
  let bounds;
  try {
    bounds = await runtime.resolveParentBounds(store, request.parentConversationId, parentRecord.context_snapshot_id, profile.limits);
  } catch {
    try {
      await runtime.failAndArchive(store, catalog, childId, requestId);
    } catch (cause) {
      throw new WorkspaceChildError('ArchiveMutation', cause);
    }
    throw new WorkspaceChildError('ExecutionUnavailable');
  }
  const childModelCalls = spawn.model_calls < bounds.model_calls ? spawn.model_calls : bounds.model_calls;
  const childToolCalls = spawn.tool_calls < bounds.tool_calls ? spawn.tool_calls : bounds.tool_calls;
  profile.limits = withCallBudget(profile.limits, childModelCalls, childToolCalls);
  const [parentSpec, childSpec] = runtime.boundedSpecs({
    parent_conversation_id: request.parentConversationId,
    child_conversation_id: childId,
    parent_context_snapshot_id: parentRecord.context_snapshot_id,
    child_context_snapshot_id: childRecord.context_snapshot_id,
    parent_depth: bounds.depth,
    parent_model_calls: bounds.model_calls,
    parent_tool_calls: bounds.tool_calls,
    child_model_calls: childModelCalls,
    child_tool_calls: childToolCalls,
    parent_approved_servers: new Set(spawn.approved_servers),
    child_approved_servers: new Set(spawn.approved_servers),
  });
  try {
    validateChild(parentSpec, childSpec);
  } catch {
    try {
      await runtime.failAndArchive(store, catalog, childId, requestId);
    } catch (cause) {
      throw new WorkspaceChildError('ArchiveMutation', cause);
    }
    throw new WorkspaceChildError('ExecutionUnavailable');
  }
  try {
    await runtime.persistRunning(store, childSpec);
  } catch {
    try {
      await runtime.failAndArchive(store, catalog, childId, requestId);
    } catch (cause) {
      throw new WorkspaceChildError('ArchiveMutation', cause);
    }
    throw new WorkspaceChildError('StorageUnavailable');
  }
  let prepared;
  try {
    prepared = await service.restore(models, {
      conversation_id: childId,
      request_id: requestId,
      resource_id: request.resourceId,
    });
  } catch {
    try {
      await runtime.failAndArchive(store, catalog, childId, requestId);
    } catch (cause) {
      throw new WorkspaceChildError('ArchiveMutation', cause);
    }
    throw new WorkspaceChildError('ChildPreparationUnavailable');
  }
  const confirmation: WorkspaceExecutionConfirmation = {
    receipt: {
      conversation_id: childId,
      request_id: requestId,
      resource_id: request.resourceId,
    },
    contextSnapshotId: childRecord.context_snapshot_id,
    model: structuredClone(childRecord.input.model),
  };
  let admission;
  try {
    admission = await service.startConfirmed(sessions, prepared, confirmation, profile);
  } catch {
    try {
      await runtime.failAndArchive(store, catalog, childId, requestId);
    } catch (cause) {
      throw new WorkspaceChildError('ArchiveMutation', cause);
    }
    throw new WorkspaceChildError('ChildAdmissionUnavailable');
  }
  if (admission.kind !== 'Started') {
    try {
      await runtime.failAndArchive(store, catalog, childId, requestId);
    } catch (cause) {
      throw new WorkspaceChildError('ArchiveMutation', cause);
    }
    throw new WorkspaceChildError('ExecutionUnavailable');
  }
  const owned = admission.owned;
  const tracking = new runtime.TrackingFailure(childId, requestId, owned.turn_id, childRecord.context_snapshot_id);
  try {
    runtime.trackStarted(store, sessions, parent, childId, owned);
  } catch {
    throw new WorkspaceChildError('ChildTrackingUnconfirmed', tracking);
  }
  return {
    schemaVersion: 1,
    childConversationId: childId,
    requestId,
    turnId: childRecord.turn_id,
    contextSnapshotId: childRecord.context_snapshot_id,
  };
}
export const agentResumeWorkspaceChild = (store: AppStore, catalog: SqliteConversationCatalog, service: WorkspaceSubmissionService, models: AgentModelResolver, sessions: AgentSessionService, parentConversationId: string, childConversationId: string, resourceId: string): Promise<Response> => resumeWorkspaceChild(store, catalog, service, models, sessions, parentConversationId, childConversationId, resourceId);

export async function resumeWorkspaceChild(store: AppStore, catalog: SqliteConversationCatalog, service: WorkspaceSubmissionService, models: AgentModelResolver, sessions: AgentSessionService, parentConversationId: string, childConversationId: string, resourceId: string): Promise<Response> {
  let childRecord, record;
  let bindingKind: string;
  try {
    const found = await readParentBindingKind(store, parentConversationId, resourceId);
    if (found === null) {
      throw new WorkspaceChildError('RecoveryParentBindingUnavailable');
    }
    bindingKind = found;
  } catch (cause) {
    if (cause instanceof WorkspaceChildError)
      throw cause;
    throw new WorkspaceChildError('RecoveryParentBindingUnavailable');
  }
  try {
    [childRecord, record] = await runtime.prepareResume(store, catalog, parentConversationId, childConversationId, { kind: bindingKind, resourceId });
  } catch (cause) {
    const codes = {
      ParentBinding: 'RecoveryParentBindingUnavailable',
      ChildBinding: 'RecoveryChildBindingUnavailable',
      Task: 'RecoveryTaskUnavailable',
      Submission: 'RecoverySubmissionUnavailable',
      ContextSnapshot: 'RecoveryContextUnavailable',
      InvalidIdentity: 'RecoveryUnavailable',
    } as const;
    throw new WorkspaceChildError(codes[(cause as runtime.ResumePreparationError).kind]);
  }
  let profile: AgentExecutionProfile;
  try {
    profile = executionProfileForHost(record.input.model, executionModeForModel(record.input.model, record.input.reasoningEffort), AgentHost.Writing).withSubmissionCompaction(record.input);
  } catch {
    throw new WorkspaceChildError('ExecutionUnavailable');
  }
  profile.limits = withCallBudget(profile.limits, BigInt(childRecord.model_calls), BigInt(childRecord.tool_calls));
  if (profile.limits.model_calls === 0n || profile.limits.tool_calls === 0n) {
    throw new WorkspaceChildError('RecoveryUnavailable');
  }
  let claimed;
  try {
    claimed = await runtime.claimResume(store, childConversationId);
  } catch {
    throw new WorkspaceChildError('StorageUnavailable');
  }
  if (!claimed)
    throw new WorkspaceChildError('RecoveryUnavailable');
  // Original workspace retry deliberately supplies |_, _| Ok(()): no additional host scope rows are copied here.
  let retry;
  try {
    retry = await runtime.createRetrySubmission(store, childConversationId, record, async () => { });
  } catch {
    await runtime.releaseResume(store, childConversationId);
    throw new WorkspaceChildError('RecoverySubmissionUnavailable');
  }
  const receipt: WorkspaceSubmissionReceipt = {
    conversation_id: childConversationId,
    request_id: retry.request_id,
    resource_id: resourceId,
  };
  let prepared;
  try {
    prepared = await service.restore(models, receipt);
  } catch {
    await runtime.releaseResume(store, childConversationId);
    throw new WorkspaceChildError('RecoveryRestoreUnavailable');
  }
  const confirmation: WorkspaceExecutionConfirmation = {
    receipt,
    contextSnapshotId: retry.context_snapshot_id,
    model: structuredClone(retry.input.model),
  };
  let admission;
  try {
    admission = await service.startConfirmed(sessions, prepared, confirmation, profile);
  } catch (cause) {
    await runtime.releaseResume(store, childConversationId);
    if (cause instanceof WorkspaceStartError) {
      if (cause.kind === 'Mismatch') {
        throw new WorkspaceChildError('RecoveryValidationUnavailable');
      }
      if (cause.kind === 'Preparation') {
        throw new WorkspaceChildError('RecoveryRestoreUnavailable');
      }
      if (cause.kind === 'Model') {
        throw new WorkspaceChildError('RecoveryModelUnavailable');
      }
      if (cause.kind === 'Run' && cause.original instanceof SubmissionRunError && cause.original.kind === 'Session' && cause.original.original instanceof AgentServiceError && cause.original.original.kind === 'NotOpen') {
        throw new WorkspaceChildError('RecoveryTurnUnavailable');
      }
    }
    throw new WorkspaceChildError('RecoveryAdmissionUnavailable');
  }
  if (admission.kind !== 'Started') {
    await runtime.releaseResume(store, childConversationId);
    throw new WorkspaceChildError('RecoveryAdmissionUnavailable');
  }
  try {
    runtime.trackStartedAfterRestart(store, sessions, parentConversationId as ConversationId, childConversationId, admission.owned);
  } catch {
    throw new WorkspaceChildError('RecoveryTrackingUnavailable');
  }
  return {
    schemaVersion: 1,
    childConversationId,
    requestId: retry.request_id,
    turnId: retry.turn_id,
    contextSnapshotId: retry.context_snapshot_id,
  };
}
