// Retire an obsolete published-identity button without accepting content or restoring a cut page.
import type { AppStore } from '../../../storage/index.mts';
import { NoteDocumentSerde } from '../../../notes/model.mts';
import * as hbs from '../../../notes/hbs.mts';
import { PendingNoteSerde, load } from '../note/storage.mts';
import { metadata, type Request, type Receipt } from './index.mts';
import * as history from './history.mts';
import * as decisions from '../decisions.mts';
import { decodeJsonValue, encodeJsonValue } from '@research-assistant/workbench-backend-sdk/json-wire';
import { field, sameJson } from '../json.mts';
import { TEXT_SQL } from '../original-sql.mts';

export async function settlePublishedCreation(store: AppStore, request: Request): Promise<Receipt | null> {
  if (!['keep', 'undo'].includes(request.action) || request.chunkId !== null) {
    return null;
  }
  const db = await store.connection();
  let completed = false;
  try {
    await db.raw.exec('begin');
    try {
      const receipt = await history.existing(db.raw, request);
      if (receipt !== null)
        return receipt;
      await decisions.active(db.raw, request.conversationId);
      const sql = TEXT_SQL['note_review/creation.rs:settle_published_creation'];
      const row = await db.raw.get(sql[0], [request.conversationId, request.proposalId, request.pageId]);
      if (!row)
        return null;
      const generation = BigInt(row.generation as bigint);
      const note = PendingNoteSerde.decode(Buffer.from(String(row.candidate_json)));
      if (note.baseline !== null || note.saved === null)
        return null;
      const current = await load(db.raw, request.pageId);
      const authority = await hbs.read(db.raw, request.pageId);
      const canonical = decodeJsonValue(NoteDocumentSerde.encode(current.document));
      if (!sameJson(field(authority, 'saved') ?? null, field(authority, 'baseline') ?? null) || note.candidate === null || !sameJson(decodeJsonValue(NoteDocumentSerde.encode(note.candidate.document)), canonical)) {
        return null;
      }
      note.candidate = structuredClone(current);
      note.saved = current;
      note.reviewDocument = NoteDocumentSerde.decode(encodeJsonValue(field(authority, 'baseline') ?? null));
      note.reviewMetadata = metadata(note.candidate);
      note.reviewedMetadata = true;
      await db.raw.run(sql[1], [
        request.conversationId,
        request.proposalId,
        request.pageId,
        new TextDecoder().decode(PendingNoteSerde.encode(note)),
      ]);
      const outcome: Receipt = {
        requestId: request.requestId,
        proposalId: request.proposalId,
        action: request.action,
        generation,
        review: null,
        pages: [],
      };
      await history.persist(db.raw, request, outcome, [note], [note]);
      await db.raw.exec('commit');
      completed = true;
      return outcome;
    } finally {
      if (!completed) {
        try {
          await db.raw.exec('rollback');
        } catch { }
      }
    }
  } finally {
    await db.close();
  }
}
