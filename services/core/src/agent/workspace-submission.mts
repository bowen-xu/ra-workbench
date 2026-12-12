import { isJsonObject } from '@research-assistant/agent-core/primitives';
// Original native workspace submission owner. Prepared credentials never enter serialized state.
import type { AppStore } from '../storage/index.mts';
import type { Connection } from '../storage/connection.mts';
import { SubmissionError, type SubmissionInput, type SubmissionRecord } from '@research-assistant/agent-core/submission';
import type { UserInput } from '@research-assistant/agent-core/user-input';
import type { InstructionConfigPatch } from '@research-assistant/agent-core/config';
import { ModelIdentitySerde, type ModelIdentity } from '@research-assistant/agent-core/protocol';
import type { ToolCall } from '@research-assistant/agent-core/model';
import type { ToolOutput } from '@research-assistant/agent-core/runner';
import { decodeJsonValue, encodeJsonValue, type JsonValue } from '@research-assistant/workbench-backend-sdk/json-wire';
import { AgentHost, AgentModelPreparationError, type AgentModelResolver, type AgentModelSelection, type PreparedAgentModel } from './model.mts';
import type { WorkspaceContextError, WorkspaceContextRequest } from './workspace-context.mts';
import type { Resource } from './context-session/sources.mts';
import type { RetrievalSelection } from './retrieval-context.mts';
import { NativeHostError as NativeHostErrorClass } from '../runtime-plugins/native/diagnostics.mts';
import { PluginDataError } from '../data-interface/plugin-resources.mts';
import type { ContextCatalogFailure } from './context-catalog.mts';
import { WorkerRetention } from './repository/catalog/worker-retention.mts';
import * as submissions from './repository/submissions.mts';
import { SqlImmediateFailure } from '../data-interface/sql-immediate/types.mts';
import type { Failure } from '../ai/structured-resource-validation/flow.mts';
import type { NativeHostError } from '../runtime-plugins/native/diagnostics.mts';
import { sourceDiagnostic, sourceValue, type WorkspaceSourceDiagnostic } from './workspace-submission/diagnostics.mts';
import { wireRequest, prepareOwned, preparePreview, readPrepareStatus, modelForRecord } from './workspace-submission/prepare-owned.mts';
import * as compaction from './workspace-submission/compaction.mts';
import * as inputQueue from './workspace-submission/input-queue.mts';
import * as steering from './workspace-submission/steering.mts';
import { confirmBinding } from './workspace-submission/scope.mts';
import * as startObservation from './workspace-submission/start-observation.mts';
import type { WorkspacePrepareIntent } from '../data-interface/sql-immediate/workspace-prepare/types.mts';
import { anchorWorkspaceId } from './workspace-scope.mts';
import type { Intent as WorkspaceStartIntent } from './repository/workspace-start-inspection.mts';
import type { QueueEditIntent } from '../data-interface/sql-immediate/queue-edit/types.mts';
import type { SteeringInput, SteeringScope } from '@research-assistant/agent-core/steering';
import { WORKSPACE_SUBMISSION_SQL as SQL } from './workspace-submission/original-sql.mts';

