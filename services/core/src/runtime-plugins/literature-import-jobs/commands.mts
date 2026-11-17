// Original literature_import_jobs/commands.rs; fixed App-owned connection and selected package.
import type {ImportJobsRequestV1, ImportJobsResultV1} from '@research-assistant/workbench-backend-sdk/import-jobs';
import type {AppStore} from '../../storage/app-store.mts';
import type {LiteratureTraceService} from '../literature-trace/service.mts';
import {applyImportJobs} from '../literature-trace/service/import-jobs.mts';
export function applyRuntimeLiteratureImportJobs(store: AppStore, service: LiteratureTraceService, packageKey: string, request: ImportJobsRequestV1): Promise<ImportJobsResultV1> {return applyImportJobs(service, store.sharedAgentConnection(), packageKey, request);}
