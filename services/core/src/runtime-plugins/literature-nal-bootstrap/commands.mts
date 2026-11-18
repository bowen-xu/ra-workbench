// Original commands.rs. Electron command composition binds this same Core service.
import type {AppStore} from '../../storage/index.mts';
import type {LiteratureTraceService} from '../literature-trace/service.mts';
export function readRuntimeNalNetwork(store: AppStore, service: LiteratureTraceService, packageKey: string) {return service.readNalBootstrap(store.sharedAgentConnection(), packageKey);}