export { WorkspaceFailure } from './workspace-submission/diagnostics.mts';
export type { WorkspaceSourceDiagnostic } from './workspace-submission/diagnostics.mts';
export { workerFailure as prepareWorkerFailure } from './workspace-submission/prepare-owned.mts';
export { readIn as readCompactionRevisionIn, checkPrepareIn as checkCompactionPrepareIn, freezeIn as freezeCompactionIn } from './workspace-submission/compaction.mts';
export type { PreparedWorkspaceCompaction } from './workspace-submission/compaction.mts';
export { materializeSubmissionWithContext } from './workspace-submission/preparation.mts';
export type { FrozenWorkspaceModel } from './workspace-submission/preparation.mts';
export { compactionToolCatalog } from './workspace-submission/compaction-tools.mts';
export { WorkspaceQueuePreviewError } from './workspace-submission/queue-preview.mts';
export { WorkspaceStartError } from './workspace-submission/execution.mts';
export type { WorkspaceExecutionConfirmation, WorkspaceExecutionProfile } from './workspace-submission/execution.mts';
export * as workspace from './workspace-submission/workspace.mts';
import * as workspacePart0 from './workspace-submission/execution.mts';
import * as workspacePart1 from './workspace-submission/queue-preview.mts';
import * as workspacePart2 from './workspace-submission/queue-preview/cancel.mts';
import * as workspacePart3 from './workspace-submission/queue-preview/prepare.mts';
import * as workspacePart4 from './workspace-submission/queued-compaction.mts';
import * as workspacePart5 from './workspace-submission/workspace.mts';
import * as workspacePart6 from './workspace-submission/workspace/application-rollback-check.mts';
import * as workspacePart7 from './workspace-submission/workspace/application.mts';
import * as workspacePart8 from './workspace-submission/workspace/apply-disk.mts';
import * as workspacePart9 from './workspace-submission/workspace/apply-editor.mts';
import * as workspacePart10 from './workspace-submission/workspace/consent.mts';
import * as workspacePart11 from './workspace-submission/workspace/frozen-review.mts';
import * as workspacePart12 from './workspace-submission/workspace/preflight.mts';
import * as workspacePart13 from './workspace-submission/workspace/publication.mts';
import * as workspacePart14 from './workspace-submission/workspace/reconcile-added.mts';
import * as workspacePart15 from './workspace-submission/workspace/restore-editor.mts';
import * as workspacePart16 from './workspace-submission/workspace/review.mts';
import * as workspacePart17 from './workspace-submission/workspace/rollback-plan.mts';
import * as workspacePart18 from './workspace-submission/workspace/rollback-removed.mts';
import * as workspacePart19 from './workspace-submission/workspace/undo-disk.mts';
import * as workspacePart20 from './workspace-submission/workspace/undo-editor.mts';
import * as workspacePart21 from './workspace-submission/workspace/undo-preparation.mts';
import * as workspacePart22 from './workspace-submission/workspace/undo-preview.mts';
import * as workspacePart23 from './workspace-submission/workspace/undo-reconcile.mts';
import * as workspacePart24 from './workspace-submission/workspace/undo-restore-editor.mts';
import * as workspacePart25 from './workspace-submission/workspace/undo-resume.mts';
import * as workspacePart26 from './workspace-submission/workspace/undo-rollback-plan.mts';
import * as workspacePart27 from './workspace-submission/workspace/undo-rollback.mts';

type WithoutService<T extends readonly unknown[]> = T extends readonly [unknown, ...infer Rest] ? Rest : never;

export interface WorkspaceSubmissionReceipt {
  conversation_id: string;
  request_id: string;
  resource_id: string;
}

export interface WorkspaceSubmissionRequest {
  conversationId: string;
  requestId: string;
  text: string;
  userInput: UserInput[];
  context: WorkspaceContextRequest;
  resources: Resource[];
  retrieval: RetrievalSelection | null;
  model: AgentModelSelection | null;
  sessionConfig: InstructionConfigPatch | null;
  turnConfig: InstructionConfigPatch | null;
}
/** In-memory native model capability; deliberately has no JSON/Serde implementation. */
export interface PreparedWorkspaceSubmission {
  record: SubmissionRecord;
  model: PreparedAgentModel;
}

export class WorkspaceStorageError extends Error {
  constructor(readonly failure: SqlImmediateFailure, readonly source: WorkspaceSourceDiagnostic | null = null) {
    super(String(failure), { cause: failure });
  }
  intoInner() {
    return this.failure;
  }
  intoParts(): [SqlImmediateFailure, WorkspaceSourceDiagnostic | null] {
    return [this.failure, this.source];
  }
  static sourceFailure(failure: Failure<SqlImmediateFailure>, rejection: WorkspaceContextError | null) {
    return new WorkspaceSubmissionError('Storage', new WorkspaceStorageError(failure.error, sourceDiagnostic(failure.cause, rejection)));
  }
}

export class WorkspaceNativeError extends Error {
  constructor(readonly original: NativeHostError) {
    super(original.message, { cause: original });
  }
  toJSON() {
    return this.original.toJSON();
  }
}
export type WorkspaceSubmissionErrorKind = 'Native' | 'Storage' | 'Sql' | 'Unbound' | 'Unavailable' | 'Instructions' | 'Context' | 'Model' | 'Input';

