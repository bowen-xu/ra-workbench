// Original core/runtime_plugins/writing_projects/context/workspace/editor_restoration.rs, Workbench c54f796.
import type {Binding} from '../../context.mts';
import type {AppStore} from '../../../../storage/app-store.mts';
import type {WorkerRetention} from '../../../../agent/repository/index.mts';
import type {ApplicationScope} from '../../../../agent/repository/proposal-applications.mts';
import type {EditorObservation,UndoCheckpointVersion} from '../../../../agent/writing-submission/workspace/index.mts';
import {prepareWithSource as restore} from '../../../../agent/writing-submission/workspace/restore-editor.mts';
import {prepareWithSource as undoRestore} from '../../../../agent/writing-submission/workspace/undo-restore-editor.mts';
import {withSource} from '../workspace.mts';
import {WorkspaceSource} from './source.mts';
export function prepareEditorCompensation(binding:Binding,store:AppStore,scope:ApplicationScope,restoreId:string,current:EditorObservation,proof:UndoCheckpointVersion|null,retention:WorkerRetention){return withSource(binding,store,WorkspaceSource.editor(binding.clone(),scope.operation,current),retention,(owner,source)=>source.prepareEditor(restoreId,current=>restore(owner,scope,restoreId,current,proof,source)));}
export function prepareUndoEditorCompensation(binding:Binding,store:AppStore,original:ApplicationScope,operation:string,restoreId:string,current:EditorObservation,proof:UndoCheckpointVersion|null,retention:WorkerRetention){return withSource(binding,store,WorkspaceSource.editor(binding.clone(),operation,current),retention,(owner,source)=>source.prepareEditor(restoreId,current=>undoRestore(owner,original,operation,restoreId,current,proof,source)));}
