// Original repository/responses_state.rs, c54f796: canonical request preparation owns no cumulative production response prefix.
import { ModelError } from '@research-assistant/agent-core/model';
import type { ModelIdentity } from '@research-assistant/agent-core/protocol';
import { isJsonObject, isNilUuid } from '@research-assistant/agent-core/primitives';
import { decodeJsonValue, type JsonValue } from '@research-assistant/workbench-backend-sdk/json-wire';
import { v7 as nowV7 } from '../../runtime/uuid.mts';
import { Database } from '../../data-interface/database.mts';
import type { Connection } from '../../storage/connection.mts';
import { ResponsesContinuation } from '../model/responses-continuation.mts';
import { ResponsesReceiptSink, type ResponsesReceipt } from '../model/responses-transport.mts';
import { ResponsesRequestMetadata, type CapturedResponsesInput, type PreparedResponsesInput, type ResponsesInputKind } from '../model/responses-metadata.mts';
import type { NativeCompactionPolicy } from '../execution-profile.mts';
import * as admission from './responses-state/admission.mts';
import * as compaction from './responses-state/compaction.mts';
import * as canonical from './responses-state/canonical.mts';
import * as history from './responses-state/history.mts';
import * as identity from './context-windows/identity.mts';
import { ContextWindowError } from './context-windows.mts';

export interface ResponsesStateScope {
  readonly conversation_id: string;
  readonly turn_id: string;
  readonly context_snapshot_id: string;
  readonly model: ModelIdentity;
}

