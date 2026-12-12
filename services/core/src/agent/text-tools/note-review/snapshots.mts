// Conversation cards use immutable call content, independently from live B/D and later manual edits.
import type { Connection } from '../../../storage/connection.mts';
import { PendingNotesSerde, StoredNoteSerde, load, type PendingNote } from '../note/storage.mts';
import { metadata, id, manualPending } from './index.mts';
import * as decisions from '../decisions.mts';
import * as views from './views.mts';
import { TEXT_SQL } from '../original-sql.mts';

const same = (a: PendingNote['baseline'], b: PendingNote['baseline']) => a === null || b === null ? a === b : Buffer.from(StoredNoteSerde.encode(a)).equals(Buffer.from(StoredNoteSerde.encode(b)));

export async function firstGeneration(db: Connection, conversation: string, proposal: string) {
  const row = await db.get(TEXT_SQL['note_review/snapshots.rs:first_generation'][0], [conversation, proposal]);
  return row ? BigInt(row.generation as bigint) : null;
}

export function forTurn(group: readonly PendingNote[], previous: readonly PendingNote[]) {
  return group.flatMap(note => {
    const snapshot = structuredClone(note);
    const prior = previous.find(prior => id(prior) === id(note));
    if (prior)
      snapshot.baseline = structuredClone(prior.candidate);
    snapshot.reviewDocument = structuredClone(snapshot.baseline?.document ?? null);
    snapshot.reviewMetadata = metadata(snapshot.baseline);
    return same(snapshot.baseline, snapshot.candidate) ? [] : [snapshot];
  });
}

export async function record(db: Connection, conversation: string, proposal: string, generation: bigint, notes: readonly PendingNote[]) {
  await db.run(TEXT_SQL['note_review/snapshots.rs:record'][0], [
    conversation,
    proposal,
    generation,
    new TextDecoder().decode(PendingNotesSerde.encode([...notes])),
  ]);
}

export async function read(db: Connection, conversation: string, proposal: string, generation: bigint): Promise<decisions.Review | null> {
  await decisions.active(db, conversation);
  const sql = TEXT_SQL['note_review/snapshots.rs:read'];
  const snapshot = await db.get(sql[0], [conversation, proposal, generation]);
  if (!snapshot)
    return null;
  const notes = PendingNotesSerde.decode(Buffer.from(String(snapshot.notes_json)));
  let current = await decisions.reviewSelected(db, conversation, proposal, null);
  if (current?.proposalId !== proposal)
    current = null;
  const first = await db.get(sql[1], [conversation, proposal]);
  const accepted = first ? decisions.ReceiptSerde.decode(Buffer.from(String(first.result_json))) : null;
  let state: string;
  let baselineMatches: boolean;
  let operationGeneration: bigint;
  let wholeUndoAvailable: boolean;
  if (accepted) {
    const row = await db.get(sql[2], [conversation, proposal, accepted.generation]);
    const undone = row !== undefined && Boolean(Object.values(row)[0]);
    let matches = true;
    for (const page of accepted.pages) {
      try {
        if (!same(await load(db, page.pageId), page))
          matches = false;
      } catch {
        matches = false;
      }
    }
    const pendingManual = await manualPending(db, accepted.pages);
    state = undone ? 'undo' : 'accept';
    baselineMatches = matches;
    operationGeneration = accepted.generation;
    wholeUndoAvailable = !undone && matches && !pendingManual && !accepted.originals.some(note => note.manualEdited);
  } else {
    state = current?.state ?? 'pending';
    baselineMatches = current?.baselineMatches ?? false;
    operationGeneration = current?.generation ?? generation;
    wholeUndoAvailable = current?.wholeUndoAvailable ?? false;
  }
  return {
    persistenceVersion: current?.persistenceVersion ?? 1,
    proposalId: proposal,
    generation,
    pages: notes.map(views.pageReview),
    state,
    baselineMatches,
    operationGeneration,
    wholeUndoAvailable,
  };
}
