import { text as sqlText, integer as sqlInteger } from '../storage/sql-values.mts';
// Original agent/note_undo.rs, c54f796: inverse content and immutable receipt share the Notes save transaction.
import { defineSerde } from '@research-assistant/workbench-backend-sdk/serde';
import { isJsonObject, type JsonValue } from '@research-assistant/workbench-backend-sdk/json-wire';
import { isNilUuid, ownedValueEqual } from '@research-assistant/agent-core/primitives';
import type { AppStore } from '../storage/index.mts';
import type { Connection } from '../storage/connection.mts';
import type { NoteDocument, NoteDocumentBlock } from '../notes/model.mts';
import { materializeIn, NoteContextError } from '../notes/agent-context.mts';
import { loadDocumentValue, saveDocumentIn } from '../notes/document-repository.mts';
import * as application from './note-application.mts';
import * as review from './note-review.mts';
import { Error, ScopeSerde, type Scope } from './note-review.mts';

export interface Request {
  scope: Scope;
  applicationId: string;
  requestId: string;
  expectedRevision: bigint;
}
export const RequestSerde = defineSerde<Request>({
  kind: 'struct',
  denyUnknown: true,
  fields: {
    scope: { shape: ScopeSerde.shape },
    applicationId: { shape: { kind: 'uuid' } },
    requestId: { shape: { kind: 'uuid' } },
    expectedRevision: { shape: { kind: 'i64' } },
  },
});

export interface Receipt {
  schemaVersion: number;
  undoId: string;
  applicationId: string;
  conversationId: string;
  pageId: string;
  turnId: string;
  itemId: string;
  proposalId: string;
  beforeRevision: bigint;
  restoredRevision: bigint;
  beforeHash: string;
  restoredHash: string;
  createdAt: string;
}
export const ReceiptSerde = defineSerde<Receipt>({
  kind: 'struct',
  denyUnknown: false,
  fields: {
    schemaVersion: { shape: { kind: 'u8' } },
    undoId: { shape: { kind: 'string' } },
    applicationId: { shape: { kind: 'string' } },
    conversationId: { shape: { kind: 'string' } },
    pageId: { shape: { kind: 'string' } },
    turnId: { shape: { kind: 'string' } },
    itemId: { shape: { kind: 'string' } },
    proposalId: { shape: { kind: 'string' } },
    beforeRevision: { shape: { kind: 'i64' } },
    restoredRevision: { shape: { kind: 'i64' } },
    beforeHash: { shape: { kind: 'string' } },
    restoredHash: { shape: { kind: 'string' } },
    createdAt: { shape: { kind: 'string' } },
  },
});

export async function read(db: Connection, source: application.Receipt): Promise<Receipt | null> {
  let row;
  try {
    row = await db.get(SQL_READ_RECEIPT, [source.applicationId]);
  } catch {
    throw new Error('Unavailable');
  }
  if (row === undefined)
    return null;
  try {
    const receipt: Receipt = {
      schemaVersion: 1,
      undoId: sqlText(row.undo_id),
      applicationId: source.applicationId,
      conversationId: source.conversationId,
      pageId: source.pageId,
      turnId: source.turnId,
      itemId: source.itemId,
      proposalId: source.proposalId,
      beforeRevision: sqlInteger(row.before_revision),
      restoredRevision: sqlInteger(row.restored_revision),
      beforeHash: sqlText(row.before_hash),
      restoredHash: sqlText(row.restored_hash),
      createdAt: sqlText(row.created_at),
    };
    return receipt;
  } catch {
    throw new Error('Unavailable');
  }
}
export const agentNoteUndoStatus = (store: AppStore, scope: Scope): Promise<Receipt | null> => status(store, scope);

export async function status(store: AppStore, scope: Scope): Promise<Receipt | null> {
  application.valid(scope);
  const observed = await review.observeScopeSourced(store, scope);
  return review.readSnapshot(store, async (db) => {
    await review.boundRecord(db, scope, observed);
    const saved = await application.read(db, scope);
    return saved === null ? null : read(db, saved);
  });
}
export const agentUndoNoteRewrite = (store: AppStore, request: Request): Promise<Receipt> => undo(store, request);