export class SqliteResponsesState extends ResponsesReceiptSink {
  readonly connection: Database;
  nativeReadPolicy: NativeCompactionPolicy | null = null;
  constructor(connection: Database | Connection, readonly scope: ResponsesStateScope, readonly maxBytes: number) {
    super();
    if ([scope.conversation_id, scope.turn_id, scope.context_snapshot_id].some(isNilUuid) || !Number.isSafeInteger(maxBytes) || maxBytes <= 0 || maxBytes > 33554432) {
      throw new ModelError('InvalidRequest');
    }
    new ResponsesContinuation(scope.turn_id, scope.model, BigInt(maxBytes));
    this.connection = connection instanceof Database ? connection : Database.forCompatibilityFixture(connection);
  }
  withNativeReadPolicy(policy: NativeCompactionPolicy): this {
    this.nativeReadPolicy = policy;
    return this;
  }
  override prepareCanonicalInput(account: string, model: ModelIdentity, input: readonly JsonValue[], captured: CapturedResponsesInput): Promise<PreparedResponsesInput> {
    return canonical.prepare(this, account, model, input, captured);
  }
  async prepareInput(_account: string, _model: ModelIdentity, _input: readonly JsonValue[]): Promise<readonly JsonValue[]> {
    throw new ModelError('UnsupportedCapability');
  }
  async preserve(_receipt: ResponsesReceipt): Promise<void> {
    throw new ModelError('UnsupportedCapability');
  }
  /** Original compatibility fixture owner; production never invokes accumulated schema 1–3 mutation. */
  async transaction<T>(operation: (state: ResponsesContinuation, db: Connection) => Promise<T>): Promise<T> {
    let guard;
    try {
      guard = await this.connection.lock();
    } catch {
      throw new ModelError('Unavailable');
    }
    const db = guard.raw;
    try {
      try {
        await db.exec('BEGIN IMMEDIATE');
      } catch {
        throw new ModelError('Unavailable');
      }
      try {
        await admission.validateScope(db, this.scope);
        const active = (await db.get('select window_id from agent_active_context_windows where conversation_id=?1', [this.scope.conversation_id]))?.window_id ?? null;
        if (active !== null && typeof active !== 'string') {
          throw new ModelError('Unavailable');
        }
        const row = await db.get('select p.schema_version,p.checkpoint_json,b.window_id from agent_responses_checkpoints p left join agent_responses_window_bindings b on b.turn_id=p.turn_id where p.turn_id=?1', [this.scope.turn_id]);
        let state: ResponsesContinuation;
        if (row !== undefined && (row.window_id ?? null) !== active) {
          state = new ResponsesContinuation(this.scope.turn_id, this.scope.model, BigInt(this.maxBytes));
        } else if (row !== undefined) {
          if (![1, 2, 3].includes(Number(row.schema_version))) {
            throw new ModelError('InvalidStream');
          }
          state = ResponsesContinuation.restore(this.scope.turn_id, this.scope.model, BigInt(this.maxBytes), String(row.checkpoint_json));
        } else {
          state = await history.initialState(db, this.scope, this.maxBytes, active);
        }
        const result = await operation(state, db), encoded = state.encodeCheckpoint();
        let raw;
        try {
          raw = decodeJsonValue(Buffer.from(encoded));
        } catch {
          throw new ModelError('InvalidStream');
        }
        if (!isJsonObject(raw) || typeof raw.schema_version !== 'number' && typeof raw.schema_version !== 'bigint') {
          throw new ModelError('InvalidStream');
        }
        await db.run("insert into agent_responses_checkpoints(turn_id,schema_version,checkpoint_json) values (?1,?2,?3) on conflict(turn_id) do update set schema_version=excluded.schema_version,checkpoint_json=excluded.checkpoint_json,updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')", [this.scope.turn_id, raw.schema_version, encoded]);
        if (active !== null) {
          await db.run('insert into agent_responses_window_bindings(turn_id,window_id) values(?1,?2) on conflict(turn_id) do update set window_id=excluded.window_id', [this.scope.turn_id, active]);
        } else {
          await db.run('delete from agent_responses_window_bindings where turn_id=?1', [this.scope.turn_id]);
        }
        await db.exec('COMMIT');
        return result;
      } catch (cause) {
        await db.exec('ROLLBACK');
        if (cause instanceof Error && 'code' in cause && typeof cause.code === 'string' && cause.code.startsWith('SQLITE_')) {
          throw new ModelError('Unavailable');
        }
        throw cause;
      }
    } finally {
      await guard.close();
    }
  }
  async fixturePrepareWithAuthority(account: string, model: ModelIdentity, input: readonly JsonValue[], kind: ResponsesInputKind): Promise<readonly JsonValue[]> {
    return (await this.fixturePrepareWithMetadata(account, model, input, kind)).input;
  }
  fixturePrepareWithMetadata(account: string, model: ModelIdentity, input: readonly JsonValue[], kind: ResponsesInputKind): Promise<PreparedResponsesInput> {
    return this.transaction(async (state, db) => {
      await compaction.bindInstalled(state, db, this.scope, account, this.nativeReadPolicy);
      let window;
      try {
        window = await identity.readOrCreateOwned(db, this.scope.conversation_id, nowV7());
      } catch (cause) {
        if (!(cause instanceof ContextWindowError))
          throw cause;
        throw new ModelError(cause.code === 'Storage' ? 'Unavailable' : cause.code === 'Canceled' ? 'Canceled' : cause.code === 'Invalid' ? 'InvalidStream' : 'InvalidRequest');
      }
      const prepared = state.prepareScopedSync(account, model, input, kind.authorityItems(), kind.textCompaction());
      return {
        input: prepared,
        metadata: new ResponsesRequestMetadata(this.scope.conversation_id, this.scope.turn_id, window.number),
      };
    });
  }
  fixturePrepareInput(account: string, model: ModelIdentity, input: readonly JsonValue[]): Promise<readonly JsonValue[]> {
    return this.transaction(async (state, db) => {
      await compaction.bindInstalled(state, db, this.scope, account, this.nativeReadPolicy);
      return state.prepareSync(account, model, input);
    });
  }
  fixturePreserve(receipt: ResponsesReceipt): Promise<void> {
    return this.transaction(async (state, db) => {
      if (isNilUuid(receipt.request_id))
        throw new ModelError('InvalidStream');
      await compaction.bindInstalled(state, db, this.scope, receipt.credential_scope_id, this.nativeReadPolicy);
      if (state.savedRequestId() !== receipt.request_id) {
        await admission.requireRunningAttempt(db, this.scope, receipt);
      }
      state.preserveSync(receipt);
    });
  }
}
