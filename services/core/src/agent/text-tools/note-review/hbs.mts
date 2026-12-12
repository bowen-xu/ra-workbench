// Legacy proposals and HBS share exact S/B while frozen history and metadata identities remain intact.
import type { Connection } from '../../../storage/connection.mts';
import { NoteDocumentSerde, type NoteDocument } from '../../../notes/model.mts';
import { validateTitle } from '../../../notes/model.mts';
import { PendingNoteSerde, PendingNotesSerde, StoredNoteSerde, type PendingNote, type StoredNote } from '../note/storage.mts';
import { resolved, baselineDocument, baselineMetadata, id } from './index.mts';
import * as chunks from './chunks.mts';
import { decodeJsonValue, type JsonValue } from '@research-assistant/workbench-backend-sdk/json-wire';
import { sameJson } from '../json.mts';
import { TEXT_SQL } from '../original-sql.mts';

async function active(db: Connection, page: string): Promise<[string, string, PendingNote][]> {
  return (await db.all(TEXT_SQL['note_review/hbs.rs:active'][0], [page])).map(row => [
    String(row.conversation_id),
    String(row.proposal_id),
    PendingNoteSerde.decode(Buffer.from(String(row.candidate_json))),
  ]);
}

export async function legacyHbsBaseline(db: Connection, page: string): Promise<NoteDocument | null> {
  let baseline: NoteDocument | null = null;
  for (const [, , note] of await active(db, page)) {
    if (resolved(note))
      continue;
    let candidate = baselineDocument(note);
    if (candidate.title === null) {
      candidate = { ...candidate, title: baselineMetadata(note).title };
    }
    if (baseline !== null && (!chunks.equal(baseline, candidate) || baseline.title !== candidate.title)) {
      throw new Error('MODEL_LEGACY_REVIEW_CONFLICT：同一页面有不同的待审基线，请先核对原提案');
    }
    baseline = candidate;
  }
  return baseline;
}

export async function legacyHbsCheckpoint(db: Connection, page: string): Promise<JsonValue | null> {
  const document = (page: StoredNote) => ({ ...structuredClone(page.document), title: page.document.title ?? page.title });
  let checkpoint: JsonValue | null = null;
  for (const [conversation, proposal, note] of await active(db, page)) {
    if (resolved(note) || note.candidate === null)
      continue;
    const candidate = note.candidate, saved = note.saved ?? note.baseline;
    if (saved === null)
      continue;
    let baseline = baselineDocument(note);
    if (baseline.title === null) {
      baseline = { ...baseline, title: baselineMetadata(note).title };
    }
    const row = await db.get(TEXT_SQL['note_review/hbs.rs:legacy_hbs_checkpoint'][0], [conversation, proposal]);
    const frozen = row ? PendingNotesSerde.decode(Buffer.from(String(row.notes_json))) : null;
    const ancestor = frozen?.find(entry => id(entry) === page)?.candidate;
    const reviewAncestor = ancestor ? document(ancestor) : note.manualEdited ? baseline : document(candidate);
    const wire = (value: NoteDocument) => decodeJsonValue(NoteDocumentSerde.encode(value));
    const value: JsonValue = {
      format: 1n,
      kind: 'note',
      observed: {
        version: saved.revision,
        saved: wire(document(saved)),
        baseline: wire(baseline),
      },
      content: wire(document(candidate)),
      ancestor: wire(document(saved)),
      reviewAncestor: wire(reviewAncestor),
      baselineAncestor: wire(baseline),
      ordinary: [],
    };
    if (checkpoint !== null && !sameJson(checkpoint, value)) {
      throw new Error('MODEL_LEGACY_REVIEW_CONFLICT：同一页面有不同的持久候选，请先核对原提案');
    }
    checkpoint = value;
  }
  return checkpoint;
}

export async function synchronizeHbsCommit(tx: Connection, before: StoredNote, after: StoredNote, baseline: NoteDocument) {
  for (const [conversation, proposal, note] of await active(tx, before.pageId)) {
    const acknowledged = note.saved ?? note.baseline;
    if (acknowledged === null || !Buffer.from(StoredNoteSerde.encode(acknowledged)).equals(Buffer.from(StoredNoteSerde.encode(before)))) {
      continue;
    }
    if (note.candidate) {
      note.candidate = {
        ...note.candidate,
        document: structuredClone(after.document),
        title: before.title !== after.title ? after.title : note.candidate.title,
        revision: after.revision,
      };
    }
    note.saved = structuredClone(after);
    note.reviewDocument = structuredClone(baseline);
    if (baseline.title !== null) {
      const metadata = baselineMetadata(note);
      metadata.title = validateTitle(baseline.title);
      note.reviewMetadata = metadata;
    }
    note.manualEdited = true;
    const state = resolved(note) ? 'accepted' : 'pending';
    await tx.run(TEXT_SQL['note_review/hbs.rs:synchronize_hbs_commit'][0], [
      conversation,
      before.pageId,
      proposal,
      new TextDecoder().decode(PendingNoteSerde.encode(note)),
      state,
    ]);
  }
}
