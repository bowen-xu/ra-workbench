import {isJsonObject} from '@research-assistant/agent-core/primitives';
// Original native writing submission owner. Prepared credentials never enter serialized state.
import type {AppStore} from '../storage/index.mts';
import type {Connection} from '../storage/connection.mts';
import {SubmissionError,type SubmissionInput,type SubmissionRecord} from '@research-assistant/agent-core/submission';
import type {UserInput} from '@research-assistant/agent-core/user-input';
import type {InstructionConfigPatch} from '@research-assistant/agent-core/config';
import {ModelIdentitySerde,type ModelIdentity} from '@research-assistant/agent-core/protocol';
import type {ToolCall} from '@research-assistant/agent-core/model';
import type {ToolOutput} from '@research-assistant/agent-core/runner';
import {decodeJsonValue,encodeJsonValue,type JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {AgentHost,AgentModelPreparationError,type AgentModelResolver,type AgentModelSelection,type PreparedAgentModel} from './model.mts';
import type {WritingContextError,WritingContextRequest} from './writing-context.mts';
import type {Resource} from './context-session/sources.mts';
import type {RetrievalSelection} from './retrieval-context.mts';
import {NativeHostError as NativeHostErrorClass} from '../runtime-plugins/native/diagnostics.mts';
import {PluginDataError} from '../data-interface/plugin-resources.mts';
import type {ContextCatalogFailure} from './context-catalog.mts';
import {WorkerRetention} from './repository/catalog/worker-retention.mts';
import * as submissions from './repository/submissions.mts';
import {SqlImmediateFailure} from '../data-interface/sql-immediate/types.mts';
import type {Failure} from '../ai/structured-resource-validation/flow.mts';
import type {NativeHostError} from '../runtime-plugins/native/diagnostics.mts';
import {sourceDiagnostic,sourceValue,type WritingSourceDiagnostic} from './writing-submission/diagnostics.mts';
import {wireRequest,prepareOwned,preparePreview,readPrepareStatus,modelForRecord} from './writing-submission/prepare-owned.mts';
import * as compaction from './writing-submission/compaction.mts';
import * as inputQueue from './writing-submission/input-queue.mts';
import * as steering from './writing-submission/steering.mts';
import {confirmBinding} from './writing-submission/scope.mts';
import * as startObservation from './writing-submission/start-observation.mts';
import type {WritingPrepareIntent} from '../data-interface/sql-immediate/writing-prepare/types.mts';
import type {Intent as WritingStartIntent} from './repository/writing-start-inspection.mts';
import type {QueueEditIntent} from '../data-interface/sql-immediate/queue-edit/types.mts';
import type {SteeringInput,SteeringScope} from '@research-assistant/agent-core/steering';
import {WRITING_SUBMISSION_SQL as SQL} from './writing-submission/original-sql.mts';
export {WritingFailure} from './writing-submission/diagnostics.mts';
export type {WritingSourceDiagnostic} from './writing-submission/diagnostics.mts';
export {workerFailure as prepareWorkerFailure} from './writing-submission/prepare-owned.mts';
export {readIn as readCompactionRevisionIn,checkPrepareIn as checkCompactionPrepareIn,freezeIn as freezeCompactionIn} from './writing-submission/compaction.mts';
export type {PreparedWritingCompaction} from './writing-submission/compaction.mts';
export {materializeSubmissionWithContext} from './writing-submission/preparation.mts';
export type {FrozenWritingModel} from './writing-submission/preparation.mts';
export {compactionToolCatalog} from './writing-submission/compaction-tools.mts';
export {WritingQueuePreviewError} from './writing-submission/queue-preview.mts';
export {WritingStartError} from './writing-submission/execution.mts';
export type {WritingExecutionConfirmation,WritingExecutionProfile} from './writing-submission/execution.mts';
export * as workspace from './writing-submission/workspace.mts';
import * as writingPart0 from './writing-submission/execution.mts';
import * as writingPart1 from './writing-submission/queue-preview.mts';
import * as writingPart2 from './writing-submission/queue-preview/cancel.mts';
import * as writingPart3 from './writing-submission/queue-preview/prepare.mts';
import * as writingPart4 from './writing-submission/queued-compaction.mts';
import * as writingPart5 from './writing-submission/workspace.mts';
import * as writingPart6 from './writing-submission/workspace/application-rollback-check.mts';
import * as writingPart7 from './writing-submission/workspace/application.mts';
import * as writingPart8 from './writing-submission/workspace/apply-disk.mts';
import * as writingPart9 from './writing-submission/workspace/apply-editor.mts';
import * as writingPart10 from './writing-submission/workspace/consent.mts';
import * as writingPart11 from './writing-submission/workspace/frozen-review.mts';
import * as writingPart12 from './writing-submission/workspace/preflight.mts';
import * as writingPart13 from './writing-submission/workspace/publication.mts';
import * as writingPart14 from './writing-submission/workspace/reconcile-added.mts';
import * as writingPart15 from './writing-submission/workspace/restore-editor.mts';
import * as writingPart16 from './writing-submission/workspace/review.mts';
import * as writingPart17 from './writing-submission/workspace/rollback-plan.mts';
import * as writingPart18 from './writing-submission/workspace/rollback-removed.mts';
import * as writingPart19 from './writing-submission/workspace/undo-disk.mts';
import * as writingPart20 from './writing-submission/workspace/undo-editor.mts';
import * as writingPart21 from './writing-submission/workspace/undo-preparation.mts';
import * as writingPart22 from './writing-submission/workspace/undo-preview.mts';
import * as writingPart23 from './writing-submission/workspace/undo-reconcile.mts';
import * as writingPart24 from './writing-submission/workspace/undo-restore-editor.mts';
import * as writingPart25 from './writing-submission/workspace/undo-resume.mts';
import * as writingPart26 from './writing-submission/workspace/undo-rollback-plan.mts';
import * as writingPart27 from './writing-submission/workspace/undo-rollback.mts';
type WithoutService<T extends readonly unknown[]>=T extends readonly[unknown,...infer Rest]?Rest:never;
export interface WritingSubmissionReceipt{conversation_id:string;request_id:string;manuscript_id:string}
export interface WritingSubmissionRequest{conversationId:string;requestId:string;text:string;userInput:UserInput[];context:WritingContextRequest;resources:Resource[];retrieval:RetrievalSelection|null;model:AgentModelSelection|null;sessionConfig:InstructionConfigPatch|null;turnConfig:InstructionConfigPatch|null}
/** In-memory native model capability; deliberately has no JSON/Serde implementation. */
export interface PreparedWritingSubmission{record:SubmissionRecord;model:PreparedAgentModel}
export class WritingStorageError extends Error{constructor(readonly failure:SqlImmediateFailure,readonly source:WritingSourceDiagnostic|null=null){super(String(failure),{cause:failure});}intoInner(){return this.failure;}intoParts():[SqlImmediateFailure,WritingSourceDiagnostic|null]{return[this.failure,this.source];}static sourceFailure(failure:Failure<SqlImmediateFailure>,rejection:WritingContextError|null){return new WritingSubmissionError('Storage',new WritingStorageError(failure.error,sourceDiagnostic(failure.cause,rejection)));}}
export class WritingNativeError extends Error{constructor(readonly original:NativeHostError){super(original.message,{cause:original});}toJSON(){return this.original.toJSON();}}
export type WritingSubmissionErrorKind='Native'|'Storage'|'Sql'|'Unbound'|'Unavailable'|'Instructions'|'Context'|'Model'|'Input';
export class WritingSubmissionError extends Error{constructor(readonly kind:WritingSubmissionErrorKind,readonly original:unknown=null){super(kind==='Sql'?'writing preparation database operation failed':kind==='Unbound'?'conversation is not bound to the active manuscript':kind==='Unavailable'?'writing submission preparation unavailable':original instanceof Error?original.message:String(original),{cause:original});}static fromSqlImmediate(cause:SqlImmediateFailure){return new WritingSubmissionError('Storage',new WritingStorageError(cause));}static fromNative(cause:NativeHostError){return new WritingSubmissionError('Native',new WritingNativeError(cause));}splitSource():[WritingSubmissionError,WritingSourceDiagnostic|null]{if(this.kind==='Native')return[new WritingSubmissionError('Unavailable'),{kind:'nativeFailure',error:this.original as WritingNativeError}];if(this.kind==='Storage'){const[cause,source]=(this.original as WritingStorageError).intoParts();return[WritingSubmissionError.fromSqlImmediate(cause),source];}return[this,null];}intoSourceToolOutput(record:SubmissionRecord,call:ToolCall):ToolOutput{const[error,source]=this.splitSource();return{content:new TextDecoder().decode(encodeJsonValue({error:'writing_source_read_unavailable',message:error.message,requestId:record.request_id,turnId:record.turn_id,callId:call.callId,writingSource:sourceValue(source)})),is_error:true};}}
export function intoWritingSubmissionError(error:ContextCatalogFailure):WritingSubmissionError{const native=NativeHostErrorClass.forPlugin('native.project',error.code,`${error.message} phase=${error.phase} cause=${error.safeCause}`).package(error.packageKey);if(error.resourceId!==null&&error.resourceVersion!==null){const data=new PluginDataError('writing_scope_source_unavailable',error.message,error.packageKey,error.resourceId,error.resourceVersion,error.phase);data.safeCause=error.safeCause;data.sqliteCode=error.sqliteCode??undefined;data.sqliteExtendedCode=error.sqliteExtendedCode??undefined;native.dataError=data;}return WritingSubmissionError.fromNative(native);}
export class WritingSubmissionService{
 constructor(readonly store:AppStore,public modelResolver:AgentModelResolver|null=null,readonly retainedWorkers=new WorkerRetention()){}
 static fromAppStore(store:AppStore){return new WritingSubmissionService(store);}
 clone(){return new WritingSubmissionService(this.store,this.modelResolver,this.retainedWorkers.clone());}
 workerRetention(){return this.retainedWorkers.clone();}
 withModelResolver(models:AgentModelResolver){const cloned=this.clone();cloned.modelResolver=models;return cloned;}
 async restore(models:AgentModelResolver,receipt:WritingSubmissionReceipt):Promise<PreparedWritingSubmission>{const record=await this.restoreRecord(receipt);let model:PreparedAgentModel;try{model=await models.prepareRetained(AgentHost.Writing,{providerId:record.input.model.providerId,modelId:record.input.model.modelId,reasoningEffort:record.input.reasoningEffort,serviceTier:record.input.serviceTier},this.retainedWorkers.clone());}catch(cause){throw new WritingSubmissionError('Model',cause);}if(!Buffer.from(ModelIdentitySerde.encode(model.identity())).equals(Buffer.from(ModelIdentitySerde.encode(record.input.model)))||model.reasoningEffort()!==record.input.reasoningEffort||model.serviceTier()!==record.input.serviceTier)throw new WritingSubmissionError('Input',new SubmissionError('Conflict'));try{await this.retainedWorkers.spawn(async()=>{const db=await this.store.connection().catch(()=>{throw new WritingSubmissionError('Unavailable');});try{await checkBinding(db.raw,receipt.conversation_id,receipt.manuscript_id);}finally{await db.close();}});}catch(cause){if(cause instanceof WritingSubmissionError)throw cause;throw new WritingSubmissionError('Unavailable');}return{record,model};}
 async restoreRecord(receipt:WritingSubmissionReceipt):Promise<SubmissionRecord>{try{return await this.retainedWorkers.spawn(async()=>{
  // The package that provides the conversation's kind confirms the scope before Core takes its connection; the transaction then checks the binding alone.
  const scope=await confirmBinding(this,receipt);const db=await this.store.connection().catch(()=>{throw new WritingSubmissionError('Unavailable');});try{await scope.checkBinding(db.raw);let record;try{record=await submissions.read(db.raw,receipt.conversation_id,receipt.request_id);}catch(cause){throw new WritingSubmissionError('Input',cause);}if(record===null)throw new WritingSubmissionError('Input',new SubmissionError('NotFound'));validateScope(record,receipt.manuscript_id);return record;}finally{await db.close();}});}catch(cause){if(cause instanceof WritingSubmissionError)throw cause;throw new WritingSubmissionError('Unavailable');}}
 prepare(models:AgentModelResolver,request:WritingSubmissionRequest){return this.prepareWithCompactionFence(models,request,null);}
 async prepareWithCompactionFence(models:AgentModelResolver,request:WritingSubmissionRequest,compactRevision:bigint|null):Promise<PreparedWritingSubmission>{const[record,prepared]=await this.prepareOwned(models,request,compactRevision),model=prepared??await this.modelForRecord(models,record);return{record,model};}
 prepareOwned(models:AgentModelResolver,request:WritingSubmissionRequest,compactRevision:bigint|null){return prepareOwned(this,models,request,compactRevision);}
 preparePreview(models:AgentModelResolver,request:WritingSubmissionRequest,compactRevision:bigint|null){return preparePreview(this,models,request,compactRevision);}
 readPrepareStatus(intent:WritingPrepareIntent){return readPrepareStatus(this,intent);}
 modelForRecord(models:AgentModelResolver,record:SubmissionRecord){return modelForRecord(this,models,record);}
 restoreCompaction(models:AgentModelResolver,receipt:WritingSubmissionReceipt){return compaction.restoreCompaction(this,models,receipt);}
 readInputQueue(manuscript:string,conversation:string){return inputQueue.readInputQueue(this,manuscript,conversation);}
 editInputQueueIntent(intent:QueueEditIntent){return inputQueue.editInputQueueIntent(this,intent);}
 readInputQueueEditStatus(intent:QueueEditIntent){return inputQueue.readInputQueueEditStatus(this,intent);}
 steer(manuscript:string,input:SteeringInput){return steering.steer(this,manuscript,input);}
 recoverSteering(manuscript:string,scope:SteeringScope){return steering.recoverSteering(this,manuscript,scope);}
 inspectWritingStart(intent:WritingStartIntent){return startObservation.inspectWritingStart(this,intent);}
 startConfirmed(...args:WithoutService<Parameters<typeof writingPart0.startConfirmed>>){return writingPart0.startConfirmed(this,...args);}
 startQueuedConfirmed(...args:WithoutService<Parameters<typeof writingPart0.startQueuedConfirmed>>){return writingPart0.startQueuedConfirmed(this,...args);}
 startTransportWithManuscript(...args:WithoutService<Parameters<typeof writingPart0.startTransportWithManuscript>>){return writingPart0.startTransportWithManuscript(this,...args);}
 validateStart(...args:WithoutService<Parameters<typeof writingPart0.validateStart>>){return writingPart0.validateStart(this,...args);}
 startTransport(...args:WithoutService<Parameters<typeof writingPart0.startTransport>>){return writingPart0.startTransport(this,...args);}
 inspectQueuedStart(...args:WithoutService<Parameters<typeof writingPart1.inspectQueuedStart>>){return writingPart1.inspectQueuedStart(this,...args);}
 pauseQueueForTurn(...args:WithoutService<Parameters<typeof writingPart1.pauseQueueForTurn>>){return writingPart1.pauseQueueForTurn(this,...args);}
 listUnstartedQueueAdmissions(...args:WithoutService<Parameters<typeof writingPart1.listUnstartedQueueAdmissions>>){return writingPart1.listUnstartedQueueAdmissions(this,...args);}
 readPendingQueuePreview(...args:WithoutService<Parameters<typeof writingPart1.readPendingQueuePreview>>){return writingPart1.readPendingQueuePreview(this,...args);}
 cancelQueuePreview(...args:WithoutService<Parameters<typeof writingPart2.cancelQueuePreview>>){return writingPart2.cancelQueuePreview(this,...args);}
 readQueuePreviewCancelStatus(...args:WithoutService<Parameters<typeof writingPart2.readQueuePreviewCancelStatus>>){return writingPart2.readQueuePreviewCancelStatus(this,...args);}
 prepareQueuePreview(...args:WithoutService<Parameters<typeof writingPart3.prepareQueuePreview>>){return writingPart3.prepareQueuePreview(this,...args);}
 readQueuePreviewPrepareStatus(...args:WithoutService<Parameters<typeof writingPart3.readQueuePreviewPrepareStatus>>){return writingPart3.readQueuePreviewPrepareStatus(this,...args);}
 prepareQueuedCompaction(...args:WithoutService<Parameters<typeof writingPart4.prepareQueuedCompaction>>){return writingPart4.prepareQueuedCompaction(this,...args);}
 readQueuedCompaction(...args:WithoutService<Parameters<typeof writingPart4.readQueuedCompaction>>){return writingPart4.readQueuedCompaction(this,...args);}
 settleQueuedCompaction(...args:WithoutService<Parameters<typeof writingPart4.settleQueuedCompaction>>){return writingPart4.settleQueuedCompaction(this,...args);}
 restorePreparedNextWorkspace(...args:WithoutService<Parameters<typeof writingPart5.restorePreparedNextWorkspace>>){return writingPart5.restorePreparedNextWorkspace(this,...args);}
 restoreNextWorkspace(...args:WithoutService<Parameters<typeof writingPart5.restoreNextWorkspace>>){return writingPart5.restoreNextWorkspace(this,...args);}
 recoverNextWorkspace(...args:WithoutService<Parameters<typeof writingPart5.recoverNextWorkspace>>){return writingPart5.recoverNextWorkspace(this,...args);}
 prepareNextWorkspace(...args:WithoutService<Parameters<typeof writingPart5.prepareNextWorkspace>>){return writingPart5.prepareNextWorkspace(this,...args);}
 prepareWorkspace(...args:WithoutService<Parameters<typeof writingPart5.prepareWorkspace>>){return writingPart5.prepareWorkspace(this,...args);}
 restoreWorkspace(...args:WithoutService<Parameters<typeof writingPart5.restoreWorkspace>>){return writingPart5.restoreWorkspace(this,...args);}
 prepareProposalRollbackWithCheckpoints(...args:WithoutService<Parameters<typeof writingPart6.prepareProposalRollbackWithCheckpoints>>){return writingPart6.prepareProposalRollbackWithCheckpoints(this,...args);}
 rollbackProposalRemainderWithCheckpoints(...args:WithoutService<Parameters<typeof writingPart6.rollbackProposalRemainderWithCheckpoints>>){return writingPart6.rollbackProposalRemainderWithCheckpoints(this,...args);}
 findProposalApplication(...args:WithoutService<Parameters<typeof writingPart7.findProposalApplication>>){return writingPart7.findProposalApplication(this,...args);}
 readProposalApplication(...args:WithoutService<Parameters<typeof writingPart7.readProposalApplication>>){return writingPart7.readProposalApplication(this,...args);}
 beginProposalApplication(...args:WithoutService<Parameters<typeof writingPart7.beginProposalApplication>>){return writingPart7.beginProposalApplication(this,...args);}
 resumeProposalApplication(...args:WithoutService<Parameters<typeof writingPart7.resumeProposalApplication>>){return writingPart7.resumeProposalApplication(this,...args);}
 applyAddedProposalFile(...args:WithoutService<Parameters<typeof writingPart8.applyAddedProposalFile>>){return writingPart8.applyAddedProposalFile(this,...args);}
 applyDiskProposalFile(...args:WithoutService<Parameters<typeof writingPart8.applyDiskProposalFile>>){return writingPart8.applyDiskProposalFile(this,...args);}
 deferEditorProposalFile(...args:WithoutService<Parameters<typeof writingPart9.deferEditorProposalFile>>){return writingPart9.deferEditorProposalFile(this,...args);}
 prepareEditorProposalFile(...args:WithoutService<Parameters<typeof writingPart9.prepareEditorProposalFile>>){return writingPart9.prepareEditorProposalFile(this,...args);}
 confirmEditorProposalFile(...args:WithoutService<Parameters<typeof writingPart9.confirmEditorProposalFile>>){return writingPart9.confirmEditorProposalFile(this,...args);}
 approveNextWorkspace(...args:WithoutService<Parameters<typeof writingPart10.approveNextWorkspace>>){return writingPart10.approveNextWorkspace(this,...args);}
 approveWorkspace(...args:WithoutService<Parameters<typeof writingPart10.approveWorkspace>>){return writingPart10.approveWorkspace(this,...args);}
 revokeWorkspace(...args:WithoutService<Parameters<typeof writingPart10.revokeWorkspace>>){return writingPart10.revokeWorkspace(this,...args);}
 rejectProposal(...args:WithoutService<Parameters<typeof writingPart11.rejectProposal>>){return writingPart11.rejectProposal(this,...args);}
 reviewProposal(...args:WithoutService<Parameters<typeof writingPart11.reviewProposal>>){return writingPart11.reviewProposal(this,...args);}
 reviewProposalFile(...args:WithoutService<Parameters<typeof writingPart11.reviewProposalFile>>){return writingPart11.reviewProposalFile(this,...args);}
 preflightProposal(...args:WithoutService<Parameters<typeof writingPart12.preflightProposal>>){return writingPart12.preflightProposal(this,...args);}
 publishWorkspaceChanges(...args:WithoutService<Parameters<typeof writingPart13.publishWorkspaceChanges>>){return writingPart13.publishWorkspaceChanges(this,...args);}
 publishExternalChanges(...args:WithoutService<Parameters<typeof writingPart13.publishExternalChanges>>){return writingPart13.publishExternalChanges(this,...args);}
 recoverProposalObjects(...args:WithoutService<Parameters<typeof writingPart13.recoverProposalObjects>>){return writingPart13.recoverProposalObjects(this,...args);}
 reconcileAddedProposalFile(...args:WithoutService<Parameters<typeof writingPart14.reconcileAddedProposalFile>>){return writingPart14.reconcileAddedProposalFile(this,...args);}
 reconcileDiskProposalFile(...args:WithoutService<Parameters<typeof writingPart14.reconcileDiskProposalFile>>){return writingPart14.reconcileDiskProposalFile(this,...args);}
 readEditorRestoration(...args:WithoutService<Parameters<typeof writingPart15.readEditorRestoration>>){return writingPart15.readEditorRestoration(this,...args);}
 prepareEditorRestoration(...args:WithoutService<Parameters<typeof writingPart15.prepareEditorRestoration>>){return writingPart15.prepareEditorRestoration(this,...args);}
 prepareEditorRestorationWithCheckpoint(...args:WithoutService<Parameters<typeof writingPart15.prepareEditorRestorationWithCheckpoint>>){return writingPart15.prepareEditorRestorationWithCheckpoint(this,...args);}
 confirmEditorRestoration(...args:WithoutService<Parameters<typeof writingPart15.confirmEditorRestoration>>){return writingPart15.confirmEditorRestoration(this,...args);}
 reviewWorkspaceBinding(...args:WithoutService<Parameters<typeof writingPart16.reviewWorkspaceBinding>>){return writingPart16.reviewWorkspaceBinding(this,...args);}
 reviewOwnedWorkspaceBinding(...args:Parameters<typeof writingPart16.reviewOwnedWorkspaceBinding>){return writingPart16.reviewOwnedWorkspaceBinding(...args);}
 readOwnedWorkspaceChangeBinding(...args:Parameters<typeof writingPart16.readOwnedWorkspaceChangeBinding>){return writingPart16.readOwnedWorkspaceChangeBinding(...args);}
 reviewWorkspace(...args:WithoutService<Parameters<typeof writingPart16.reviewWorkspace>>){return writingPart16.reviewWorkspace(this,...args);}
 reviewWorkspaceChange(...args:WithoutService<Parameters<typeof writingPart16.reviewWorkspaceChange>>){return writingPart16.reviewWorkspaceChange(this,...args);}
 listWorkspaceReviews(...args:WithoutService<Parameters<typeof writingPart16.listWorkspaceReviews>>){return writingPart16.listWorkspaceReviews(this,...args);}
 rollbackDiskProposal(...args:WithoutService<Parameters<typeof writingPart17.rollbackDiskProposal>>){return writingPart17.rollbackDiskProposal(this,...args);}
 rollbackProposalRemainder(...args:WithoutService<Parameters<typeof writingPart17.rollbackProposalRemainder>>){return writingPart17.rollbackProposalRemainder(this,...args);}
 rollbackRemovedProposalFile(...args:WithoutService<Parameters<typeof writingPart18.rollbackRemovedProposalFile>>){return writingPart18.rollbackRemovedProposalFile(this,...args);}
 rollbackAddedProposalFile(...args:WithoutService<Parameters<typeof writingPart18.rollbackAddedProposalFile>>){return writingPart18.rollbackAddedProposalFile(this,...args);}
 rollbackReplacedProposalFile(...args:WithoutService<Parameters<typeof writingPart18.rollbackReplacedProposalFile>>){return writingPart18.rollbackReplacedProposalFile(this,...args);}
 applyDiskUndoFile(...args:WithoutService<Parameters<typeof writingPart19.applyDiskUndoFile>>){return writingPart19.applyDiskUndoFile(this,...args);}
 prepareEditorUndo(...args:WithoutService<Parameters<typeof writingPart20.prepareEditorUndo>>){return writingPart20.prepareEditorUndo(this,...args);}
 confirmEditorUndo(...args:WithoutService<Parameters<typeof writingPart20.confirmEditorUndo>>){return writingPart20.confirmEditorUndo(this,...args);}
 findLatestProposalUndo(...args:WithoutService<Parameters<typeof writingPart21.findLatestProposalUndo>>){return writingPart21.findLatestProposalUndo(this,...args);}
 cancelPendingProposalUndo(...args:WithoutService<Parameters<typeof writingPart21.cancelPendingProposalUndo>>){return writingPart21.cancelPendingProposalUndo(this,...args);}
 deferProposalUndo(...args:WithoutService<Parameters<typeof writingPart21.deferProposalUndo>>){return writingPart21.deferProposalUndo(this,...args);}
 startProposalUndo(...args:WithoutService<Parameters<typeof writingPart21.startProposalUndo>>){return writingPart21.startProposalUndo(this,...args);}
 prepareProposalUndo(...args:WithoutService<Parameters<typeof writingPart21.prepareProposalUndo>>){return writingPart21.prepareProposalUndo(this,...args);}
 readProposalUndo(...args:WithoutService<Parameters<typeof writingPart21.readProposalUndo>>){return writingPart21.readProposalUndo(this,...args);}
 previewProposalUndo(...args:WithoutService<Parameters<typeof writingPart22.previewProposalUndo>>){return writingPart22.previewProposalUndo(this,...args);}
 reconcileDiskUndoFile(...args:WithoutService<Parameters<typeof writingPart23.reconcileDiskUndoFile>>){return writingPart23.reconcileDiskUndoFile(this,...args);}
 readUndoEditorRestoration(...args:WithoutService<Parameters<typeof writingPart24.readUndoEditorRestoration>>){return writingPart24.readUndoEditorRestoration(this,...args);}
 prepareUndoEditorRestoration(...args:WithoutService<Parameters<typeof writingPart24.prepareUndoEditorRestoration>>){return writingPart24.prepareUndoEditorRestoration(this,...args);}
 prepareUndoEditorRestorationWithCheckpoint(...args:WithoutService<Parameters<typeof writingPart24.prepareUndoEditorRestorationWithCheckpoint>>){return writingPart24.prepareUndoEditorRestorationWithCheckpoint(this,...args);}
 confirmUndoEditorRestoration(...args:WithoutService<Parameters<typeof writingPart24.confirmUndoEditorRestoration>>){return writingPart24.confirmUndoEditorRestoration(this,...args);}
 resumeProposalUndo(...args:WithoutService<Parameters<typeof writingPart25.resumeProposalUndo>>){return writingPart25.resumeProposalUndo(this,...args);}
 resumeProposalUndoWithCheckpoints(...args:WithoutService<Parameters<typeof writingPart25.resumeProposalUndoWithCheckpoints>>){return writingPart25.resumeProposalUndoWithCheckpoints(this,...args);}
 rollbackDiskProposalUndo(...args:WithoutService<Parameters<typeof writingPart26.rollbackDiskProposalUndo>>){return writingPart26.rollbackDiskProposalUndo(this,...args);}
 rollbackDiskProposalUndoWithCheckpoints(...args:WithoutService<Parameters<typeof writingPart26.rollbackDiskProposalUndoWithCheckpoints>>){return writingPart26.rollbackDiskProposalUndoWithCheckpoints(this,...args);}
 prepareProposalUndoRollback(...args:WithoutService<Parameters<typeof writingPart26.prepareProposalUndoRollback>>){return writingPart26.prepareProposalUndoRollback(this,...args);}
 prepareProposalUndoRollbackWithCheckpoints(...args:WithoutService<Parameters<typeof writingPart26.prepareProposalUndoRollbackWithCheckpoints>>){return writingPart26.prepareProposalUndoRollbackWithCheckpoints(this,...args);}
 rollbackDiskUndoFile(...args:WithoutService<Parameters<typeof writingPart27.rollbackDiskUndoFile>>){return writingPart27.rollbackDiskUndoFile(this,...args);}
}
export function validateScope(record:SubmissionRecord,manuscript:string){if(record.input.context.length===0)throw new WritingSubmissionError('Input',new SubmissionError('Corrupt'));let retrievalTrace:string|null=null;for(const source of record.input.context){let anchor:JsonValue;try{if(source.anchor===null)throw new Error();anchor=decodeJsonValue(Buffer.from(source.anchor));}catch{throw new WritingSubmissionError('Input',new SubmissionError('Corrupt'));}const value=isJsonObject(anchor)?anchor:{};if(value.supplementalContext===true)continue;const matches=value.manuscriptId===manuscript;if(source.kind==='manuscript'){if(!matches)throw new WritingSubmissionError('Unbound');}else if(source.kind==='retrieval'){const trace=value.traceId;if(typeof trace!=='string')throw new WritingSubmissionError('Input',new SubmissionError('Corrupt'));const previous=retrievalTrace;retrievalTrace=trace;if(!matches||source.sourceId!==`retrieval:${trace}`||source.revision!==`trace:${trace}`||previous!==null)throw new WritingSubmissionError('Unbound');}else throw new WritingSubmissionError('Unbound');}}
/** What Core itself requires inside its transaction: the conversation is active and bound to the resource. Whether the resource may still host a session is the package's answer, taken before the connection (`scope.mts`). */
export async function checkBinding(db:Connection,conversation:string,manuscript:string){let row;try{row=await db.get(SQL['root.rs:check_binding'][0],[conversation,manuscript]);if(!row)throw new Error('QueryReturnedNoRows');}catch(cause){throw new WritingSubmissionError('Sql',cause);}if(!Boolean(Object.values(row)[0]))throw new WritingSubmissionError('Unbound');}
