// Original responses_state/canonical.rs, c54f796: canonical preparation never writes cumulative response prefixes.
import { v7 as nowV7 } from '../../../runtime/uuid.mts';
import { ModelError } from '@research-assistant/agent-core/model';
import type { ModelIdentity } from '@research-assistant/agent-core/protocol';
import { isNilUuid, ownedValueEqual } from '@research-assistant/agent-core/primitives';
import type { JsonValue } from '@research-assistant/workbench-backend-sdk/json-wire';
import type { SqliteResponsesState } from '../responses-state.mts';
import { ResponsesContinuation } from '../../model/responses-continuation.mts';
import { ResponsesRequestMetadata, type CapturedResponsesInput, type PreparedResponsesInput } from '../../model/responses-metadata.mts';
import * as admission from './admission.mts';
import { bindInstalled } from './compaction.mts';
import * as legacy from './canonical/legacy.mts';
import * as windows from '../context-windows.mts';
import * as identity from '../context-windows/identity.mts';

const persistence = (conversation_id: string, phase: string, safe_cause: string, error: unknown = null): ModelError => new ModelError('PersistenceDiagnostic', {
  conversation_id,
  phase,
  safe_cause,
  sqlite_extended_code: error !== null && typeof error === 'object' && 'errno' in error ? Number(error.errno) : null,
});

export async function prepare(owner: SqliteResponsesState, account: string, model: ModelIdentity, input: readonly JsonValue[], captured: CapturedResponsesInput): Promise<PreparedResponsesInput> {
  const scope = owner.scope;
  if (isNilUuid(account) || !ownedValueEqual(model, scope.model)) {
    throw new ModelError('InvalidRequest');
  }
  let guard;
  try {
    guard = await owner.connection.lock();
  } catch {
    throw new ModelError('Persistence');
  }
  const db = guard.raw;
  try {
    try {
      await db.exec('BEGIN IMMEDIATE');
    } catch (cause) {
      if (db.inTransaction)
        guard.requireRecovery();
      throw persistence(scope.conversation_id, 'begin', 'sql_begin_failed', cause);
    }
    let prepared: PreparedResponsesInput;
    try {
      await admission.validateScope(db, scope);
      if (captured.sampling) {
        await admission.requireRunningRequest(db, scope, captured.request_id, model);
      }
      if (captured.history !== null) {
        let active;
        try {
          active = await windows.readActive(db, scope.conversation_id);
        } catch {
          throw new ModelError('InvalidStream');
        }
        if (active !== null && active.source_watermark > captured.history.afterSeq) {
          throw new ModelError('InvalidRequest');
        }
      }
      let active;
      try {
        active = (await db.get('select window_id from agent_active_context_windows where conversation_id=?1', [scope.conversation_id]))?.window_id ?? null;
        if (active !== null && typeof active !== 'string') {
          throw new ModelError('Unavailable');
        }
      } catch {
        throw new ModelError('Unavailable');
      }
      let value = await legacy.prepare(db, scope, owner.maxBytes, account, input, captured, active, owner.nativeReadPolicy);
      if (value === null) {
        const state = new ResponsesContinuation(scope.turn_id, model, BigInt(owner.maxBytes));
        await bindInstalled(state, db, scope, account, owner.nativeReadPolicy);
        value = state.prepareScopedSync(account, model, input, captured.authority_items, captured.text_compaction);
      }
      let window;
      try {
        window = await identity.readOrCreateOwned(db, scope.conversation_id, nowV7());
      } catch (cause) {
        if (!(cause instanceof windows.ContextWindowError))
          throw cause;
        throw new ModelError(cause.code === 'Storage' ? 'Persistence' : cause.code === 'Canceled' ? 'Canceled' : cause.code === 'Invalid' ? 'InvalidStream' : 'InvalidRequest');
      }
      prepared = {
        input: value,
        metadata: new ResponsesRequestMetadata(scope.conversation_id, scope.turn_id, window.number),
      };
    } catch (error) {
      let rollback: unknown = null;
      try {
        await db.exec('ROLLBACK');
      } catch (cause) {
        rollback = cause;
      }
      if (rollback !== null || db.inTransaction) {
        guard.requireRecovery();
        throw persistence(scope.conversation_id, 'rollback', rollback !== null ? 'sql_rollback_failed' : 'sql_transaction_remains_open', rollback);
      }
      throw error;
    }
    try {
      await db.exec('COMMIT');
    } catch (cause) {
      if (db.inTransaction) {
        try {
          await db.exec('ROLLBACK');
        } catch { }
      }
      guard.requireRecovery();
      throw persistence(scope.conversation_id, 'commit', 'sql_commit_outcome_unknown', cause);
    }
    if (db.inTransaction) {
      guard.requireRecovery();
      throw persistence(scope.conversation_id, 'commit', 'sql_transaction_remains_open');
    }
    return prepared;
  } finally {
    await guard.close();
  }
}
