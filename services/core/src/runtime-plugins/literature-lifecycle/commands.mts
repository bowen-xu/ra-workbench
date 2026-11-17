// Original lifecycle command; finite IPC registration belongs to the central assembly pass.
import type {LifecycleRequestV1} from '@research-assistant/workbench-backend-sdk/literature-lifecycle';
import type {AppStore} from '../../storage/app-store.mts';
import type {LiteratureTraceService} from '../literature-trace/service.mts';
import {applyLiteratureLifecycle} from '../literature-trace/service/lifecycle.mts';
export function applyRuntimeLiteratureLifecycle(store: AppStore, service: LiteratureTraceService, packageKey: string, request: LifecycleRequestV1): Promise<void> {return applyLiteratureLifecycle(service, store.sharedAgentConnection(), packageKey, request);}
