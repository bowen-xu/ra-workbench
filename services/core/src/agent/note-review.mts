// Original agent/note_review.rs, c54f796: review one verified completed native tool result.
import { defineSerde, normalizeUuid } from '@research-assistant/workbench-backend-sdk/serde';
import { toI64 } from '@research-assistant/workbench-backend-sdk/integers';
import { decodeJsonValue, type JsonValue } from '@research-assistant/workbench-backend-sdk/json-wire';
import { isJsonObject, isNilUuid, ownedValueEqual } from '@research-assistant/agent-core/primitives';
import type { ConversationProjection } from '@research-assistant/agent-core/protocol';
import type { ToolCall } from '@research-assistant/agent-core/model';
import type { SubmissionRecord, ContextText } from '@research-assistant/agent-core/submission';
import type { AppStore } from '../storage/index.mts';
import type { Connection } from '../storage/connection.mts';
import { materializeIn, NoteContextError } from '../notes/agent-context.mts';
import { observeNotePageSourced } from '../notes/linked-source-questions.mts';
import { candidate, type InlineRewrite } from '../notes/agent-rewrite.mts';
import type { NoteDocument } from '../notes/model.mts';
import { SqliteConversationCatalog, SnapshotExportError } from './repository/catalog.mts';
import { read } from './repository/submissions.mts';
import * as submission from './note-submission.mts';
import * as tools from './note-tools.mts';

export interface Scope {
  conversationId: string;
  pageId: string;
  turnId: string;
  itemId: string;
}
export const ScopeSerde = defineSerde<Scope>({
  kind: 'struct',
  denyUnknown: true,
  fields: {
    conversationId: { shape: { kind: 'uuid' } },
    pageId: { shape: { kind: 'uuid' } },
    turnId: { shape: { kind: 'uuid' } },
    itemId: { shape: { kind: 'uuid' } },
  },
});

export class Error extends globalThis.Error {
  constructor(readonly kind: 'InvalidInput' | 'Unbound' | 'Unavailable' | 'Corrupt' | 'Incomplete' | 'Budget' | 'Conflict' | 'Decided') {
    super(kind);
    this.name = 'NoteReviewError';
  }
  toJSON(): string {
    return this.kind.slice(0, 1).toLowerCase() + this.kind.slice(1);
  }
}
export const ErrorSerde = defineSerde<Error>({
  kind: 'custom',
  read() {
    throw new globalThis.Error('note review error is serialize-only');
  },
  write(value) {
    return (value as Error).toJSON();
  },
});

export interface Review {
  schemaVersion: number;
  scope: Scope;
  proposal: JsonValue;
  currentRevision: bigint;
  baselineMatches: boolean;
}
export const ReviewSerde = defineSerde<Review>({
  kind: 'struct',
  denyUnknown: false,
  fields: {
    schemaVersion: { shape: { kind: 'u8' } },
    scope: { shape: ScopeSerde.shape },
    proposal: { shape: { kind: 'json' } },
    currentRevision: { shape: { kind: 'i64' } },
    baselineMatches: { shape: { kind: 'bool' } },
  },
});

export function validScope(scope: Scope): void {
  if ([scope.conversationId, scope.pageId, scope.turnId, scope.itemId].some(isNilUuid)) {
    throw new Error('InvalidInput');
  }
}
/** Original read-only transaction drops after immutable capture; the guard never crosses projection/CPU work. */
export async function readSnapshot<T>(store: AppStore, operation: (db: Connection) => Promise<T>): Promise<T> {
  let guard;
  try {
    guard = await store.connection();
  } catch {
    throw new Error('Unavailable');
  }
  const db = guard.raw;
  let active = false;
  try {
    try {
      await db.exec('BEGIN DEFERRED');
      active = true;
    } catch {
      throw new Error('Unavailable');
    }
    return await operation(db);
  } finally {
    if (active) {
      try {
        await db.exec('ROLLBACK');
      } catch { /* Original read transaction drop cleanup. */
        /* Original read transaction drop cleanup. */
      }
    }
    await guard.close();
  }
}

