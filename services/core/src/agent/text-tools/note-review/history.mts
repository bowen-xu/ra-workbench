// Trusted rich-review history and exact-request receipts share the original mutation transaction.
import { createHash } from 'node:crypto';
import type { Connection } from '../../../storage/connection.mts';
import { defineSerde } from '@research-assistant/workbench-backend-sdk/serde';
import { RequestSerde, ReceiptSerde, metadataEqual, baselineMetadata, baselineDocument, id, type Request, type Receipt } from './index.mts';
import { ReviewMetadataSerde, StoredNoteSerde, PendingNotesSerde, PendingNoteSerde, load, type StoredNote, type PendingNote } from '../note/storage.mts';
import * as decisions from '../decisions.mts';
import * as chunks from './chunks.mts';
import * as persistence from './persistence.mts';
import { TEXT_SQL } from '../original-sql.mts';

const StoredNotesSerde = defineSerde<StoredNote[]>({ kind: 'array', item: { kind: 'ref', resolve: () => StoredNoteSerde.shape } });

function fingerprint(request: Request) {
  return createHash('sha256').update(RequestSerde.encode(request)).digest('hex');
}

export async function existing(db: Connection, request: Request): Promise<Receipt | null> {
  await decisions.active(db, request.conversationId);
  const row = await db.get(TEXT_SQL['note_review/history.rs:existing'][0], [request.requestId]);
  if (!row)
    return null;
  if (row.input_sha256 !== fingerprint(request)) {
    throw new Error('request identity belongs to another rich review operation');
  }
  return ReceiptSerde.decode(Buffer.from(String(row.result_json)));
}

export async function persist(db: Connection, request: Request, receipt: Receipt, before: readonly PendingNote[], after: readonly PendingNote[]) {
  const formal: StoredNote[] = [];
  for (const note of after) {
    try {
      formal.push(await load(db, id(note)));
    } catch (cause) {
      if (note.baseline !== null)
        throw cause;
    }
  }
  await db.run(TEXT_SQL['note_review/history.rs:persist'][0], [
    request.requestId,
    request.conversationId,
    request.proposalId,
    fingerprint(request),
    new TextDecoder().decode(ReceiptSerde.encode(receipt)),
    new TextDecoder().decode(PendingNotesSerde.encode([...before])),
    new TextDecoder().decode(PendingNotesSerde.encode([...after])),
    new TextDecoder().decode(StoredNotesSerde.encode(formal)),
  ]);
}

async function source(db: Connection, request: Request): Promise<[PendingNote[], PendingNote[], StoredNote[]]> {
  if (request.historyRequestId === null) {
    throw new Error('restore requires an original history request');
  }
  let row;
  try {
    row = await db.get(TEXT_SQL['note_review/history.rs:source'][0], [request.historyRequestId, request.conversationId, request.proposalId]);
    if (!row)
      throw new Error();
  } catch {
    throw new Error('trusted review history is unavailable');
  }
  return [
    PendingNotesSerde.decode(Buffer.from(String(row.before_json))),
    PendingNotesSerde.decode(Buffer.from(String(row.after_json))),
    StoredNotesSerde.decode(Buffer.from(String(row.formal_json))),
  ];
}

export async function targets(db: Connection, request: Request) {
  const [before, after] = await source(db, request);
  return new Set([...before, ...after].map(id).sort((a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b))));
}

function reviewEqual(a: readonly PendingNote[], b: readonly PendingNote[]) {
  return a.length === b.length && a.every(left => {
    const right = b.find(right => id(left) === id(right));
    return right !== undefined && metadataEqual(left.candidate, right.candidate) && left.reviewedMetadata === right.reviewedMetadata && Buffer.from(ReviewMetadataSerde.encode(baselineMetadata(left))).equals(Buffer.from(ReviewMetadataSerde.encode(baselineMetadata(right)))) && chunks.equal(baselineDocument(left), baselineDocument(right)) && (left.candidate === null || right.candidate === null ? left.candidate === right.candidate : chunks.equal(left.candidate.document, right.candidate.document));
  });
}

export async function restore(db: Connection, request: Request): Promise<[PendingNote[], PendingNote[]]> {
  const [before, after, formal] = await source(db, request);
  let expected: PendingNote[];
  let target: PendingNote[];
  if (request.direction === 'undo') {
    expected = after;
    target = structuredClone(before);
  } else if (request.direction === 'redo') {
    expected = before;
    target = structuredClone(after);
  } else {
    throw new Error('restore direction must be undo or redo');
  }
  const rows = await db.all(TEXT_SQL['note_review/history.rs:restore'][0], [request.conversationId, request.proposalId]);
  if (rows.length === 0 || rows.some(row => BigInt(row.generation as bigint) !== request.generation)) {
    throw new Error('review history is stale after a newer proposal');
  }
  const current = rows.map(row => PendingNoteSerde.decode(Buffer.from(String(row.candidate_json))));
  if (!current.some(note => id(note) === request.pageId)) {
    throw new Error('page is outside this review history');
  }
  if (!reviewEqual(current, expected)) {
    throw new Error('review history no longer matches the live document and baseline');
  }
  const live = current.some(note => note.saved !== null);
  if (live) {
    for (const note of current) {
      if (!await persistence.matches(db, note)) {
        throw new Error('formal note changed after this review action; preserve current input');
      }
    }
  }
  if (!live) {
    for (const page of formal) {
      if (!Buffer.from(StoredNoteSerde.encode(await load(db, page.pageId))).equals(Buffer.from(StoredNoteSerde.encode(page)))) {
        throw new Error('formal note changed after this review action; preserve current input');
      }
    }
  }
  for (const note of target) {
    if (live) {
      note.saved = structuredClone(current.find(page => id(page) === id(note))?.saved ?? null);
      if (note.candidate !== null && note.saved !== null) {
        note.candidate = { ...note.candidate, revision: note.saved.revision };
      }
      continue;
    }
    const reviewDocument = baselineDocument(note);
    const reviewMetadata = baselineMetadata(note);
    const page = formal.find(page => page.pageId === id(note));
    if (page) {
      note.baseline = structuredClone(page);
      note.reviewDocument = reviewDocument;
      note.reviewMetadata = reviewMetadata;
      if (note.candidate)
        note.candidate = { ...note.candidate, revision: page.revision };
    }
  }
  return [current, target];
}
