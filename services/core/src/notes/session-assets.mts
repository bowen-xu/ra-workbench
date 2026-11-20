import {isJsonObject} from '@research-assistant/workbench-backend-sdk/json-wire';
// Original core/notes/session_assets.rs. Read-side keepalives do not mutate HBS state.
import type {JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import type {AppStore} from '../storage/app-store.mts';
import type {NoteDocumentBlock, NoteDocumentSnapshot} from './model.mts';
import {loadDocumentFrom} from './document-repository.mts';
import {read} from '../hbs-storage.mts';
import {read as readPreservation} from '../hbs-storage/preservation.mts';
function retainValueAssets(store: AppStore, value: JsonValue): void {
  if (Array.isArray(value)) {for (const child of value) retainValueAssets(store, child);}
  else if (isJsonObject(value)) {
    const id = value.assetId; if (typeof id === 'string' && /^[0-9a-fA-F]{64}$/.test(id)) store.retainContentForSession(id);
    for (const child of Object.values(value)) retainValueAssets(store, child);
  }
}
export async function loadDocumentForSession(store: AppStore, pageId: string): Promise<NoteDocumentSnapshot> {
  await using contentRead = await store.contentRead();
  return store.query(async db => {
    const snapshot = await loadDocumentFrom(db, pageId);
    function retainBlocks(blocks: readonly NoteDocumentBlock[]): void {for (const block of blocks) {retainValueAssets(store, block.content); retainBlocks(block.children);}}
    retainBlocks(snapshot.document.blocks); return snapshot;
  });
}
export type HbsRead = 'Document' | 'Preservation';
export async function readHbsForSession(store: AppStore, kind: string, resourceId: string, mode: HbsRead): Promise<JsonValue> {
  await using contentRead = await store.contentRead();
  return store.query(async db => {
    const snapshot = mode === 'Document' ? await read(db, kind, resourceId)
      : await readPreservation(store.generationPolicySource(), store.paperReadingSource(), db, kind, resourceId);
    if (kind === 'note') retainValueAssets(store, snapshot); return snapshot;
  });
}
