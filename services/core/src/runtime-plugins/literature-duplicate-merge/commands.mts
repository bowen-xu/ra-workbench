import type {AppStore} from '../../storage/index.mts';
import type {LiteratureTraceService} from '../literature-trace/service.mts';
export function mergeRuntimeDuplicateCandidate(store:AppStore,service:LiteratureTraceService,packageKey:string,candidateId:string,survivorItemId:string){return service.mergeDuplicateCandidate(store.sharedAgentConnection(),packageKey,candidateId,survivorItemId);}
