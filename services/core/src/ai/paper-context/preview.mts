// Original core/ai/paper_context/preview.rs, Workbench c54f796.
import type {AppStore} from '../../storage/app-store.mts';
import {OwnedTransaction} from '../../hbs-storage/boundary.mts';
import {validatePaperContextRequest, type PaperContextRequest, type PaperContextPreview} from '@research-assistant/workbench-backend-sdk/paper-context-preview';
export const agentPreviewPaperContext = previewContext;
export async function previewContext(store: AppStore, request: PaperContextRequest): Promise<PaperContextPreview> {
  validatePaperContextRequest(request); const binding = store.nativeNoteTrace(); if (binding) {const result = await binding.service.previewPaperContext(store.clone(), binding.packageKey, request); if ('Err' in result) throw result.Err; return result.Ok;}
  return store.clone().blocking(async local => {try {await using db = await local.connection(); await using tx = await OwnedTransaction.begin(db.raw); const source = local.requirePaperReadingSource(); return await source.preview(tx.connection, request);} catch {throw 'unavailable';}});
}
