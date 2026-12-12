import { SubmissionError } from '@research-assistant/agent-core/submission';
// Original agent/child_archive.rs, c54f796: cleanup belongs to the original child submission, never its head.
import { defineSerde, writeShape } from '@research-assistant/workbench-backend-sdk/serde';
import { unsignedInteger } from '../storage/sql-values.mts';
import type { JsonValue } from '@research-assistant/workbench-backend-sdk/json-wire';
import { CatalogError, CatalogMutationError, catalogDataFailureCode, type CatalogDataFailure, type ArchiveConversation } from '@research-assistant/agent-core/conversation';
import { decodeAgentEvent, type EventPayload } from '@research-assistant/agent-core/protocol';
import { RunError, ToolOutcomeDiagnostic } from '@research-assistant/agent-core/runner';
import type { AppStore } from '../storage/index.mts';
import type { Connection } from '../storage/connection.mts';
import { uuidV5, rawUuidBytes } from '../data-interface/operation-identity.mts';
import { ChildCleanupIntent } from '../data-interface/sql-immediate/child-cleanup.mts';
import { ArchiveCommandError } from './catalog-commands.mts';
import type { SqliteConversationCatalog } from './repository/catalog.mts';
import { read } from './repository/submissions.mts';

export interface ArchiveIntent {
  operationId: string;
  id: string;
  archived: boolean;
  expectedWatermark: bigint | null;
}

export class ArchiveFailure extends Error {
  constructor(readonly requestId: string, readonly archive: ArchiveIntent | null, readonly reason: ArchiveCommandError) {
    super(reason.message);
    this.name = 'ChildArchiveFailure';
  }
  toJSON(): Readonly<Record<string, JsonValue>> {
    return {
      requestId: this.requestId,
      archive: this.archive === null ? null : { ...this.archive },
      reason: this.reason.toJSON(),
    };
  }
}
export const ArchiveFailureSerde = defineSerde<ArchiveFailure>({
  kind: 'custom',
  read() {
    throw new Error('child archive failure is serialize-only');
  },
  write(value) {
    return (value as ArchiveFailure).toJSON();
  },
});

export function unresolvedToolError(failure: ArchiveFailure, child: string): RunError {
  const detail: Record<string, JsonValue> = {
    code: 'CHILD_CLEANUP_UNCONFIRMED',
    phase: 'child-cleanup',
    safeCause: 'child_archive_unconfirmed',
    requestId: failure.requestId,
    resultId: child,
  };
  if (failure.archive !== null) {
    const intent = failure.archive;
    const phase = Buffer.concat([Buffer.from('agent.child.cleanup.archive:v1:'), rawUuidBytes(failure.requestId)]);
    if (intent.id !== child || !intent.archived || intent.expectedWatermark === null || intent.operationId !== uuidV5(child, phase)) {
      return new RunError('ToolOutcomeUnknown');
    }
    Object.assign(detail, {
      journalRequestId: intent.operationId,
      childArchiveIntentVersion: 1n,
      childArchiveOperationId: intent.operationId,
      childArchiveExpectedWatermark: intent.expectedWatermark,
    });
    if (failure.reason.kind === 'Data') {
      const data = failure.reason.original as CatalogDataFailure;
      const diagnostic = data.diagnostic;
      if (diagnostic.operationId !== intent.operationId) {
        return new RunError('ToolOutcomeUnknown');
      }
      Object.assign(detail, {
        code: catalogDataFailureCode(data.kind),
        phase: diagnostic.phase,
        safeCause: diagnostic.safeCause,
        sqliteCode: diagnostic.sqliteCode,
        sqliteExtendedCode: writeShape({ kind: 'option', item: { kind: 'i32' } }, diagnostic.sqliteExtendedCode),
      });
    }
  } else if (failure.reason.kind === 'Data') {
    const data = failure.reason.original as CatalogDataFailure;
    const diagnostic = data.diagnostic;
    const preparation = ChildCleanupIntent.preparationId(child, failure.requestId);
    if (diagnostic.operationId !== preparation) {
      return new RunError('ToolOutcomeUnknown');
    }
    Object.assign(detail, {
      journalRequestId: preparation,
      code: catalogDataFailureCode(data.kind),
      phase: diagnostic.phase,
      safeCause: diagnostic.safeCause,
      sqliteCode: diagnostic.sqliteCode,
      sqliteExtendedCode: writeShape({ kind: 'option', item: { kind: 'i32' } }, diagnostic.sqliteExtendedCode),
    });
  }
  try {
    return new RunError('ToolOutcomeUnknownDiagnostic', ToolOutcomeDiagnostic.tryFromValue(detail));
  } catch {
    return new RunError('ToolOutcomeUnknown');
  }
}