export class WorkspaceSubmissionError extends Error {
  constructor(readonly kind: WorkspaceSubmissionErrorKind, readonly original: unknown = null) {
    super(kind === 'Sql' ? 'workspace preparation database operation failed' : kind === 'Unbound' ? 'conversation is not bound to the active workspace' : kind === 'Unavailable' ? 'workspace submission preparation unavailable' : original instanceof Error ? original.message : String(original), { cause: original });
  }
  static fromSqlImmediate(cause: SqlImmediateFailure) {
    return new WorkspaceSubmissionError('Storage', new WorkspaceStorageError(cause));
  }
  static fromNative(cause: NativeHostError) {
    return new WorkspaceSubmissionError('Native', new WorkspaceNativeError(cause));
  }
  splitSource(): [WorkspaceSubmissionError, WorkspaceSourceDiagnostic | null] {
    if (this.kind === 'Native') {
      return [
        new WorkspaceSubmissionError('Unavailable'),
        { kind: 'nativeFailure', error: this.original as WorkspaceNativeError },
      ];
    }
    if (this.kind === 'Storage') {
      const [cause, source] = (this.original as WorkspaceStorageError).intoParts();
      return [WorkspaceSubmissionError.fromSqlImmediate(cause), source];
    }
    return [this, null];
  }
  intoSourceToolOutput(record: SubmissionRecord, call: ToolCall): ToolOutput {
    const [error, source] = this.splitSource();
    return {
      content: new TextDecoder().decode(encodeJsonValue({
        error: 'workspace_source_read_unavailable',
        message: error.message,
        requestId: record.request_id,
        turnId: record.turn_id,
        callId: call.callId,
        workspaceSource: sourceValue(source),
      })),
      is_error: true,
    };
  }
}

export function intoWorkspaceSubmissionError(error: ContextCatalogFailure): WorkspaceSubmissionError {
  const native = NativeHostErrorClass.forPlugin('native.project', error.code, `${error.message} phase=${error.phase} cause=${error.safeCause}`).package(error.packageKey);
  if (error.resourceId !== null && error.resourceVersion !== null) {
    const data = new PluginDataError('workspace_scope_source_unavailable', error.message, error.packageKey, error.resourceId, error.resourceVersion, error.phase);
    data.safeCause = error.safeCause;
    data.sqliteCode = error.sqliteCode ?? undefined;
    data.sqliteExtendedCode = error.sqliteExtendedCode ?? undefined;
    native.dataError = data;
  }
  return WorkspaceSubmissionError.fromNative(native);
}

