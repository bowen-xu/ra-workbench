// Original core/notes/export_assets.rs: consumer clones retain the same AppStore.
import type {AppStore} from '../storage/app-store.mts';
import {readNoteAssetAt} from './assets.mts';
import {readText, requiredRow} from './sql-values.mts';
export interface NoteExportAsset {readonly bytes: Uint8Array; readonly mimeType: string}
export interface NoteExportAssets {readExportAsset(id: string): Promise<NoteExportAsset>}
export class NoteExportAssetReader implements NoteExportAssets {
  private constructor(private readonly store: AppStore) {}
  static forStore(store: AppStore): NoteExportAssetReader {return new NoteExportAssetReader(store.clone());}
  clone(): NoteExportAssetReader {return new NoteExportAssetReader(this.store.clone());}
  readExportAsset(id: string): Promise<NoteExportAsset> {return readExportAsset(this.store, id);}
}
export async function readExportAsset(store: AppStore, id: string): Promise<NoteExportAsset> {
  try {
    await using contentRead = await store.contentRead();
    return await store.query(async connection => {
      const bytes = await readNoteAssetAt(connection, store.contentDirectory(), id);
      const row = await requiredRow(connection, 'select mime_type from content_objects where sha256=?1', [id]);
      return {bytes, mimeType: readText(row, 'mime_type')};
    });
  } catch (cause) {throw new Error(`NOTE_EXPORT_ASSET_READ：${cause instanceof Error ? cause.message : String(cause)}`, {cause});}
}
