// Original literature_doi_commands.rs; selected package receives typed inputs only.
import type {MetadataPreviewV1} from '@research-assistant/workbench-backend-sdk/doi-metadata';
import type {AppStore} from '../storage/app-store.mts';
import type {LiteratureTraceService} from './literature-trace/service.mts';
import {previewDoi} from './literature-trace/service/doi.mts';
export function previewRuntimeDoiMetadata(store: AppStore, service: LiteratureTraceService, packageKey: string, doi: string, itemId: string | null): Promise<MetadataPreviewV1> {return previewDoi(service, store.sharedAgentConnection(), packageKey, doi, itemId);}