export class WorkspaceSubmissionService {
  constructor(readonly store: AppStore, public modelResolver: AgentModelResolver | null = null, readonly retainedWorkers = new WorkerRetention()) { }
  static fromAppStore(store: AppStore) {
    return new WorkspaceSubmissionService(store);
  }
  clone() {
    return new WorkspaceSubmissionService(this.store, this.modelResolver, this.retainedWorkers.clone());
  }
  workerRetention() {
    return this.retainedWorkers.clone();
  }
  withModelResolver(models: AgentModelResolver) {
    const cloned = this.clone();
    cloned.modelResolver = models;
    return cloned;
  }
  async restore(models: AgentModelResolver, receipt: WorkspaceSubmissionReceipt): Promise<PreparedWorkspaceSubmission> {
    const record = await this.restoreRecord(receipt);
    let model: PreparedAgentModel;
    try {
      model = await models.prepareRetained(AgentHost.Writing, {
        providerId: record.input.model.providerId,
        modelId: record.input.model.modelId,
        reasoningEffort: record.input.reasoningEffort,
        serviceTier: record.input.serviceTier,
      }, this.retainedWorkers.clone());
    } catch (cause) {
      throw new WorkspaceSubmissionError('Model', cause);
    }
    if (!Buffer.from(ModelIdentitySerde.encode(model.identity())).equals(Buffer.from(ModelIdentitySerde.encode(record.input.model))) || model.reasoningEffort() !== record.input.reasoningEffort || model.serviceTier() !== record.input.serviceTier) {
      throw new WorkspaceSubmissionError('Input', new SubmissionError('Conflict'));
    }
    try {
      await this.retainedWorkers.spawn(async () => {
        const db = await this.store.connection().catch(() => {
          throw new WorkspaceSubmissionError('Unavailable');
        });
        try {
          await checkBinding(db.raw, receipt.conversation_id, receipt.resource_id);
        } finally {
          await db.close();
        }
      });
    } catch (cause) {
      if (cause instanceof WorkspaceSubmissionError)
        throw cause;
      throw new WorkspaceSubmissionError('Unavailable');
    }
    return { record, model };
  }
  async restoreRecord(receipt: WorkspaceSubmissionReceipt): Promise<SubmissionRecord> {
    try {
      return await this.retainedWorkers.spawn(async () => {
        // The package that provides the conversation's kind confirms the scope before Core takes its connection; the transaction then checks the binding alone.
        const scope = await confirmBinding(this, receipt);
        const db = await this.store.connection().catch(() => {
          throw new WorkspaceSubmissionError('Unavailable');
        });
        try {
          await scope.checkBinding(db.raw);
          let record;
          try {
            record = await submissions.read(db.raw, receipt.conversation_id, receipt.request_id);
          } catch (cause) {
            throw new WorkspaceSubmissionError('Input', cause);
          }
          if (record === null) {
            throw new WorkspaceSubmissionError('Input', new SubmissionError('NotFound'));
          }
          validateScope(record, receipt.resource_id);
          return record;
        } finally {
          await db.close();
        }
      });
    } catch (cause) {
      if (cause instanceof WorkspaceSubmissionError)
        throw cause;
      throw new WorkspaceSubmissionError('Unavailable');
    }
  }
  prepare(models: AgentModelResolver, request: WorkspaceSubmissionRequest) {
    return this.prepareWithCompactionFence(models, request, null);
  }
  async prepareWithCompactionFence(models: AgentModelResolver, request: WorkspaceSubmissionRequest, compactRevision: bigint | null): Promise<PreparedWorkspaceSubmission> {
    const [record, prepared] = await this.prepareOwned(models, request, compactRevision);
    const model = prepared ?? await this.modelForRecord(models, record);
    return { record, model };
  }
  prepareOwned(models: AgentModelResolver, request: WorkspaceSubmissionRequest, compactRevision: bigint | null) {
    return prepareOwned(this, models, request, compactRevision);
  }
  preparePreview(models: AgentModelResolver, request: WorkspaceSubmissionRequest, compactRevision: bigint | null) {
    return preparePreview(this, models, request, compactRevision);
  }
  readPrepareStatus(intent: WorkspacePrepareIntent) {
    return readPrepareStatus(this, intent);
  }
  modelForRecord(models: AgentModelResolver, record: SubmissionRecord) {
    return modelForRecord(this, models, record);
  }
  restoreCompaction(models: AgentModelResolver, receipt: WorkspaceSubmissionReceipt) {
    return compaction.restoreCompaction(this, models, receipt);
  }
  readInputQueue(workspaceResource: string, conversation: string) {
    return inputQueue.readInputQueue(this, workspaceResource, conversation);
  }
  editInputQueueIntent(intent: QueueEditIntent) {
    return inputQueue.editInputQueueIntent(this, intent);
  }
  readInputQueueEditStatus(intent: QueueEditIntent) {
    return inputQueue.readInputQueueEditStatus(this, intent);
  }
  steer(workspaceResource: string, input: SteeringInput) {
    return steering.steer(this, workspaceResource, input);
  }
  recoverSteering(workspaceResource: string, scope: SteeringScope) {
    return steering.recoverSteering(this, workspaceResource, scope);
  }
  inspectWorkspaceStart(intent: WorkspaceStartIntent) {
    return startObservation.inspectWorkspaceStart(this, intent);
  }
  startConfirmed(...args: WithoutService<Parameters<typeof workspacePart0.startConfirmed>>) {
    return workspacePart0.startConfirmed(this, ...args);
  }
  startQueuedConfirmed(...args: WithoutService<Parameters<typeof workspacePart0.startQueuedConfirmed>>) {
    return workspacePart0.startQueuedConfirmed(this, ...args);
  }
  startTransportWithWorkspace(...args: WithoutService<Parameters<typeof workspacePart0.startTransportWithWorkspace>>) {
    return workspacePart0.startTransportWithWorkspace(this, ...args);
  }
  validateStart(...args: WithoutService<Parameters<typeof workspacePart0.validateStart>>) {
    return workspacePart0.validateStart(this, ...args);
  }
  startTransport(...args: WithoutService<Parameters<typeof workspacePart0.startTransport>>) {
    return workspacePart0.startTransport(this, ...args);
  }
  inspectQueuedStart(...args: WithoutService<Parameters<typeof workspacePart1.inspectQueuedStart>>) {
    return workspacePart1.inspectQueuedStart(this, ...args);
  }
  pauseQueueForTurn(...args: WithoutService<Parameters<typeof workspacePart1.pauseQueueForTurn>>) {
    return workspacePart1.pauseQueueForTurn(this, ...args);
  }
  listUnstartedQueueAdmissions(...args: WithoutService<Parameters<typeof workspacePart1.listUnstartedQueueAdmissions>>) {
    return workspacePart1.listUnstartedQueueAdmissions(this, ...args);
  }
  readPendingQueuePreview(...args: WithoutService<Parameters<typeof workspacePart1.readPendingQueuePreview>>) {
    return workspacePart1.readPendingQueuePreview(this, ...args);
  }
  cancelQueuePreview(...args: WithoutService<Parameters<typeof workspacePart2.cancelQueuePreview>>) {
    return workspacePart2.cancelQueuePreview(this, ...args);
  }
  readQueuePreviewCancelStatus(...args: WithoutService<Parameters<typeof workspacePart2.readQueuePreviewCancelStatus>>) {
    return workspacePart2.readQueuePreviewCancelStatus(this, ...args);
  }
  prepareQueuePreview(...args: WithoutService<Parameters<typeof workspacePart3.prepareQueuePreview>>) {
    return workspacePart3.prepareQueuePreview(this, ...args);
  }
  readQueuePreviewPrepareStatus(...args: WithoutService<Parameters<typeof workspacePart3.readQueuePreviewPrepareStatus>>) {
    return workspacePart3.readQueuePreviewPrepareStatus(this, ...args);
  }
  prepareQueuedCompaction(...args: WithoutService<Parameters<typeof workspacePart4.prepareQueuedCompaction>>) {
    return workspacePart4.prepareQueuedCompaction(this, ...args);
  }
  readQueuedCompaction(...args: WithoutService<Parameters<typeof workspacePart4.readQueuedCompaction>>) {
    return workspacePart4.readQueuedCompaction(this, ...args);
  }
  settleQueuedCompaction(...args: WithoutService<Parameters<typeof workspacePart4.settleQueuedCompaction>>) {
    return workspacePart4.settleQueuedCompaction(this, ...args);
  }
  restorePreparedNextWorkspace(...args: WithoutService<Parameters<typeof workspacePart5.restorePreparedNextWorkspace>>) {
    return workspacePart5.restorePreparedNextWorkspace(this, ...args);
  }
  restoreNextWorkspace(...args: WithoutService<Parameters<typeof workspacePart5.restoreNextWorkspace>>) {
    return workspacePart5.restoreNextWorkspace(this, ...args);
  }
  recoverNextWorkspace(...args: WithoutService<Parameters<typeof workspacePart5.recoverNextWorkspace>>) {
    return workspacePart5.recoverNextWorkspace(this, ...args);
  }
  prepareNextWorkspace(...args: WithoutService<Parameters<typeof workspacePart5.prepareNextWorkspace>>) {
    return workspacePart5.prepareNextWorkspace(this, ...args);
  }
  prepareWorkspace(...args: WithoutService<Parameters<typeof workspacePart5.prepareWorkspace>>) {
    return workspacePart5.prepareWorkspace(this, ...args);
  }
  restoreWorkspace(...args: WithoutService<Parameters<typeof workspacePart5.restoreWorkspace>>) {
    return workspacePart5.restoreWorkspace(this, ...args);
  }
  prepareProposalRollbackWithCheckpoints(...args: WithoutService<Parameters<typeof workspacePart6.prepareProposalRollbackWithCheckpoints>>) {
    return workspacePart6.prepareProposalRollbackWithCheckpoints(this, ...args);
  }
  rollbackProposalRemainderWithCheckpoints(...args: WithoutService<Parameters<typeof workspacePart6.rollbackProposalRemainderWithCheckpoints>>) {
    return workspacePart6.rollbackProposalRemainderWithCheckpoints(this, ...args);
  }
  findProposalApplication(...args: WithoutService<Parameters<typeof workspacePart7.findProposalApplication>>) {
    return workspacePart7.findProposalApplication(this, ...args);
  }
  readProposalApplication(...args: WithoutService<Parameters<typeof workspacePart7.readProposalApplication>>) {
    return workspacePart7.readProposalApplication(this, ...args);
  }
  beginProposalApplication(...args: WithoutService<Parameters<typeof workspacePart7.beginProposalApplication>>) {
    return workspacePart7.beginProposalApplication(this, ...args);
  }
  resumeProposalApplication(...args: WithoutService<Parameters<typeof workspacePart7.resumeProposalApplication>>) {
    return workspacePart7.resumeProposalApplication(this, ...args);
  }
  applyAddedProposalFile(...args: WithoutService<Parameters<typeof workspacePart8.applyAddedProposalFile>>) {
    return workspacePart8.applyAddedProposalFile(this, ...args);
  }
  applyDiskProposalFile(...args: WithoutService<Parameters<typeof workspacePart8.applyDiskProposalFile>>) {
    return workspacePart8.applyDiskProposalFile(this, ...args);
  }
  deferEditorProposalFile(...args: WithoutService<Parameters<typeof workspacePart9.deferEditorProposalFile>>) {
    return workspacePart9.deferEditorProposalFile(this, ...args);
  }
  prepareEditorProposalFile(...args: WithoutService<Parameters<typeof workspacePart9.prepareEditorProposalFile>>) {
    return workspacePart9.prepareEditorProposalFile(this, ...args);
  }
  confirmEditorProposalFile(...args: WithoutService<Parameters<typeof workspacePart9.confirmEditorProposalFile>>) {
    return workspacePart9.confirmEditorProposalFile(this, ...args);
  }
  approveNextWorkspace(...args: WithoutService<Parameters<typeof workspacePart10.approveNextWorkspace>>) {
    return workspacePart10.approveNextWorkspace(this, ...args);
  }
  approveWorkspace(...args: WithoutService<Parameters<typeof workspacePart10.approveWorkspace>>) {
    return workspacePart10.approveWorkspace(this, ...args);
  }
  revokeWorkspace(...args: WithoutService<Parameters<typeof workspacePart10.revokeWorkspace>>) {
    return workspacePart10.revokeWorkspace(this, ...args);
  }
  rejectProposal(...args: WithoutService<Parameters<typeof workspacePart11.rejectProposal>>) {
    return workspacePart11.rejectProposal(this, ...args);
  }
  reviewProposal(...args: WithoutService<Parameters<typeof workspacePart11.reviewProposal>>) {
    return workspacePart11.reviewProposal(this, ...args);
  }
  reviewProposalFile(...args: WithoutService<Parameters<typeof workspacePart11.reviewProposalFile>>) {
    return workspacePart11.reviewProposalFile(this, ...args);
  }
  preflightProposal(...args: WithoutService<Parameters<typeof workspacePart12.preflightProposal>>) {
    return workspacePart12.preflightProposal(this, ...args);
  }
  publishWorkspaceChanges(...args: WithoutService<Parameters<typeof workspacePart13.publishWorkspaceChanges>>) {
    return workspacePart13.publishWorkspaceChanges(this, ...args);
  }
  publishExternalChanges(...args: WithoutService<Parameters<typeof workspacePart13.publishExternalChanges>>) {
    return workspacePart13.publishExternalChanges(this, ...args);
  }
  recoverProposalObjects(...args: WithoutService<Parameters<typeof workspacePart13.recoverProposalObjects>>) {
    return workspacePart13.recoverProposalObjects(this, ...args);
  }
  reconcileAddedProposalFile(...args: WithoutService<Parameters<typeof workspacePart14.reconcileAddedProposalFile>>) {
    return workspacePart14.reconcileAddedProposalFile(this, ...args);
  }
  reconcileDiskProposalFile(...args: WithoutService<Parameters<typeof workspacePart14.reconcileDiskProposalFile>>) {
    return workspacePart14.reconcileDiskProposalFile(this, ...args);
  }
  readEditorRestoration(...args: WithoutService<Parameters<typeof workspacePart15.readEditorRestoration>>) {
    return workspacePart15.readEditorRestoration(this, ...args);
  }
  prepareEditorRestoration(...args: WithoutService<Parameters<typeof workspacePart15.prepareEditorRestoration>>) {
    return workspacePart15.prepareEditorRestoration(this, ...args);
  }
  prepareEditorRestorationWithCheckpoint(...args: WithoutService<Parameters<typeof workspacePart15.prepareEditorRestorationWithCheckpoint>>) {
    return workspacePart15.prepareEditorRestorationWithCheckpoint(this, ...args);
  }
  confirmEditorRestoration(...args: WithoutService<Parameters<typeof workspacePart15.confirmEditorRestoration>>) {
    return workspacePart15.confirmEditorRestoration(this, ...args);
  }
  reviewWorkspaceBinding(...args: WithoutService<Parameters<typeof workspacePart16.reviewWorkspaceBinding>>) {
    return workspacePart16.reviewWorkspaceBinding(this, ...args);
  }
  reviewOwnedWorkspaceBinding(...args: Parameters<typeof workspacePart16.reviewOwnedWorkspaceBinding>) {
    return workspacePart16.reviewOwnedWorkspaceBinding(...args);
  }
  readOwnedWorkspaceChangeBinding(...args: Parameters<typeof workspacePart16.readOwnedWorkspaceChangeBinding>) {
    return workspacePart16.readOwnedWorkspaceChangeBinding(...args);
  }
  reviewWorkspace(...args: WithoutService<Parameters<typeof workspacePart16.reviewWorkspace>>) {
    return workspacePart16.reviewWorkspace(this, ...args);
  }
  reviewWorkspaceChange(...args: WithoutService<Parameters<typeof workspacePart16.reviewWorkspaceChange>>) {
    return workspacePart16.reviewWorkspaceChange(this, ...args);
  }
  listWorkspaceReviews(...args: WithoutService<Parameters<typeof workspacePart16.listWorkspaceReviews>>) {
    return workspacePart16.listWorkspaceReviews(this, ...args);
  }
  rollbackDiskProposal(...args: WithoutService<Parameters<typeof workspacePart17.rollbackDiskProposal>>) {
    return workspacePart17.rollbackDiskProposal(this, ...args);
  }
  rollbackProposalRemainder(...args: WithoutService<Parameters<typeof workspacePart17.rollbackProposalRemainder>>) {
    return workspacePart17.rollbackProposalRemainder(this, ...args);
  }
  rollbackRemovedProposalFile(...args: WithoutService<Parameters<typeof workspacePart18.rollbackRemovedProposalFile>>) {
    return workspacePart18.rollbackRemovedProposalFile(this, ...args);
  }
  rollbackAddedProposalFile(...args: WithoutService<Parameters<typeof workspacePart18.rollbackAddedProposalFile>>) {
    return workspacePart18.rollbackAddedProposalFile(this, ...args);
  }
  rollbackReplacedProposalFile(...args: WithoutService<Parameters<typeof workspacePart18.rollbackReplacedProposalFile>>) {
    return workspacePart18.rollbackReplacedProposalFile(this, ...args);
  }
  applyDiskUndoFile(...args: WithoutService<Parameters<typeof workspacePart19.applyDiskUndoFile>>) {
    return workspacePart19.applyDiskUndoFile(this, ...args);
  }
  prepareEditorUndo(...args: WithoutService<Parameters<typeof workspacePart20.prepareEditorUndo>>) {
    return workspacePart20.prepareEditorUndo(this, ...args);
  }
  confirmEditorUndo(...args: WithoutService<Parameters<typeof workspacePart20.confirmEditorUndo>>) {
    return workspacePart20.confirmEditorUndo(this, ...args);
  }
  findLatestProposalUndo(...args: WithoutService<Parameters<typeof workspacePart21.findLatestProposalUndo>>) {
    return workspacePart21.findLatestProposalUndo(this, ...args);
  }
  cancelPendingProposalUndo(...args: WithoutService<Parameters<typeof workspacePart21.cancelPendingProposalUndo>>) {
    return workspacePart21.cancelPendingProposalUndo(this, ...args);
  }
  deferProposalUndo(...args: WithoutService<Parameters<typeof workspacePart21.deferProposalUndo>>) {
    return workspacePart21.deferProposalUndo(this, ...args);
  }
  startProposalUndo(...args: WithoutService<Parameters<typeof workspacePart21.startProposalUndo>>) {
    return workspacePart21.startProposalUndo(this, ...args);
  }
  prepareProposalUndo(...args: WithoutService<Parameters<typeof workspacePart21.prepareProposalUndo>>) {
    return workspacePart21.prepareProposalUndo(this, ...args);
  }
  readProposalUndo(...args: WithoutService<Parameters<typeof workspacePart21.readProposalUndo>>) {
    return workspacePart21.readProposalUndo(this, ...args);
  }
  previewProposalUndo(...args: WithoutService<Parameters<typeof workspacePart22.previewProposalUndo>>) {
    return workspacePart22.previewProposalUndo(this, ...args);
  }
  reconcileDiskUndoFile(...args: WithoutService<Parameters<typeof workspacePart23.reconcileDiskUndoFile>>) {
    return workspacePart23.reconcileDiskUndoFile(this, ...args);
  }
  readUndoEditorRestoration(...args: WithoutService<Parameters<typeof workspacePart24.readUndoEditorRestoration>>) {
    return workspacePart24.readUndoEditorRestoration(this, ...args);
  }
  prepareUndoEditorRestoration(...args: WithoutService<Parameters<typeof workspacePart24.prepareUndoEditorRestoration>>) {
    return workspacePart24.prepareUndoEditorRestoration(this, ...args);
  }
  prepareUndoEditorRestorationWithCheckpoint(...args: WithoutService<Parameters<typeof workspacePart24.prepareUndoEditorRestorationWithCheckpoint>>) {
    return workspacePart24.prepareUndoEditorRestorationWithCheckpoint(this, ...args);
  }
  confirmUndoEditorRestoration(...args: WithoutService<Parameters<typeof workspacePart24.confirmUndoEditorRestoration>>) {
    return workspacePart24.confirmUndoEditorRestoration(this, ...args);
  }
  resumeProposalUndo(...args: WithoutService<Parameters<typeof workspacePart25.resumeProposalUndo>>) {
    return workspacePart25.resumeProposalUndo(this, ...args);
  }
  resumeProposalUndoWithCheckpoints(...args: WithoutService<Parameters<typeof workspacePart25.resumeProposalUndoWithCheckpoints>>) {
    return workspacePart25.resumeProposalUndoWithCheckpoints(this, ...args);
  }
  rollbackDiskProposalUndo(...args: WithoutService<Parameters<typeof workspacePart26.rollbackDiskProposalUndo>>) {
    return workspacePart26.rollbackDiskProposalUndo(this, ...args);
  }
  rollbackDiskProposalUndoWithCheckpoints(...args: WithoutService<Parameters<typeof workspacePart26.rollbackDiskProposalUndoWithCheckpoints>>) {
    return workspacePart26.rollbackDiskProposalUndoWithCheckpoints(this, ...args);
  }
  prepareProposalUndoRollback(...args: WithoutService<Parameters<typeof workspacePart26.prepareProposalUndoRollback>>) {
    return workspacePart26.prepareProposalUndoRollback(this, ...args);
  }
  prepareProposalUndoRollbackWithCheckpoints(...args: WithoutService<Parameters<typeof workspacePart26.prepareProposalUndoRollbackWithCheckpoints>>) {
    return workspacePart26.prepareProposalUndoRollbackWithCheckpoints(this, ...args);
  }
  rollbackDiskUndoFile(...args: WithoutService<Parameters<typeof workspacePart27.rollbackDiskUndoFile>>) {
    return workspacePart27.rollbackDiskUndoFile(this, ...args);
  }
}

