import { text as sqlText, integer as sqlInteger } from '../storage/sql-values.mts';
// Original agent/note_application.rs, c54f796: one atomic authoritative Note save and durable receipt.
import { createHash } from 'node:crypto';
import { defineSerde } from '@research-assistant/workbench-backend-sdk/serde';
import { isJsonObject } from '@research-assistant/workbench-backend-sdk/json-wire';
import { isNilUuid } from '@research-assistant/agent-core/primitives';
import type { AppStore } from '../storage/index.mts';
import type { Connection } from '../storage/connection.mts';
import { NoteDocumentSerde, type NoteDocument } from '../notes/model.mts';
import { materializeIn, NoteContextError } from '../notes/agent-context.mts';
import { loadDocumentValue, saveDocumentIn } from '../notes/document-repository.mts';
import * as reviewOwner from './note-review.mts';
import { Error, ScopeSerde, type Scope } from './note-review.mts';

export interface Request {
  scope: Scope;
  requestId: string;
  expectedRevision: bigint;
}
export const RequestSerde = defineSerde<Request>({
  kind: 'struct',
  denyUnknown: true,
  fields: {
    scope: { shape: ScopeSerde.shape },
    requestId: { shape: { kind: 'uuid' } },
    expectedRevision: { shape: { kind: 'i64' } },
  },
});

export interface Receipt {
  schemaVersion: number;
  applicationId: string;
  conversationId: string;
  pageId: string;
  turnId: string;
  itemId: string;
  proposalId: string;
  beforeRevision: bigint;
  appliedRevision: bigint;
  beforeHash: string;
  afterHash: string;
  createdAt: string;
}
export const ReceiptSerde = defineSerde<Receipt>({
  kind: 'struct',
  denyUnknown: false,
  fields: {
    schemaVersion: { shape: { kind: 'u8' } },
    applicationId: { shape: { kind: 'string' } },
    conversationId: { shape: { kind: 'string' } },
    pageId: { shape: { kind: 'string' } },
    turnId: { shape: { kind: 'string' } },
    itemId: { shape: { kind: 'string' } },
    proposalId: { shape: { kind: 'string' } },
    beforeRevision: { shape: { kind: 'i64' } },
    appliedRevision: { shape: { kind: 'i64' } },
    beforeHash: { shape: { kind: 'string' } },
    afterHash: { shape: { kind: 'string' } },
    createdAt: { shape: { kind: 'string' } },
  },
});
export const valid = reviewOwner.validScope;

export async function read(db: Connection, scope: Scope): Promise<Receipt | null> {
  let row;
  try {
    row = await db.get(SQL_READ_RECEIPT, [scope.conversationId, scope.itemId]);
  } catch {
    throw new Error('Unavailable');
  }
  if (row === undefined)
    return null;
  let receipt: Receipt;
  try {
    receipt = {
      schemaVersion: 1,
      applicationId: sqlText(row.application_id),
      conversationId: sqlText(row.conversation_id),
      pageId: sqlText(row.page_id),
      turnId: sqlText(row.turn_id),
      itemId: sqlText(row.item_id),
      proposalId: sqlText(row.proposal_id),
      beforeRevision: sqlInteger(row.before_revision),
      appliedRevision: sqlInteger(row.applied_revision),
      beforeHash: sqlText(row.before_hash),
      afterHash: sqlText(row.after_hash),
      createdAt: sqlText(row.created_at),
    };
  } catch {
    throw new Error('Unavailable');
  }
  if (receipt.pageId !== scope.pageId || receipt.turnId !== scope.turnId) {
    throw new Error('Corrupt');
  }
  return receipt;
}
export const agentNoteApplicationStatus = (store: AppStore, scope: Scope): Promise<Receipt | null> => status(store, scope);

export async function status(store: AppStore, scope: Scope): Promise<Receipt | null> {
  valid(scope);
  const observed = await reviewOwner.observeScopeSourced(store, scope);
  return reviewOwner.readSnapshot(store, async (db) => {
    await reviewOwner.boundRecord(db, scope, observed);
    return read(db, scope);
  });
}
export const agentAcceptNoteRewrite = (store: AppStore, request: Request): Promise<Receipt> => accept(store, request);

