// Original core/runtime_plugins/writing_projects/context/workspace/undo.rs, Workbench c54f796.
import type {Binding} from '../../context.mts';
import type {AppStore} from '../../../../storage/app-store.mts';
import type {WorkerRetention} from '../../../../agent/repository/index.mts';
import type {ApplicationScope} from '../../../../agent/repository/proposal-applications.mts';
import type {WritingWorkspaceRequest} from '../../../../agent/writing-workspace.mts';
import {admit,type Admission} from '../../../../agent/writing-submission/workspace/undo-admission.mts';
import {applyWithIndex} from '../../../../agent/writing-submission/workspace/undo-disk.mts';
import {reconcileWithIndex} from '../../../../agent/writing-submission/workspace/undo-reconcile.mts';
import {withSnapshotSource,withSource} from '../workspace.mts';
import {WorkspaceSource} from './source.mts';
export function admitUndo(binding:Binding,store:AppStore,request:WritingWorkspaceRequest,admission:Admission,retention:WorkerRetention){return withSnapshotSource(binding,store,admission.operation,request,retention,(owner,_manuscript,source)=>admit(owner,admission.original,admission.operation,admission.kind,(db,root,identity)=>source.captureUndo(db,root,identity,admission.checkpoints)));}
export function applyUndoFile(binding:Binding,store:AppStore,original:ApplicationScope,operation:string,path:string,retention:WorkerRetention){return withSource(binding,store,WorkspaceSource.empty(binding.clone(),operation),retention,(owner,source)=>applyWithIndex(owner,original,operation,path,path=>source.captureIndex(path)));}
export function reconcileUndoFile(binding:Binding,store:AppStore,original:ApplicationScope,operation:string,path:string,retention:WorkerRetention){return withSource(binding,store,WorkspaceSource.reconciliation(binding.clone(),operation),retention,(owner,source)=>reconcileWithIndex(owner,original,operation,path,path=>source.captureIndex(path)));}
