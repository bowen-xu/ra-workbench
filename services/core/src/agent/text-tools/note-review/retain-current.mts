// H/B/S must first settle through HBS. This transaction only settles the stale mirror, never a body/lifecycle writer.
import type { AppStore } from '../../../storage/index.mts';
import { NoteDocumentSerde } from '../../../notes/model.mts';
import * as hbs from '../../../notes/hbs.mts';
import { PendingNoteSerde, load } from '../note/storage.mts';
import { metadata, type Request, type Receipt } from './index.mts';
import * as history from './history.mts';
import * as decisions from '../decisions.mts';
import { decodeJsonValue, encodeJsonValue } from '@research-assistant/workbench-backend-sdk/json-wire';
import { field, sameJson, errorText } from '../json.mts';
import { TEXT_SQL } from '../original-sql.mts';

export async function resolveIn(store: AppStore, request: Request): Promise<Receipt> {
  const unknown = (cause: unknown) => new Error(`MODEL_NOTE_RECOVERY_UNKNOWN: completion is unknown; request=${request.requestId}; ${errorText(cause)}`);
  let db;
  try {
    db = await store.connection();
  } catch (cause) {
    throw unknown(cause);
  }
  let completed = false;
  try {
    try {
      await db.raw.exec('begin immediate');
    } catch (cause) {
      throw unknown(cause);
    }
    try {
      let receipt;
      try {
        receipt = await history.existing(db.raw, request);
      } catch (cause) {
        throw unknown(cause);
      }
      if (receipt !== null)
        return receipt;
      await decisions.active(db.raw, request.conversationId);
      const sql = TEXT_SQL['note_review/retain_current.rs:resolve_in'];
      const row = await db.raw.get(sql[0], [request.conversationId, request.proposalId, request.pageId]);
      if (!row) {
        throw new Error(`MODEL_NOTE_RECOVERY_STALE：提案已变化；page=${request.pageId} request=${request.requestId}`);
      }
      const generation = BigInt(row.generation as bigint);
      if (generation !== request.generation) {
        throw new Error(`MODEL_NOTE_RECOVERY_STALE：提案版本已变化；page=${request.pageId} request=${request.requestId}`);
      }
      const before = PendingNoteSerde.decode(Buffer.from(String(row.candidate_json)));
      const current = await load(db.raw, request.pageId);
      const authority = await hbs.read(db.raw, request.pageId);
      if (current.revision !== request.expectedRevision) {
        throw new Error(`MODEL_NOTE_RECOVERY_STALE：页面已变化；page=${request.pageId} currentRevision=${current.revision} request=${request.requestId}`);
      }
      if (request.document === null)
        throw new Error('MODEL_INVALID_REQUEST：缺少当前正文');
      if (!sameJson(decodeJsonValue(NoteDocumentSerde.encode(request.document)), field(authority, 'saved') ?? null) || !sameJson(field(authority, 'saved') ?? null, field(authority, 'baseline') ?? null)) {
        throw new Error(`MODEL_NOTE_RECOVERY_SAVE_REQUIRED：请先通过正文 HBS 流程保留当前内容并确认保存；page=${request.pageId} request=${request.requestId}`);
      }
      const after = structuredClone(before);
      after.candidate = structuredClone(current);
      after.saved = current;
      after.reviewDocument = NoteDocumentSerde.decode(encodeJsonValue(field(authority, 'baseline') ?? null));
      after.reviewMetadata = metadata(after.candidate);
      after.reviewedMetadata = true;
      after.manualEdited = true;
      await db.raw.run(sql[1], [
        request.conversationId,
        request.proposalId,
        request.pageId,
        new TextDecoder().decode(PendingNoteSerde.encode(after)),
      ]);
      receipt = {
        requestId: request.requestId,
        proposalId: request.proposalId,
        action: request.action,
        generation,
        review: null,
        pages: [],
      } satisfies Receipt;
      await history.persist(db.raw, request, receipt, [before], [after]);
      try {
        await db.raw.exec('commit');
      } catch (cause) {
        throw unknown(cause);
      }
      completed = true;
      return receipt;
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