export async function observeScopeSourced(store: AppStore, scope: Scope): Promise<boolean | undefined> {
  try {
    return await observeNotePageSourced(store.contextSourceProviders(), scope.pageId);
  } catch {
    throw new Error('Unavailable');
  }
}

export async function verifiedRecord(store: AppStore, scope: Scope, isSourced?: boolean): Promise<readonly [SubmissionRecord, JsonValue]> {
  validScope(scope);
  const observed = isSourced === undefined ? await observeScopeSourced(store, scope) : isSourced;
  const record = await readSnapshot(store, db => boundRecord(db, scope, observed));
  let projection;
  try {
    [, projection] = await SqliteConversationCatalog.fromAppStore(store).projectionSnapshot(scope.conversationId);
  } catch (cause) {
    if (!(cause instanceof SnapshotExportError))
      throw cause;
    throw new Error(cause.code === 'TooLarge' ? 'Budget' : cause.code === 'Corrupt' ? 'Corrupt' : 'Unavailable');
  }
  return [record, verifiedProposal(record, projection, scope)];
}
export const agentReviewNoteRewrite = (store: AppStore, scope: Scope): Promise<Review> => review(store, scope);

export async function review(store: AppStore, scope: Scope, isSourced?: boolean): Promise<Review> {
  validScope(scope);
  const observed = isSourced === undefined ? await observeScopeSourced(store, scope) : isSourced;
  const [record, proposal] = await verifiedRecord(store, scope, observed);
  const [currentRevision, baselineMatches, fullPage] = await readSnapshot(store, async (db) => {
    if (!ownedValueEqual(await boundRecord(db, scope, observed), record)) {
      throw new Error('Corrupt');
    }
    return baseline(db, scope, record);
  });
  if (fullPage !== null)
    candidateDocument(record, proposal, fullPage);
  return {
    schemaVersion: 1,
    scope,
    proposal,
    currentRevision,
    baselineMatches,
  };
}

export async function boundRecord(db: Connection, scope: Scope, isSourced?: boolean): Promise<SubmissionRecord> {
  try {
    await submission.checkBinding(db, scope.conversationId, scope.pageId, isSourced);
  } catch (cause) {
    if (!(cause instanceof submission.Error))
      throw cause;
    throw new Error(cause.kind === 'Unbound' ? 'Unbound' : 'Unavailable');
  }
  let request;
  try {
    request = (await db.get(SQL_REQUEST, [scope.conversationId, scope.turnId]))?.request_id;
    if (typeof request !== 'string')
      throw new Error('Unavailable');
  } catch {
    throw new Error('Unavailable');
  }
  try {
    request = normalizeUuid(request);
  } catch {
    throw new Error('Corrupt');
  }
  let record;
  try {
    record = await read(db, scope.conversationId, request);
  } catch {
    throw new Error('Corrupt');
  }
  if (record === null)
    throw new Error('Unavailable');
  const source = record.input.context[0];
  if (record.input.context.length !== 1 || source === undefined || record.turn_id !== scope.turnId || source.kind !== 'note' || source.resourceId !== scope.pageId) {
    throw new Error('Unbound');
  }
  return record;
}

