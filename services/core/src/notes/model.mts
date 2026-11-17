// Original core/notes/model.rs at c54f796; shared documents keep their single SDK owner.
import {note_document} from '@research-assistant/workbench-backend-sdk';
import type {SourceSelectorV2} from './model.wire.mts';
export * from './model.wire.mts';
export type NoteDocument = note_document.NoteDocument;
export type NoteDocumentBlock = note_document.NoteDocumentBlock;
export const NoteDocumentSerde = note_document.NoteDocumentSerde;
export const NoteDocumentBlockSerde = note_document.NoteDocumentBlockSerde;
const MAX_TITLE_LENGTH = 240;
const trim = (value: string): string => value.replace(/^\p{White_Space}+|\p{White_Space}+$/gu, '');
export function sourceSelectorIsValidFor(selector: SourceSelectorV2, pageIndex: bigint, attachmentSha256: string, quoteExact: string): boolean {
  if (selector.schemaVersion !== 2n || selector.segments.length < 1 || selector.segments.length > 2
    || selector.attachmentSha256 !== attachmentSha256 || selector.segments[0]?.pageIndex !== pageIndex) return false;
  const validSegments = selector.segments.every(segment => segment.pageIndex >= 0n && segment.rects.every(rect =>
    Number.isFinite(rect.x) && Number.isFinite(rect.y) && Number.isFinite(rect.width) && Number.isFinite(rect.height) && rect.width > 0 && rect.height > 0));
  const first = selector.segments[0], second = selector.segments[1];
  const adjacent = second === undefined || first !== undefined && (first.pageIndex - second.pageIndex === 1n || second.pageIndex - first.pageIndex === 1n);
  return validSegments && selector.segments.map(segment => segment.exactText).join('\n') === quoteExact && adjacent;
}
export function validateStatus(status: string): boolean {return ['active', 'archived', 'trashed'].includes(status);}
export function validateTitle(title: string): string | null {
  const normalized = trim(title); if ([...normalized].length > MAX_TITLE_LENGTH) return null; return normalized === '' ? '无标题' : normalized;
}
export function readingNoteTypeToBlockType(noteType: string): string | null {
  switch (noteType) {case 'highlight': return 'reading_highlight'; case 'annotation': return 'reading_annotation'; case 'page_note': return 'reading_page_note'; default: return null;}
}
