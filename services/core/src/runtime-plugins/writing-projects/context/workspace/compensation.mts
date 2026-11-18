// Original core/runtime_plugins/writing_projects/context/workspace/compensation.rs, Workbench c54f796.
import type {Binding} from '../../context.mts';
import type {AppStore} from '../../../../storage/app-store.mts';
import type {WorkerRetention} from '../../../../agent/repository/index.mts';
import type {ApplicationScope} from '../../../../agent/repository/proposal-applications.mts';
import type {WritingWorkspaceRequest} from '../../../../agent/writing-workspace.mts';
import type {UndoCheckpointVersion} from '../../../../agent/writing-submission/workspace/index.mts';
import {checkWithSource as checkApplication,type RollbackStage} from '../../../../agent/writing-submission/workspace/application-rollback-check.mts';
import {checkWithSource as checkUndo,type UndoRollbackCheck} from '../../../../agent/writing-submission/workspace/undo-rollback-plan.mts';
import {rollbackWithIndex as rollbackApplication,type RollbackKind} from '../../../../agent/writing-submission/workspace/rollback-removed.mts';
import {rollbackWithIndex as rollbackUndo} from '../../../../agent/writing-submission/workspace/undo-rollback.mts';
import {withSnapshotSource,withSource} from '../workspace.mts';
import {WorkspaceSource} from './source.mts';
export function checkApplicationCompensation(binding:Binding,store:AppStore,scope:ApplicationScope,request:WritingWorkspaceRequest,proofs:readonly UndoCheckpointVersion[],stage:RollbackStage,retention:WorkerRetention){return withSnapshotSource(binding,store,scope.operation,request,retention,(owner,_manuscript,source)=>source.withRequest(request=>checkApplication(owner,scope,request,proofs,stage,source)));}
export function checkUndoCompensation(binding:Binding,store:AppStore,request:WritingWorkspaceRequest,input:UndoRollbackCheck,retention:WorkerRetention){return withSnapshotSource(binding,store,input.operation,request,retention,(owner,_manuscript,source)=>source.withRequest(request=>checkUndo(owner,request,input,source)));}
export function rollbackApplicationFile(binding:Binding,store:AppStore,scope:ApplicationScope,path:string,kind:RollbackKind,retention:WorkerRetention){return withSource(binding,store,WorkspaceSource.reconciliation(binding.clone(),scope.operation),retention,(owner,source)=>rollbackApplication(owner,scope,path,kind,path=>source.captureIndex(path)));}
export function rollbackUndoFile(binding:Binding,store:AppStore,original:ApplicationScope,operation:string,path:string,retention:WorkerRetention){return withSource(binding,store,WorkspaceSource.reconciliation(binding.clone(),operation),retention,(owner,source)=>rollbackUndo(owner,original,operation,path,path=>source.captureIndex(path)));}
