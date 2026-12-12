import { text as sqlText } from '../storage/sql-values.mts';
// Original agent/note_rejection.rs, c54f796: durable decisions over verified results never edit Note bytes.
import { defineSerde } from '@research-assistant/workbench-backend-sdk/serde';
import { isJsonObject } from '@research-assistant/workbench-backend-sdk/json-wire';
import { isNilUuid, ownedValueEqual } from '@research-assistant/agent-core/primitives';
import type { AppStore } from '../storage/index.mts';
import type { Connection } from '../storage/connection.mts';
import { SqliteConversationCatalog, SnapshotExportError } from './repository/catalog.mts';
import * as review from './note-review.mts';
import { Error, ScopeSerde, type Scope } from './note-review.mts';
import { read as readApplication } from './note-application.mts';

export interface Request {
  requestId: string;
  scope: Scope;
}
export const RequestSerde = defineSerde<Request>({
  kind: 'struct',
  denyUnknown: true,
  fields: { requestId: { shape: { kind: 'uuid' } }, scope: { shape: ScopeSerde.shape } },
});

export interface Receipt {
  schemaVersion: number;
  decisionId: string;
  conversationId: string;
  pageId: string;
  turnId: string;
  itemId: string;
  proposalId: string;
  createdAt: string;
}
export const ReceiptSerde = defineSerde<Receipt>({
  kind: 'struct',
  denyUnknown: false,
  fields: {
    schemaVersion: { shape: { kind: 'u8' } },
    decisionId: { shape: { kind: 'string' } },
    conversationId: { shape: { kind: 'string' } },
    pageId: { shape: { kind: 'string' } },
    turnId: { shape: { kind: 'string' } },
    itemId: { shape: { kind: 'string' } },
    proposalId: { shape: { kind: 'string' } },
    createdAt: { shape: { kind: 'string' } },
  },
});

export async function read(db: Connection, scope: Scope): Promise<Receipt | null> {
  let row;
  try {
    row = await db.get(SQL_READ_RECEIPT, [scope.conversationId, scope.itemId]);
  } catch {
    throw new Error('Unavailable');
  }
  if (row === undefined)
    return null;
  let saved: Receipt;
  try {
    saved = {
      schemaVersion: 1,
      decisionId: sqlText(row.decision_id),
      conversationId: sqlText(row.conversation_id),
      pageId: sqlText(row.page_id),
      turnId: sqlText(row.turn_id),
      itemId: sqlText(row.item_id),
      proposalId: sqlText(row.proposal_id),
      createdAt: sqlText(row.created_at),
    };
  } catch {
    throw new Error('Unavailable');
  }
  if (saved.pageId !== scope.pageId || saved.turnId !== scope.turnId) {
    throw new Error('Corrupt');
  }
  return saved;
}
export const agentNoteRejectionStatus = (store: AppStore, scope: Scope): Promise<Receipt | null> => status(store, scope);

export async function status(store: AppStore, scope: Scope): Promise<Receipt | null> {
  review.validScope(scope);
  const observed = await review.observeScopeSourced(store, scope);
  return review.readSnapshot(store, async (db) => {
    await review.boundRecord(db, scope, observed);
    return read(db, scope);
  });
}
export const agentRejectNoteRewrite = (store: AppStore, request: Request): Promise<Receipt> => reject(store, request);

export async function reject(store: AppStore, request: Request): Promise<Receipt> {
  review.validScope(request.scope);
  if (isNilUuid(request.requestId))
    throw new Error('InvalidInput');
  const scope = request.scope;
  const observed = await review.observeScopeSourced(store, scope);
  const record = await review.readSnapshot(store, db => review.boundRecord(db, scope, observed));
  let projection;
  try {
    [, projection] = await SqliteConversationCatalog.fromAppStore(store).projectionSnapshot(scope.conversationId);
  } catch (cause) {
    if (!(cause instanceof SnapshotExportError))
      throw cause;
    throw new Error(cause.code === 'TooLarge' ? 'Budget' : cause.code === 'Corrupt' ? 'Corrupt' : 'Unavailable');
  }
  const proposal = review.verifiedProposal(record, projection, scope);
  const proposalId = isJsonObject(proposal) ? proposal.proposalId : undefined;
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
    if (!ownedValueEqual(await review.boundRecord(tx, scope, observed), record)) {
      throw new Error('Corrupt');
    }
    if (await readApplication(tx, scope) !== null)
      throw new Error('Decided');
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
      return previous;
    }
    try {
      await tx.run(SQL_INSERT_RECEIPT, [
        request.requestId,
        scope.conversationId,
        scope.pageId,
        scope.turnId,
        scope.itemId,
        proposalId,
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
      } catch { /* Original transaction drops on rejection, failure or historical replay. */
        /* Original transaction drops on rejection, failure or historical replay. */
      }
    }
    await guard.close();
  }
}
// Fixed original SQL query bytes.
const SQL_READ_RECEIPT = "select decision_id,conversation_id,page_id,turn_id,item_id,proposal_id,created_at from agent_note_rejections where conversation_id=?1 and item_id=?2";
const SQL_COLLISION = "select exists(select 1 from agent_note_rejections where decision_id=?1 and (conversation_id<>?2 or page_id<>?3 or turn_id<>?4 or item_id<>?5))";
const SQL_INSERT_RECEIPT = "insert into agent_note_rejections(decision_id,conversation_id,page_id,turn_id,item_id,proposal_id) values(?1,?2,?3,?4,?5,?6)";
