// Stored/candidate snapshots retain formal S separately from review B and candidate D.
import { defineSerde } from '@research-assistant/workbench-backend-sdk/serde';
import { encodeJsonValue } from '@research-assistant/workbench-backend-sdk/json-wire';
import { object as addressObject } from '@research-assistant/agent-core/text-patch/address';
import { NoteDocumentSerde, type NoteDocument } from '../../../notes/model.mts';
import { PageStateSerde, read, type PageState } from '../../../notes/text-change-set.mts';
import type { Connection } from '../../../storage/connection.mts';
import { TEXT_SQL } from '../original-sql.mts';

export type StoredNote = PageState;
export { PageStateSerde as StoredNoteSerde };

export interface ReviewMetadata {
  exists: boolean;
  title: string | null;
  parentId: string | null;
  position: bigint;
  status: string | null;
}

export interface PendingNote {
  path: string;
  originalPath: string;
  scopeRequestId: string;
  baseline: StoredNote | null;
  candidate: StoredNote | null;
  saved: StoredNote | null;
  reviewDocument: NoteDocument | null;
  reviewMetadata: ReviewMetadata | null;
  reviewedMetadata: boolean;
  manualEdited: boolean;
  imports: [string, string][];
}
export const ReviewMetadataSerde = defineSerde<ReviewMetadata>({
  kind: 'struct',
  denyUnknown: true,
  fields: {
    exists: { shape: { kind: 'bool' } },
    title: { shape: { kind: 'option', item: { kind: 'string' } } },
    parentId: { shape: { kind: 'option', item: { kind: 'string' } } },
    position: { shape: { kind: 'i64' } },
    status: { shape: { kind: 'option', item: { kind: 'string' } } },
  },
});
export const PendingNoteSerde = defineSerde<PendingNote>({
  kind: 'struct',
  denyUnknown: true,
  fields: {
    path: { shape: { kind: 'string' } },
    originalPath: { shape: { kind: 'string' } },
    scopeRequestId: { shape: { kind: 'uuid' } },
    baseline: { shape: { kind: 'option', item: { kind: 'ref', resolve: () => PageStateSerde.shape } } },
    candidate: { shape: { kind: 'option', item: { kind: 'ref', resolve: () => PageStateSerde.shape } } },
    saved: {
      shape: { kind: 'option', item: { kind: 'ref', resolve: () => PageStateSerde.shape } },
      default: null,
    },
    reviewDocument: { shape: { kind: 'option', item: NoteDocumentSerde.shape }, default: null },
    reviewMetadata: { shape: { kind: 'option', item: ReviewMetadataSerde.shape }, default: null },
    reviewedMetadata: { shape: { kind: 'bool' }, default: false },
    manualEdited: { shape: { kind: 'bool' }, default: false },
    imports: {
      shape: { kind: 'array', item: { kind: 'tuple', items: [{ kind: 'string' }, { kind: 'string' }] } },
      default: [],
    },
  },
});
export const PendingNotesSerde = defineSerde<PendingNote[]>({ kind: 'array', item: PendingNoteSerde.shape });

export function load(db: Connection, page: string) {
  return read(db, page);
}

export function canonical(note: StoredNote) {
  return addressObject('notes', [note.pageId]);
}

function decodePending(raw: string) {
  const note = PendingNoteSerde.decode(Buffer.from(raw));
  const page = note.candidate ?? note.baseline;
  if (page)
    note.path = canonical(page);
  return note;
}

export async function pendingAliasTargets(db: Connection, conversation: string, path: string): Promise<string[]> {
  const rows = await db.all(TEXT_SQL['note/storage.rs:pending_alias_targets'][0], [conversation, path]);
  return rows.map(row => String(row.page_id));
}

export async function pendingForTargets(db: Connection, conversation: string, targets: ReadonlySet<string>): Promise<PendingNote[]> {
  const rows = await db.all(TEXT_SQL['note/storage.rs:pending_for_targets'][0], [
    conversation,
    new TextDecoder().decode(encodeJsonValue([...targets].sort((a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b))))),
  ]);
  return rows.map(row => decodePending(String(row.candidate_json)));
}

export async function pending(db: Connection, conversation: string): Promise<PendingNote[]> {
  return (await db.all(TEXT_SQL['note/storage.rs:pending'][0], [conversation])).map(row => decodePending(String(row.candidate_json)));
}
