// Original export commands and untagged Native/export route errors.
import type {AppStore} from '../storage/index.mts';
import {ResearchExportManager,ResearchExportCommandError,ResearchExportError,type ResearchExportRequest} from '../runtime-plugins/literature-export/index.mts';
import type {LiteratureTraceService} from '../runtime-plugins/literature-trace/service.mts';
import {NativeHostError,NativeProfile} from '../runtime-plugins/native/index.mts';
export {ResearchExportManager};
export class ResearchExportRouteError extends Error{private constructor(readonly kind:'Native'|'Export',readonly detail:NativeHostError|ResearchExportCommandError){super(detail.message);this.name='ResearchExportRouteError';}static fromNative(error: unknown){if (!(error instanceof NativeHostError)) throw error; return new ResearchExportRouteError('Native',error);}static fromExport(error:ResearchExportError){return new ResearchExportRouteError('Export',ResearchExportCommandError.from(error));}toJSON(){return this.detail.toJSON();}}
export async function exportResearchKnowledge(store:AppStore,manager:ResearchExportManager,request:ResearchExportRequest){const binding=store.nativeNoteTrace();if(binding!==null){try{return await binding.service.researchExport(store,binding.packageKey,manager,request.targetDirectory);}catch(cause){throw ResearchExportRouteError.fromNative(cause);}}throw unavailable();}
export function cancelResearchExport(manager:ResearchExportManager){return manager.cancel();}
export function exportRuntimeResearchKnowledge(store:AppStore,service:LiteratureTraceService,manager:ResearchExportManager,packageKey:string,request:ResearchExportRequest){return service.researchExport(store,packageKey,manager,request.targetDirectory);}
export function cancelRuntimeResearchExport(service:LiteratureTraceService,manager:ResearchExportManager,packageKey:string){return service.cancelResearchExport(packageKey,manager);}
function unavailable(){return ResearchExportRouteError.fromNative(NativeHostError.forProfile(NativeProfile.NoteTraceDecision,'capability_unavailable','literature.research-export 不可用。'));}