export async function watermark(db: Connection, child: string, request: string): Promise<bigint> {
  let record;
  try {
    record = await read(db, child, request);
  } catch (cause) {
    if (!(cause instanceof SubmissionError))
      throw cause;
    throw new CatalogError(cause.code === 'Unavailable' ? 'Unavailable' : 'Corrupt');
  }
  if (record === null)
    return 0n;
  let rows;
  try {
    rows = await db.all("select ordinal,payload_json from agent_items where conversation_id=?1 and json_extract(payload_json,'$.payload.turnId')=?2 and json_extract(payload_json,'$.payload.type') in ('turnStarted','turnFinished') order by ordinal limit 3", [child, record.turn_id]);
  } catch {
    throw new CatalogError('Unavailable');
  }
  const events: [bigint, EventPayload][] = [];
  for (const row of rows) {
    try {
      const ordinal = unsignedInteger(row.ordinal);
      if (typeof row.payload_json !== 'string')
        throw new CatalogError('Corrupt');
      const event = decodeAgentEvent(row.payload_json);
      if (event.conversationId() !== child || ordinal === (1n << 64n) - 1n || event.seq() !== ordinal + 1n) {
        throw new CatalogError('Corrupt');
      }
      events.push([ordinal, event.payload()]);
    } catch {
      throw new CatalogError('Corrupt');
    }
  }
  if (events.length === 0)
    return 0n;
  if (events.length === 1 && events[0]![1].type === 'turnStarted') {
    throw new CatalogError('Busy');
  }
  if (events.length === 2) {
    const [start, first] = events[0]!, [end, last] = events[1]!;
    if (first.type === 'turnStarted' && last.type === 'turnFinished' && first.turnId === record.turn_id && last.turnId === first.turnId && end > start && end + 1n <= 9007199254740991n) {
      return end + 1n;
    }
  }
  throw new CatalogError('Corrupt');
}
export const archive = (store: AppStore, catalog: SqliteConversationCatalog, child: string, request: string): Promise<void> => archiveInner(store, catalog, child, request, false);
export const archiveUnsubmitted = (store: AppStore, catalog: SqliteConversationCatalog, child: string, request: string): Promise<void> => archiveInner(store, catalog, child, request, true);

async function archiveInner(store: AppStore, catalog: SqliteConversationCatalog, child: string, request: string, requireAbsent: boolean): Promise<void> {
  let expected;
  try {
    const guard = await store.sharedAgentConnection().lock();
    try {
      expected = await watermark(guard.raw, child, request);
    } finally {
      await guard.close();
    }
  } catch (cause) {
    throw new ArchiveFailure(request, null, ArchiveCommandError.from(new CatalogMutationError(cause instanceof CatalogError ? cause : new CatalogError('Unavailable'))));
  }
  const command: ArchiveConversation = {
    operation_id: uuidV5(child, Buffer.concat([Buffer.from('agent.child.cleanup.archive:v1:'), rawUuidBytes(request)])),
    id: child,
    archived: true,
    expected_watermark: expected,
  };
  try {
    await catalog.prepareChildCleanup(new ChildCleanupIntent(request, command), requireAbsent);
  } catch (cause) {
    throw new ArchiveFailure(request, null, ArchiveCommandError.from(cause));
  }
  try {
    await catalog.setArchived(command);
  } catch (cause) {
    throw new ArchiveFailure(request, {
      operationId: command.operation_id,
      id: child,
      archived: true,
      expectedWatermark: expected,
    }, ArchiveCommandError.from(cause));
  }
}
// Original synthetic development-data dispatch and preview failure are cfg(all(test,...)) only.