export function verifiedProposal(record: SubmissionRecord, projection: ConversationProjection, scope: Scope): JsonValue {
  const turn = projection.turn(scope.turnId);
  if (turn === undefined)
    throw new Error('Incomplete');
  if (turn.contextSnapshotId !== record.context_snapshot_id || !ownedValueEqual(turn.model, record.input.model)) {
    throw new Error('Corrupt');
  }
  const result = turn.items.get(scope.itemId);
  if (result === undefined)
    throw new Error('Unavailable');
  if (!result.completed || result.interrupted)
    throw new Error('Incomplete');
  if (result.kind.type !== 'toolResult' || result.kind.isError !== false) {
    throw new Error('InvalidInput');
  }
  const callId = result.kind.callId;
  const matches = turn.itemOrder.flatMap((id, index) => {
    const item = turn.items.get(id);
    return item?.kind.type === 'toolCall' && item.kind.callId === callId ? [[index, item] as const] : [];
  });
  if (matches.length !== 1)
    throw new Error('Corrupt');
  const [callIndex, original] = matches[0]!;
  const resultIndex = turn.itemOrder.indexOf(scope.itemId);
  if (resultIndex === -1)
    throw new Error('Corrupt');
  if (callIndex >= resultIndex || !original.completed || original.interrupted) {
    throw new Error('Incomplete');
  }
  if (original.kind.type !== 'toolCall' || original.kind.providerCallId === null) {
    throw new Error('Corrupt');
  }
  if (original.kind.name !== tools.REWRITE)
    throw new Error('InvalidInput');
  let arguments_;
  try {
    arguments_ = decodeJsonValue(Buffer.from(original.text));
  } catch {
    throw new Error('Corrupt');
  }
  const call: ToolCall = {
    namespace: null,
    rawArgumentsJson: null,
    callId: original.kind.providerCallId,
    name: original.kind.name,
    arguments: arguments_,
  };
  let expected;
  try {
    expected = tools.evaluate(record, call);
  } catch {
    throw new Error('Corrupt');
  }
  if (result.text !== expected)
    throw new Error('Corrupt');
  try {
    return decodeJsonValue(Buffer.from(expected));
  } catch {
    throw new Error('Corrupt');
  }
}

async function baseline(db: Connection, scope: Scope, record: SubmissionRecord): Promise<readonly [bigint, boolean, ContextText | null]> {
  let revision;
  try {
    const value = (await db.get(SQL_REVISION, [scope.pageId]))?.revision;
    if (typeof value !== 'bigint' && typeof value !== 'number') {
      throw new Error('Unavailable');
    }
    revision = toI64(value);
  } catch {
    throw new Error('Unavailable');
  }
  if (revision < 0n || revision > 9007199254740991n) {
    throw new Error('Corrupt');
  }
  const source = record.input.context[0]!;
  let anchor;
  try {
    if (source.anchor === null)
      throw new Error('Corrupt');
    anchor = decodeJsonValue(Buffer.from(source.anchor));
  } catch {
    throw new Error('Corrupt');
  }
  let current;
  try {
    current = await materializeIn(db, {
      pageId: scope.pageId,
      expectedRevision: revision,
      blockId: anchor !== null && isJsonObject(anchor) && typeof anchor.blockId === 'string' ? anchor.blockId : null,
    });
  } catch (cause) {
    if (cause instanceof NoteContextError && cause.kind === 'Conflict') {
      return [revision, false, null];
    }
    throw new Error(cause instanceof NoteContextError && cause.kind === 'Budget' ? 'Budget' : 'Unavailable');
  }
  if (!ownedValueEqual(current, source))
    return [revision, false, null];
  let full;
  try {
    full = await materializeIn(db, {
      pageId: scope.pageId,
      expectedRevision: revision,
      blockId: null,
    });
  } catch (cause) {
    throw new Error(cause instanceof NoteContextError && cause.kind === 'Budget' ? 'Budget' : 'Unavailable');
  }
  return [revision, true, full];
}

export function candidateDocument(record: SubmissionRecord, proposal: JsonValue, fullPage: ContextText): NoteDocument {
  const values = isJsonObject(proposal) ? proposal.edits : undefined;
  if (!Array.isArray(values))
    throw new Error('Corrupt');
  const edits: InlineRewrite[] = values.map(edit => {
    if (edit === null || !isJsonObject(edit))
      throw new Error('Corrupt');
    const blockId = edit.blockId;
    if (typeof blockId !== 'string')
      throw new Error('Corrupt');
    return { blockId, content: edit.after ?? null };
  });
  try {
    return candidate(record.input.context[0]!, fullPage, edits);
  } catch {
    throw new Error('Unavailable');
  }
}
// Fixed original SQL query bytes.
const SQL_REQUEST = "select request_id from agent_submissions where conversation_id=?1 and turn_id=?2";
const SQL_REVISION = "select revision from note_pages where id=?1";