export async function undo(store: AppStore, request: Request): Promise<Receipt> {
  application.valid(request.scope);
  if (isNilUuid(request.requestId) || isNilUuid(request.applicationId) || request.expectedRevision < 1n || request.expectedRevision >= 9007199254740991n) {
    throw new Error('InvalidInput');
  }
  const observed = await review.observeScopeSourced(store, request.scope);
  const [record, proposal] = await review.verifiedRecord(store, request.scope, observed);
  const scope = request.scope;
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
    const applied = await application.read(tx, scope);
    if (applied === null)
      throw new Error('Unavailable');
    if (applied.applicationId !== request.applicationId) {
      throw new Error('InvalidInput');
    }
    if (!isJsonObject(proposal) || proposal.proposalId !== applied.proposalId || proposal.contextSnapshotId !== record.context_snapshot_id) {
      throw new Error('Corrupt');
    }
    if (applied.appliedRevision !== request.expectedRevision) {
      throw new Error('Conflict');
    }
    let collision;
    try {
      const row = await tx.get(SQL_COLLISION, [request.requestId, applied.applicationId]);
      collision = Boolean(row === undefined ? undefined : Object.values(row)[0]);
    } catch {
      throw new Error('Unavailable');
    }
    if (collision)
      throw new Error('InvalidInput');
    const previous = await read(tx, applied);
    if (previous !== null)
      return previous;
    try {
      await materializeIn(tx, {
        pageId: scope.pageId,
        expectedRevision: request.expectedRevision,
        blockId: null,
      });
    } catch (cause) {
      throw new Error(cause instanceof NoteContextError && cause.kind === 'Conflict' ? 'Conflict' : cause instanceof NoteContextError && cause.kind === 'Budget' ? 'Budget' : 'Unavailable');
    }
    let current;
    try {
      current = await loadDocumentValue(tx, scope.pageId);
    } catch {
      throw new Error('Unavailable');
    }
    if (application.documentHash(current) !== applied.afterHash) {
      throw new Error('Conflict');
    }
    const restored = inverse(current, proposal);
    if (application.documentHash(restored) !== applied.beforeHash) {
      throw new Error('Corrupt');
    }
    // Only body edits are written; the verified raw authoritative title remains outside the write set.
    let saved;
    try {
      saved = await saveDocumentIn(tx, {
        document: { ...restored, title: null },
        expectedRevision: request.expectedRevision,
        saveReason: 'manual',
      });
    } catch {
      throw new Error('Unavailable');
    }
    if (saved.page.revision !== request.expectedRevision + 1n || application.documentHash(saved.document) !== applied.beforeHash) {
      throw new Error('Corrupt');
    }
    try {
      await tx.run(SQL_INSERT_RECEIPT, [
        request.requestId,
        applied.applicationId,
        request.expectedRevision,
        saved.page.revision,
        applied.afterHash,
        applied.beforeHash,
      ]);
    } catch {
      throw new Error('Unavailable');
    }
    const receipt = await read(tx, applied);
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
      } catch { /* Original transaction drop cleanup; replay never authorizes historical editor reinstall. */
        /* Original transaction drop cleanup; replay never authorizes historical editor reinstall. */
      }
    }
    await guard.close();
  }
}

export function inverse(original: NoteDocument, proposal: JsonValue): NoteDocument {
  const edits = isJsonObject(proposal) ? proposal.edits : undefined;
  if (!Array.isArray(edits))
    throw new Error('Corrupt');
  let document = structuredClone(original);
  function replace(blocks: readonly NoteDocumentBlock[], id: string, after: JsonValue, before: JsonValue): readonly NoteDocumentBlock[] | null {
    for (let index = 0; index < blocks.length; index++) {
      const block = blocks[index]!;
      if (block.id === id) {
        if (!ownedValueEqual(block.content, after))
          throw new Error('Corrupt');
        return [...blocks.slice(0, index), { ...block, content: structuredClone(before) }, ...blocks.slice(index + 1)];
      }
      const children = replace(block.children, id, after, before);
      if (children !== null) {
        return [...blocks.slice(0, index), { ...block, children }, ...blocks.slice(index + 1)];
      }
    }
    return null;
  }
  for (const edit of edits) {
    if (!isJsonObject(edit))
      throw new Error('Corrupt');
    const id = edit.blockId;
    if (typeof id !== 'string')
      throw new Error('Corrupt');
    const blocks = replace(document.blocks, id, edit?.after ?? null, edit?.before ?? null);
    if (blocks === null)
      throw new Error('Corrupt');
    document = { ...document, blocks };
  }
  return document;
}
// Fixed original SQL query bytes.
const SQL_READ_RECEIPT = "select undo_id,before_revision,restored_revision,before_hash,restored_hash,created_at\n        from agent_note_undos where application_id=?1";
const SQL_COLLISION = "select exists(select 1 from agent_note_undos where undo_id=?1 and application_id<>?2)";
const SQL_INSERT_RECEIPT = "insert into agent_note_undos(undo_id,application_id,before_revision,restored_revision,before_hash,restored_hash)\n            values(?1,?2,?3,?4,?5,?6)";
