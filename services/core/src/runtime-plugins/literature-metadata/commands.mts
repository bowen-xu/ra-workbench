// Original metadata command; finite service/IPC registration remains central assembly work.
import type {MetadataRequestV1, MetadataResultV1} from '@research-assistant/workbench-backend-sdk/metadata';
import type {AppStore} from '../../storage/app-store.mts';
import type {LiteratureTraceService} from '../literature-trace/service.mts';
import {applyMetadata} from '../literature-trace/service/metadata.mts';
export function applyRuntimeLiteratureMetadata(store: AppStore, service: LiteratureTraceService, packageKey: string, request: MetadataRequestV1): Promise<MetadataResultV1> {return applyMetadata(service, store.sharedAgentConnection(), packageKey, request);}
