// Immutable original save facts, referenced by the same note transaction's receipt.
import { defineSerde } from '@research-assistant/workbench-backend-sdk/serde';
import { decodeJsonValue, encodeJsonValue, type JsonValue } from '@research-assistant/workbench-backend-sdk/json-wire';
import type { SubmissionRecord } from '@research-assistant/agent-core/submission';
import { NoteDocumentSerde, type NoteDocument } from '../../../notes/model.mts';
import type { StorageError } from '../../../storage/index.mts';
import type { Connection } from '../../../storage/connection.mts';
import type { ReviewInstall } from '../editor-barrier.mts';
import { PendingNotesSerde, type PendingNote, type StoredNote } from './storage.mts';
import { baselineDocument } from '../note-review/index.mts';
import * as patchJournal from '../patch-journal.mts';
import { field, object, requireObject } from '../json.mts';
import { TEXT_SQL } from '../original-sql.mts';

export interface Reference {
  schemaVersion: number;
  proposalId: string;
  generation: bigint;
  pageIds: string[];
  reviewBaselines: Record<string, NoteDocument>;
}
export const ReferenceSerde = defineSerde<Reference>({
  kind: 'struct',
  denyUnknown: true,
  fields: {
    schemaVersion: { shape: { kind: 'u8' } },
    proposalId: { shape: { kind: 'string' } },
    generation: { shape: { kind: 'i64' } },
    pageIds: { shape: { kind: 'array', item: { kind: 'string' } } },
    reviewBaselines: { shape: { kind: 'map', item: NoteDocumentSerde.shape } },
  },
});

export interface Delivery {
  pages: StoredNote[];
  reviews: Map<string, ReviewInstall>;
}

export class DeliveryError extends Error {
  constructor(readonly kind: 'Sql' | 'Owner' | 'Missing' | 'Invalid' | 'Publish' | 'Transaction', cause?: unknown) {
    super(kind, { cause });
  }
}

export function freeze(notes: PendingNote[], saved: readonly PendingNote[], proposal: string, generation: bigint): Reference {
  const pageIds = new Set<string>();
  const reviewBaselines: Record<string, NoteDocument> = {};
  for (const note of notes) {
    const id = (note.candidate ?? note.baseline)?.pageId;
    note.saved = id === undefined ? null : structuredClone(saved.map(note => note.saved).find(page => page?.pageId === id) ?? null);
    if (id !== undefined) {
      const original = saved.find(note => note.saved?.pageId === id);
      if (original)
        reviewBaselines[id] = baselineDocument(original);
      pageIds.add(id);
    }
  }
  return {
    schemaVersion: 1,
    proposalId: proposal,
    generation,
    pageIds: [...pageIds].sort((a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b))),
    reviewBaselines,
  };
}

export async function read(db: Connection, record: SubmissionRecord, key: string): Promise<Delivery | null> {
  if (db.inTransaction)
    throw new DeliveryError('Transaction');
  let row;
  try {
    row = await db.get(TEXT_SQL['note/delivery.rs:read'][0], [record.conversation_id, key]);
  } catch (cause) {
    throw new DeliveryError('Sql', cause);
  }
  if (!row)
    throw new DeliveryError('Missing');
  let result: JsonValue;
  try {
    result = decodeJsonValue(Buffer.from(String(row.results_json)));
  } catch {
    throw new DeliveryError('Invalid');
  }
  const raw = field(result, 'noteDelivery');
  if (raw === undefined)
    return null;
  let reference: Reference;
  try {
    reference = ReferenceSerde.decode(encodeJsonValue(raw));
  } catch {
    throw new DeliveryError('Invalid');
  }
  const ids = new Set(reference.pageIds);
  const baselines = Object.keys(reference.reviewBaselines);
  const targets = field(result, 'targets');
  if (reference.schemaVersion !== 1 || reference.generation < 1n || baselines.length !== ids.size || baselines.some(id => !ids.has(id)) || !Array.isArray(targets) || targets.length === 0 || targets.some(target => field(target, 'changeId') !== reference.proposalId || field(target, 'generation') !== reference.generation || field(target, 'status') !== 'applied')) {
    throw new DeliveryError('Invalid');
  }
  try {
    row = await db.get(TEXT_SQL['note/delivery.rs:read'][1], [record.conversation_id, reference.proposalId, reference.generation]);
  } catch (cause) {
    throw new DeliveryError('Sql', cause);
  }
  if (!row)
    throw new DeliveryError('Missing');
  let notes: PendingNote[];
  try {
    notes = PendingNotesSerde.decode(Buffer.from(String(row.notes_json)));
  } catch {
    throw new DeliveryError('Invalid');
  }
  const pages: StoredNote[] = [];
  const reviews = new Map<string, ReviewInstall>();
  for (const note of notes) {
    const page = note.saved, id = note.candidate ?? note.baseline;
    if (!page || !id || page.pageId !== id.pageId || page.document.pageId !== page.pageId || !ids.has(page.pageId) || reviews.has(page.pageId)) {
      throw new DeliveryError('Invalid');
    }
    const baseline = reference.reviewBaselines[page.pageId];
    if (!baseline || baseline.pageId !== page.pageId)
      throw new DeliveryError('Invalid');
    reviews.set(page.pageId, {
      baseline: structuredClone(baseline),
      origin: 'agent',
      requestId: null,
      addToHistory: true,
    });
    pages.push(structuredClone(page));
  }
  if (pages.length !== ids.size)
    throw new DeliveryError('Invalid');
  return { pages, reviews };
}

export function diagnostic(record: SubmissionRecord, call: string, error: DeliveryError) {
  const key = `${call}:notes`;
  const value = requireObject(error.kind === 'Sql' ? patchJournal.targetDiagnostic(record, key, 'note-delivery-read', error.cause) : error.kind === 'Owner' ? patchJournal.ownerDiagnostic(record, key, 'note-delivery-read', error.cause as StorageError) : patchJournal.unavailableReceipt(record, key, null));
  patchJournal.callIdentity(value, record, call);
  Object.assign(value, {
    targetRequestId: key,
    code: 'TEXT_PATCH_DELIVERY_UNCONFIRMED',
    phase: error.kind === 'Publish' ? 'note-delivery-publish' : 'note-delivery-read',
    safeCause: {
      Sql: 'note_delivery_read_failed',
      Owner: 'note_delivery_owner_unavailable',
      Missing: 'note_delivery_receipt_missing',
      Invalid: 'note_delivery_snapshot_invalid',
      Publish: 'note_delivery_publish_failed',
      Transaction: 'note_delivery_transaction_unconfirmed',
    }[error.kind],
  });
  return value;
}
