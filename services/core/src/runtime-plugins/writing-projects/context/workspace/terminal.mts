// Original core/runtime_plugins/writing_projects/context/workspace/terminal.rs, Workbench c54f796.
import type {Binding} from '../../context.mts';
import type {AppStore} from '../../../../storage/app-store.mts';
import {WorkerRetention} from '../../../../agent/repository/index.mts';
import {checkpointSourceError} from '../../../../agent/writing-application-commands.mts';
import * as discovery from '../../../../agent/writing-application-commands/discovery.mts';
import * as undoDiscovery from '../../../../agent/writing-application-commands/undo/discovery.mts';
import {proofWithCheckpoints,type Acknowledge} from '../../../../agent/writing-delivery-commands.mts';
import type {WorkspaceReview,Error as WorkspaceError} from '../../../../agent/writing-submission/workspace.mts';
import {withMappedSource} from '../workspace.mts';
import {WorkspaceSource} from './source.mts';
function commandError(source:WorkspaceSource|null,cause:WorkspaceError){return checkpointSourceError(cause,source?.commandScope??null);}
export function verifyRunningProof(binding:Binding,store:AppStore,request:Acknowledge,review:WorkspaceReview,deliveryId:string,providerCallId:string|null,retention:WorkerRetention){return withMappedSource(binding,store,WorkspaceSource.empty(binding.clone(),deliveryId),retention,(owner,source)=>proofWithCheckpoints(owner,request,review,deliveryId,providerCallId,(db,scope,path)=>source.commandCheckpoint(db,scope,path)),commandError);}
export async function listPendingApplications(binding:Binding,store:AppStore,request:discovery.ListRequest){await using retention=new WorkerRetention();return await withMappedSource(binding,store,WorkspaceSource.empty(binding.clone(),'00000000-0000-0000-0000-000000000000'),retention,(owner,source)=>discovery.listWithCheckpoints(owner,request,(db,scope,path)=>source.commandCheckpoint(db,scope,path)),commandError);}
export async function listPendingUndos(binding:Binding,store:AppStore,request:undoDiscovery.ListRequest){await using retention=new WorkerRetention();return await withMappedSource(binding,store,WorkspaceSource.empty(binding.clone(),'00000000-0000-0000-0000-000000000000'),retention,(owner,source)=>undoDiscovery.listWithCheckpoints(owner,request,(db,scope,path)=>source.commandCheckpoint(db,scope,path)),commandError);}