export async function accept(store: AppStore, request: Request): Promise<Receipt> {
  valid(request.scope);
  if (isNilUuid(request.requestId) || request.expectedRevision < 0n || request.expectedRevision >= 9007199254740991n) {
    throw new Error('InvalidInput');
  }
  const observed = await reviewOwner.observeScopeSourced(store, request.scope);
  const review = await reviewOwner.review(store, request.scope, observed);
  const scope = request.scope;
  const proposalId = isJsonObject(review.proposal) ? review.proposal.proposalId : undefined;
  if (typeof proposalId !== 'string')
    throw new Error('Corrupt');
  let guard;
  try {
    guard = await store.connection();
  } catch {
    throw new Error('Unavailable');
  }
  const tx = guard.raw;
  let active = false;
  try {
    try {
      await tx.exec('BEGIN IMMEDIATE');
      active = true;
    } catch {
      throw new Error('Unavailable');
    }
    const record = await reviewOwner.boundRecord(tx, scope, observed);
    if (!isJsonObject(review.proposal) || review.proposal.contextSnapshotId !== record.context_snapshot_id) {
      throw new Error('Corrupt');
    }
    let collision;
    try {
      const row = await tx.get(SQL_COLLISION, [request.requestId, scope.conversationId, scope.pageId, scope.turnId, scope.itemId]);
      collision = Boolean(row === undefined ? undefined : Object.values(row)[0]);
    } catch {
      throw new Error('Unavailable');
    }
    if (collision)
      throw new Error('InvalidInput');
    const previous = await read(tx, scope);
    if (previous !== null) {
      if (previous.proposalId !== proposalId)
        throw new Error('Corrupt');
      if (previous.beforeRevision !== request.expectedRevision) {
        throw new Error('Conflict');
      }
      return previous;
    }
    let rejected;
    try {
      const row = await tx.get(SQL_REJECTED, [scope.conversationId, scope.itemId]);
      rejected = Boolean(row === undefined ? undefined : Object.values(row)[0]);
    } catch {
      throw new Error('Unavailable');
    }
    if (rejected)
      throw new Error('Decided');
    if (!review.baselineMatches || review.currentRevision !== request.expectedRevision) {
      throw new Error('Conflict');
    }
    let full;
    try {
      full = await materializeIn(tx, {
        pageId: scope.pageId,
        expectedRevision: request.expectedRevision,
        blockId: null,
      });
    } catch (cause) {
      throw new Error(cause instanceof NoteContextError && cause.kind === 'Conflict' ? 'Conflict' : cause instanceof NoteContextError && cause.kind === 'Budget' ? 'Budget' : 'Unavailable');
    }
    const candidate = reviewOwner.candidateDocument(record, review.proposal, full);
    let before;
    try {
      before = await loadDocumentValue(tx, scope.pageId);
    } catch {
      throw new Error('Unavailable');
    }
    // A body proposal never writes the authoritative raw title, including its spaces.
    const projected = { ...candidate, title: before.title };
    const beforeHash = documentHash(before);
    const afterHash = documentHash(projected);
    let saved;
    try {
      saved = await saveDocumentIn(tx, {
        document: candidate,
        expectedRevision: request.expectedRevision,
        saveReason: 'manual',
      });
    } catch {
      throw new Error('Unavailable');
    }
    if (saved.page.revision !== request.expectedRevision + 1n || documentHash(saved.document) !== afterHash) {
      throw new Error('Corrupt');
    }
    try {
      await tx.run(SQL_INSERT_RECEIPT, [
        request.requestId,
        scope.conversationId,
        scope.pageId,
        scope.turnId,
        scope.itemId,
        proposalId,
        request.expectedRevision,
        saved.page.revision,
        beforeHash,
        afterHash,
      ]);
    } catch {
      throw new Error('Unavailable');
    }
    const receipt = await read(tx, scope);
    if (receipt === null)
      throw new Error('Unavailable');
    try {
      await tx.exec('COMMIT');
      active = false;
    } catch {
      throw new Error('Unavailable');
    }
    return receipt;
  } finally {
    if (active) {
      try {
        await tx.exec('ROLLBACK');
      } catch { /* Original transaction drop; a historical receipt never overwrites later editor state. */
        /* Original transaction drop; a historical receipt never overwrites later editor state. */
      }
    }
    await guard.close();
  }
}

export function documentHash(document: NoteDocument): string {
  let bytes;
  try {
    bytes = NoteDocumentSerde.encode(document);
  } catch {
    throw new Error('Corrupt');
  }
  return createHash('sha256').update(bytes).digest('hex');
}
// Fixed original SQL query bytes.
const SQL_READ_RECEIPT = "select application_id,conversation_id,page_id,turn_id,item_id,proposal_id,\n         before_revision,applied_revision,before_hash,after_hash,created_at\n         from agent_note_applications where conversation_id=?1 and item_id=?2";
const SQL_COLLISION = "select exists(select 1 from agent_note_applications where application_id=?1\n             and (conversation_id<>?2 or page_id<>?3 or turn_id<>?4 or item_id<>?5))";
const SQL_REJECTED = "select exists(select 1 from agent_note_rejections where conversation_id=?1 and item_id=?2)";
const SQL_INSERT_RECEIPT = "insert into agent_note_applications(application_id,conversation_id,page_id,turn_id,item_id,\n             proposal_id,before_revision,applied_revision,before_hash,after_hash) values(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10)";
