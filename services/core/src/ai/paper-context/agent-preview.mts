// Original core/ai/paper_context/agent_preview.rs, Workbench c54f796.
import type {Connection} from '../../storage/connection.mts';
import type {AppStore} from '../../storage/app-store.mts';
import type {PaperReadingSource} from '../paper-reading-source.mts';
import {PaperReadingImages} from '../reading-support.mts';
import type {PaperContextPreview as Preview, PaperContextRequest as Request, SourceLocation} from '../paper-reading-contracts.mts';
import type {ContextText, SubmissionImage} from '@research-assistant/agent-core/submission';
import {encodeCanonicalJsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
export type {Preview, Request, SourceLocation};
export {submissionImageReferencesFromPreview} from './agent-preview/submission-images.mts';
const MAX_ITEMS = 20_000;
export async function recanonicalizeSnapshot(source: PaperReadingSource, db: Connection, id: string) {try {return await source.recanonicalize(db, id);} catch {throw 'corrupt';}}
function materializeIn(source: PaperReadingSource, db: Connection, request: Request) {return source.preview(db, request);}
export async function materializeSubmissionContext(source: PaperReadingSource, db: Connection, paperId: string, snapshotId: string, expectedContextHash: string): Promise<ContextText[]> {return submissionContextFromPreview(await materializeIn(source, db, {paperId, snapshotId, expectedContextHash}));}
function contextEntry(preview: Preview, entry: Preview['items'][number], text: string): ContextText {
  let anchor: string; try {anchor = new TextDecoder().decode(encodeCanonicalJsonValue({paperId: preview.paperId, snapshotId: preview.snapshotId, attachmentId: entry.item.attachmentId, parseRunId: entry.item.parseRunId, kind: entry.item.kind, rawRef: entry.item.rawRef, pageIndex: entry.item.pageIndex === null ? null : BigInt(entry.item.pageIndex)}));} catch {throw 'corrupt';}
  return {sourceId: entry.sourceId, kind: 'paper', resourceId: preview.paperId, revision: preview.contextHash, anchor, text};
}
function itemText(entry: Preview['items'][number]): string | null {return entry.item.kind === 'text' ? entry.item.text : entry.item.kind === 'table' && entry.item.tableJson !== null ? new TextDecoder().decode(encodeCanonicalJsonValue(entry.item.tableJson.some)) : null;}
export function submissionContextFromPreview(preview: Preview): ContextText[] {return preview.items.flatMap(entry => {const text = itemText(entry); return text === null ? [] : [contextEntry(preview, entry, text)];});}
export async function materializeSubmissionContextForItems(source: PaperReadingSource, db: Connection, paperId: string, snapshotId: string, expectedContextHash: string, itemIds: ReadonlySet<string>): Promise<ContextText[]> {
  if (itemIds.size === 0 || itemIds.size > MAX_ITEMS) throw 'invalidInput'; const preview = await materializeIn(source, db, {paperId, snapshotId, expectedContextHash}), contexts: ContextText[] = [], found = new Set<string>();
  for (const entry of preview.items) {if (!itemIds.has(entry.item.id)) continue; found.add(entry.item.id); const text = itemText(entry); if (text !== null) contexts.push(contextEntry(preview, entry, text));} if (found.size !== itemIds.size) throw 'conflict'; return contexts;
}
export async function materializeSubmissionImagesForItems(source: PaperReadingSource, db: Connection, store: AppStore, paperId: string, snapshotId: string, expectedContextHash: string, itemIds: ReadonlySet<string> | null): Promise<SubmissionImage[]> {return submissionImagesFromPreview(await materializeIn(source, db, {paperId, snapshotId, expectedContextHash}), db, store, itemIds);}
export async function submissionImagesFromPreview(preview: Preview, db: Connection, store: AppStore, itemIds: ReadonlySet<string> | null): Promise<SubmissionImage[]> {
  const images: SubmissionImage[] = []; for (const item of preview.items.filter(value => value.item.kind === 'picture' && (itemIds === null || itemIds.has(value.item.id)))) {const hash = item.item.imageContentSha256; if (hash === null) throw 'unavailable'; let image; try {image = await new PaperReadingImages(db, store).read(hash);} catch {throw 'unavailable';} images.push({source_id: item.sourceId, media_type: image.mimeType, sha256: hash, bytes: image.bytes});} return images;
}
export async function materializeSourceLocations(source: PaperReadingSource, db: Connection, paperId: string, snapshotId: string, expectedContextHash: string, allowedSourceIds: ReadonlySet<string>): Promise<SourceLocation[]> {validateSourceLocationIds(allowedSourceIds); return sourceLocationsFromPreview(await materializeIn(source, db, {paperId, snapshotId, expectedContextHash}), allowedSourceIds);}
export function validateSourceLocationIds(allowed: ReadonlySet<string>): void {if (allowed.size === 0 || allowed.size > MAX_ITEMS) throw 'invalidInput';}
export function sourceLocationsFromPreview(preview: Preview, allowedSourceIds: ReadonlySet<string>): SourceLocation[] {const locations = preview.items.filter(entry => allowedSourceIds.has(entry.sourceId)).map(entry => ({sourceId: entry.sourceId, id: entry.item.id, attachmentId: entry.item.attachmentId, regions: entry.item.regions})); if (locations.length !== allowedSourceIds.size) throw 'conflict'; return locations;}
