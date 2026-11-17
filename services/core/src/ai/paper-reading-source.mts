// Original core/ai/paper_reading_source.rs, Workbench c54f796. Selected internal repository callbacks.
import type {Connection} from '../storage/connection.mts';
import type {StoredImageAsset} from './reading-contracts.mts';
import type {PaperReadingImages} from './reading-support.mts';
import type {PaperAiReadingPrepareResult, PreparedPaperContext, PaperContextSnapshot, PaperContextRequest, PaperContextPreview,
  SnapshotEvidenceRow, SnapshotItemGeometry, PaperAiReadingImageAssetDraft} from './paper-reading-contracts.mts';
export interface PaperReadingSource {
  attachmentPath(db: Connection, root: string, id: string): Promise<string>;
  prepare(db: Connection, paperId: string, attachments: readonly string[]): Promise<PaperAiReadingPrepareResult>;
  snapshotReady(context: PreparedPaperContext): boolean;
  build(db: Connection, paperId: string, attachments: readonly string[]): Promise<PreparedPaperContext>;
  persist(db: Connection, id: string, result: PaperAiReadingPrepareResult, assets: ReadonlyMap<string, StoredImageAsset>): Promise<PaperContextSnapshot>;
  load(db: Connection, id: string): Promise<PaperContextSnapshot>;
  recanonicalize(db: Connection, id: string): Promise<readonly [string, string]>;
  preview(db: Connection, request: PaperContextRequest): Promise<PaperContextPreview>;
  latest(db: Connection, id: string): Promise<readonly [string, string] | null>;
  snapshotHash(db: Connection, snapshot: string, item: string): Promise<string | null>;
  validationLatestSnapshot(db: Connection, id: string): Promise<string | null>;
  snapshotEvidenceRows(db: Connection, id: string): Promise<readonly SnapshotEvidenceRow[]>;
  itemGeometry(db: Connection, snapshot: string, item: string): Promise<SnapshotItemGeometry | null>;
  frozenEvidenceBelongs(db: Connection, snapshot: string, item: string): Promise<boolean>;
  saveImages(reader: PaperReadingImages, drafts: readonly PaperAiReadingImageAssetDraft[]): Promise<ReadonlyMap<string, StoredImageAsset>>;
  validateImages(result: PaperAiReadingPrepareResult, assets: ReadonlyMap<string, StoredImageAsset>): void;
}
