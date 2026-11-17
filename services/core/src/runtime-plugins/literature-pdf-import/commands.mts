// Original literature_pdf_import/commands.rs.
import type {ImportedJob} from '@research-assistant/workbench-backend-sdk/import-jobs';
import type {PdfImportCandidate} from '@research-assistant/workbench-backend-sdk/pdf-import';
import type {AppStore} from '../../storage/app-store.mts';
import type {LiteratureTraceService} from '../literature-trace/service.mts';
import {startPdfImport} from '../literature-trace/service/pdf-import.mts';
export function startRuntimePdfImport(store: AppStore, service: LiteratureTraceService, packageKey: string, candidates: readonly PdfImportCandidate[]): Promise<ImportedJob> {return startPdfImport(service, store.clone(), packageKey, candidates);}
