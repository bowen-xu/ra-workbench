// Original literature_attachments/mod.rs. Core keeps all file, SQL and lifetime owners.
import type {AttachmentRemovalResult, PageText, ReadingPosition, SaveReadingStateInputV1} from '@research-assistant/workbench-backend-sdk/attachments';
import type {CatalogAttachment} from '@research-assistant/workbench-backend-sdk/catalog';
export {attach, attachSource, contentPath, execute} from './execute.mts';
export {AttachmentFailure, AttachmentProgress, AttachmentSql} from './failure.mts';
export {AttachmentResources} from './resources.mts';
export interface AttachmentApplication {revealItemsInDirectory(paths: readonly string[]): Promise<void>}
export type AttachmentRequest = {kind: 'attach'; itemId: string; path: string}
  | {kind: 'rename'; itemId: string; attachmentId: string; displayName: string}
  | {kind: 'remove'; itemId: string; attachmentId: string}
  | {kind: 'read'; attachmentId: string}
  | {kind: 'reveal'; attachmentIds: readonly string[]; app: AttachmentApplication}
  | {kind: 'saveState'; input: SaveReadingStateInputV1}
  | {kind: 'getState'; itemId: string; attachmentId: string}
  | {kind: 'isIndexed'; attachmentId: string}
  | {kind: 'index'; itemId: string; attachmentId: string; pages: readonly PageText[]};
export type AttachmentResult = {kind: 'attachment'; value: CatalogAttachment} | {kind: 'removed'; value: AttachmentRemovalResult}
  | {kind: 'bytes'; value: Uint8Array} | {kind: 'state'; value: ReadingPosition | null} | {kind: 'indexed'; value: boolean} | {kind: 'done'};