export function validateScope(record: SubmissionRecord, workspaceResource: string) {
  if (record.input.context.length === 0) {
    throw new WorkspaceSubmissionError('Input', new SubmissionError('Corrupt'));
  }
  let retrievalTrace: string | null = null;
  for (const source of record.input.context) {
    let anchor: JsonValue;
    try {
      if (source.anchor === null)
        throw new Error();
      anchor = decodeJsonValue(Buffer.from(source.anchor));
    } catch {
      throw new WorkspaceSubmissionError('Input', new SubmissionError('Corrupt'));
    }
    const value = isJsonObject(anchor) ? anchor : {};
    if (value.supplementalContext === true)
      continue;
    if (source.kind === 'retrieval') {
      const trace = value.traceId;
      if (typeof trace !== 'string') {
        throw new WorkspaceSubmissionError('Input', new SubmissionError('Corrupt'));
      }
      const matches = anchorWorkspaceId(value) === workspaceResource || Object.entries(value).some(([k, v]) => k !== 'traceId' && k.endsWith('Id') && v === workspaceResource);
      const previous = retrievalTrace;
      retrievalTrace = trace;
      if (!matches || source.sourceId !== `retrieval:${trace}` || source.revision !== `trace:${trace}` || previous !== null) {
        throw new WorkspaceSubmissionError('Unbound');
      }
    } else if (source.kind !== 'note' && source.kind !== 'readingNote') {
      const matches = anchorWorkspaceId(value, source.kind) === workspaceResource;
      if (!matches)
        throw new WorkspaceSubmissionError('Unbound');
    } else {
      throw new WorkspaceSubmissionError('Unbound');
    }
  }
}
/** What Core itself requires inside its transaction: the conversation is active and bound to the resource. Whether the resource may still host a session is the package's answer, taken before the connection (`scope.mts`). */
export async function checkBinding(db: Connection, conversation: string, workspaceResource: string) {
  let row;
  try {
    row = await db.get(SQL['root.rs:check_binding'][0], [conversation, workspaceResource]);
    if (!row)
      throw new Error('QueryReturnedNoRows');
  } catch (cause) {
    throw new WorkspaceSubmissionError('Sql', cause);
  }
  if (!Boolean(Object.values(row)[0])) {
    throw new WorkspaceSubmissionError('Unbound');
  }
}
