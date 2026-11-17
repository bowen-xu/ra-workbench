// Original core/ai/paper_context/prepare.rs, Workbench c54f796.
import type {AppStore} from '../../storage/app-store.mts';
import {AiCommandError, AiError} from '../error.mts';
import {PaperReadingImages} from '../reading-support.mts';
import {PrepareRequest, type Preparation, type PaperAiReadingPrepareResult} from '../paper-reading-contracts.mts';
export const preparePaperAiReadingContext = prepareReadingContext;
export async function prepareReadingContext(store: AppStore, paper: string, attachments: readonly string[]): Promise<PaperAiReadingPrepareResult> {
  const binding = store.nativeNoteTrace(); if (binding) return binding.service.preparePaperReadingContext(store.clone(), binding.packageKey, paper, attachments);
  try {return await store.blocking(async owned => {await using db = await owned.connection(); return owned.requirePaperReadingSource().prepare(db.raw, paper, attachments);});} catch (cause) {throw AiCommandError.from(cause instanceof AiError ? cause : new AiError('TemporaryUnavailable'));}
}
function prepareError(error: unknown): string {return error instanceof AiError && error.kind === 'InvalidInput' ? 'invalidInput' : 'unavailable';}
export const agentPreparePaperContext = prepareContext;
export async function prepareContext(store: AppStore, request: PrepareRequest): Promise<Preparation> {
  request.validate(); const binding = store.nativeNoteTrace(); if (binding) return binding.service.preparePaperContext(store.clone(), binding.packageKey, request);
  return store.blocking(async owned => {let db; try {db = await owned.connection();} catch {throw 'unavailable';} await using guard = db;
    try {const source = owned.requirePaperReadingSource(); const prepared = await source.build(db.raw, request.paperId, request.attachmentIds); if (!source.snapshotReady(prepared)) throw 'conflict'; const reading = prepared.intoReadingResult(null, null); const assets = request.imageAssets.length === 0 ? new Map() : await source.saveImages(new PaperReadingImages(db.raw, owned), request.imageAssets); if (request.imageAssets.length > 0) await source.validateImages(reading, assets); const snapshot = await source.persist(db.raw, request.paperId, reading, assets); return {schemaVersion: 1, paperId: snapshot.paperId, snapshotId: snapshot.id, contextHash: snapshot.contextHash};} catch (cause) {if (cause === 'conflict') throw cause; throw prepareError(cause);}
  });
}
