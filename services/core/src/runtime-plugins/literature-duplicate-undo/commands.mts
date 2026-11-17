import type {AppStore} from '../../storage.mts';
import type {LiteratureTraceService} from '../literature-trace/service.mts';
export function undoRuntimeMergeOperation(store:AppStore,service:LiteratureTraceService,packageKey:string,operationId:string){return service.undoMergeOperation(store.sharedAgentConnection(),packageKey,operationId);}
