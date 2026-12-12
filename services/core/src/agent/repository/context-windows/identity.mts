// Original context_windows/identity.rs, c54f796: derive number/previous only from verified installed chain.
import { ConversationId, CatalogError } from '@research-assistant/agent-core/conversation';
import type { ContextPersistenceDiagnostic } from '@research-assistant/agent-core/model';
import { ownedValueEqual, isNilUuid } from '@research-assistant/agent-core/primitives';
import type { Connection } from '../../../storage/connection.mts';
import type { DatabaseGuard } from '../../../data-interface/database.mts';
import { run } from '../../../data-interface/guarded-transaction.mts';
import { ContextWindowError, readActive, MAX_CHECKPOINT_BYTES, encode, sqlError } from '../context-windows.mts';
import { integer } from '../journal.mts';
import { readPrevious } from './fork.mts';

export interface WindowIdentity {
  readonly number: bigint;
  readonly first: string;
  readonly previous: string | null;
  readonly current: string;
}

export class ManagedIdentityError extends Error {
  private constructor(readonly kind: 'domain' | 'persistence', readonly value: ContextWindowError | ContextPersistenceDiagnostic) {
    super('context window identity unavailable');
  }
  static domain(value: ContextWindowError): ManagedIdentityError {
    return new ManagedIdentityError('domain', value);
  }
  static persistence(value: ContextPersistenceDiagnostic): ManagedIdentityError {
    return new ManagedIdentityError('persistence', value);
  }
  get domain(): ContextWindowError {
    if (this.kind !== 'domain')
      throw new Error('domain identity error required');
    return this.value as ContextWindowError;
  }
  get diagnostic(): ContextPersistenceDiagnostic {
    if (this.kind !== 'persistence') {
      throw new Error('identity persistence error required');
    }
    return this.value as ContextPersistenceDiagnostic;
  }
}

export function extended(error: unknown): number | null {
  return typeof error === 'object' && error !== null && 'errno' in error && typeof error.errno === 'number' && Number.isInteger(error.errno) && error.errno >= -2147483648 && error.errno <= 2147483647 ? error.errno : null;
}

function diagnostic(conversation: string, phase: string, safeCause: string, error?: unknown): ManagedIdentityError {
  return ManagedIdentityError.persistence({
    conversation_id: conversation,
    phase,
    safe_cause: safeCause,
    sqlite_extended_code: extended(error),
  });
}

export function uuid(value: unknown): string {
  try {
    if (typeof value !== 'string')
      throw new Error();
    return ConversationId.fromUuid(value);
  } catch {
    throw new ContextWindowError('Invalid');
  }
}

function validInitial(conversation: string, initial: string): void {
  if (isNilUuid(conversation) || isNilUuid(initial) || initial[14] !== '7') {
    throw new ContextWindowError('Invalid');
  }
}

export async function readOrCreate(db: Connection, conversation: string, initial: string): Promise<WindowIdentity> {
  validInitial(conversation, initial);
  try {
    await db.exec('BEGIN IMMEDIATE');
    try {
      const identity = await readOrCreateOwned(db, conversation, initial);
      await db.exec('COMMIT');
      return identity;
    } finally {
      if (db.inTransaction) {
        try {
          await db.exec('ROLLBACK');
        } catch { /* Original Drop. */
          /* Original Drop. */
        }
      }
    }
  } catch (cause) {
    throw sqlError(cause);
  }
}

export async function readOrCreateManaged(guard: DatabaseGuard, conversation: string, initial: string): Promise<WindowIdentity> {
  const result = await run<{
    readonly ok: true;
    readonly value: WindowIdentity;
  } | {
    readonly ok: false;
    readonly error: ManagedIdentityError;
  }>(guard, async (db) => {
    try {
      await db.exec('BEGIN IMMEDIATE');
    } catch (cause) {
      return {
        value: {
          ok: false as const,
          error: diagnostic(conversation, 'begin', 'sql_begin_failed', cause),
        },
        unknown: db.inTransaction,
      };
    }
    let identity: WindowIdentity;
    try {
      identity = await readOrCreateOwned(db, conversation, initial);
    } catch (cause) {
      let rollback: unknown;
      try {
        await db.exec('ROLLBACK');
      } catch (error) {
        rollback = error;
      }
      const unknown = rollback !== undefined || db.inTransaction;
      return {
        value: {
          ok: false as const,
          error: unknown ? diagnostic(conversation, 'rollback', rollback !== undefined ? 'sql_rollback_failed' : 'sql_transaction_remains_open', rollback) : ManagedIdentityError.domain(sqlError(cause)),
        },
        unknown,
      };
    }
    try {
      await db.exec('COMMIT');
    } catch (cause) {
      if (db.inTransaction) {
        try {
          await db.exec('rollback');
        } catch { /* Cleanup cannot confirm the earlier outcome. */
          /* Cleanup cannot confirm the earlier outcome. */
        }
      }
      return {
        value: {
          ok: false as const,
          error: diagnostic(conversation, 'commit', 'sql_commit_outcome_unknown', cause),
        },
        unknown: true,
      };
    }
    if (db.inTransaction) {
      return {
        value: {
          ok: false as const,
          error: diagnostic(conversation, 'commit', 'sql_transaction_remains_open'),
        },
        unknown: true,
      };
    }
    return { value: { ok: true as const, value: identity }, unknown: false };
  });
  if (!result.ok)
    throw result.error;
  return result.value;
}

export async function readOrCreateOwned(db: Connection, conversation: string, initial: string): Promise<WindowIdentity> {
  validInitial(conversation, initial);
  try {
    const row = await db.get('select window_id from agent_initial_context_windows where conversation_id=?1', [conversation]);
    let first: string;
    if (row !== undefined) {
      first = uuid(row.window_id);
    } else {
      if (integer((await db.get('select exists(select 1 from agent_conversations where id=?1 and archived=0) as live', [conversation]))?.live) === 0n) {
        throw new ContextWindowError('Inactive');
      }
      await db.run('insert into agent_initial_context_windows(conversation_id,window_id) values(?1,?2)', [conversation, initial]);
      first = initial;
    }
    if (isNilUuid(first) || first[14] !== '7') {
      throw new ContextWindowError('Invalid');
    }
    const active = await readActive(db, conversation);
    const hasPointer = integer((await db.get('select exists(select 1 from agent_active_context_windows where conversation_id=?1) as present', [conversation]))?.present) !== 0n;
    if (hasPointer !== (active !== null))
      throw new ContextWindowError('Invalid');
    let number = 0n;
    let current = active?.window_id ?? null;
    let bytes = 0;
    let newer = (1n << 64n) - 1n;
    const seen = new Set<string>();
    while (current !== null) {
      if (current === first || seen.has(current)) {
        throw new ContextWindowError('Invalid');
      }
      seen.add(current);
      let value;
      try {
        value = await readPrevious(db, conversation, current);
      } catch (cause) {
        throw new ContextWindowError(cause instanceof CatalogError && cause.code === 'Unavailable' ? 'Storage' : 'Invalid');
      }
      if (value.source_watermark > newer)
        throw new ContextWindowError('Invalid');
      newer = value.source_watermark;
      bytes += Buffer.byteLength(encode(value));
      if (bytes > MAX_CHECKPOINT_BYTES || number === (1n << 64n) - 1n) {
        throw new ContextWindowError('Invalid');
      }
      number++;
      current = value.previous_window_id;
    }
    return {
      number,
      first,
      current: active?.window_id ?? first,
      previous: active === null ? null : active.previous_window_id ?? first,
    };
  } catch (cause) {
    throw sqlError(cause);
  }
}
