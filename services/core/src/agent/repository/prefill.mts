import { ContextTokenEstimator } from '@research-assistant/agent-core/context/accounting';
// Original repository/prefill.rs, c54f796: body-scope baseline owner, fenced by window and rollback epoch.
import { accounting, type checkpoint, type compaction_strategy } from '@research-assistant/agent-core/context';
import { ModelError, type ModelMessage, type ToolDefinition, type ModelUsage } from '@research-assistant/agent-core/model';
import { ModelIdentitySerde, type ModelIdentity } from '@research-assistant/agent-core/protocol';
import { isNilUuid, rustTrim, utf8Length } from '@research-assistant/agent-core/primitives';
import { Database } from '../../data-interface/database.mts';
import type { Connection } from '../../storage/connection.mts';

const diagnostic = (conversation_id: string, phase: string, safe_cause: string, error: unknown = null): ModelError => new ModelError('PersistenceDiagnostic', {
  conversation_id,
  phase,
  safe_cause,
  sqlite_extended_code: error !== null && typeof error === 'object' && 'errno' in error ? Number(error.errno) : null,
});

export class SqlitePrefillEstimator extends ContextTokenEstimator {
  readonly connection: Database;
  readonly modelJson: string;
  readonly inner: accounting.PrefillScopedEstimator;
  private epoch: bigint | null = null;
  constructor(connection: Database | Connection, readonly conversation: string, model: ModelIdentity, inner: ContextTokenEstimator) {
    super();
    let encoded;
    try {
      encoded = new TextDecoder().decode(ModelIdentitySerde.encode(model));
    } catch {
      throw new ModelError('InvalidRequest');
    }
    if (isNilUuid(conversation) || rustTrim(model.providerId) === '' || rustTrim(model.modelId) === '' || utf8Length(encoded) > 4096n) {
      throw new ModelError('InvalidRequest');
    }
    this.connection = connection instanceof Database ? connection : Database.forCompatibilityFixture(connection);
    this.modelJson = encoded;
    this.inner = new accounting.PrefillScopedEstimator(inner);
  }
  async transaction(window: string | null, active: bigint | null, prepare: boolean): Promise<void> {
    let guard;
    try {
      guard = await this.connection.lock();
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
        throw diagnostic(this.conversation, 'begin', 'sql_begin_failed', cause);
      }
      let revision: bigint;
      try {
        const query = async <T,>(body: () => Promise<T>): Promise<T> => {
          try {
            return await body();
          } catch (cause) {
            throw diagnostic(this.conversation, 'read', 'sql_read_failed', cause);
          }
        };
        const row = await query(() => db.get('select archived from agent_conversations where id=?1', [this.conversation]));
        if (row === undefined || row.archived)
          throw new ModelError('InvalidRequest');
        const installed = (await query(() => db.get('select window_id from agent_active_context_windows where conversation_id=?1', [this.conversation])))?.window_id ?? null;
        if (installed !== window)
          throw new ModelError('InvalidRequest');
        const epoch = await query(() => db.get("select coalesce(max(ordinal)+1,0) as revision from agent_items where conversation_id=?1 and json_extract(payload_json,'$.payload.type')='conversationRolledBack'", [this.conversation]));
        revision = BigInt(epoch?.revision as bigint);
        if (installed !== null && typeof installed !== 'string') {
          throw new ModelError('InvalidRequest');
        }
        const key = installed ?? '';
        if (prepare) {
          const saved = await query(() => db.get('select baseline_json from agent_prefill_baselines where conversation_id=?1 and model_json=?2 and window_key=?3 and rollback_epoch=?4', [this.conversation, this.modelJson, key, revision]));
          let baseline: accounting.PrefillBaseline | null = null;
          if (saved !== undefined) {
            try {
              baseline = accounting.PrefillBaselineSerde.decode(Buffer.from(String(saved.baseline_json)));
            } catch {
              throw new ModelError('InvalidStream');
            }
          }
          if (baseline !== null && baseline.window !== window) {
            throw new ModelError('InvalidStream');
          }
          this.inner.restoreBaseline(baseline);
          if (baseline === null && active !== null) {
            this.inner.restoreBaseline({
              window,
              tokens: active,
              observed: false,
            });
          }
        } else if (this.epoch !== revision)
          throw new ModelError('InvalidRequest');
        const baseline = this.inner.baseline();
        if (baseline !== null) {
          if (baseline.window !== window)
            throw new ModelError('InvalidRequest');
          let encoded;
          try {
            encoded = new TextDecoder().decode(accounting.PrefillBaselineSerde.encode(baseline));
          } catch {
            throw new ModelError('InvalidStream');
          }
          try {
            await db.run("insert into agent_prefill_baselines(conversation_id,model_json,window_key,rollback_epoch,baseline_json) values(?1,?2,?3,?4,?5) on conflict(conversation_id,model_json,window_key,rollback_epoch) do update set baseline_json=excluded.baseline_json where json_extract(agent_prefill_baselines.baseline_json,'$.observed')=0 and agent_prefill_baselines.baseline_json <> excluded.baseline_json", [this.conversation, this.modelJson, key, revision, encoded]);
          } catch (cause) {
            throw diagnostic(this.conversation, 'write', 'sql_write_failed', cause);
          }
        }
      } catch (error) {
        let rollback: unknown = null;
        try {
          await db.exec('ROLLBACK');
        } catch (cause) {
          rollback = cause;
        }
        if (rollback !== null || db.inTransaction) {
          guard.requireRecovery();
          throw diagnostic(this.conversation, 'rollback', rollback !== null ? 'sql_rollback_failed' : 'sql_transaction_remains_open', rollback);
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
        throw diagnostic(this.conversation, 'commit', 'sql_commit_outcome_unknown', cause);
      }
      if (db.inTransaction) {
        guard.requireRecovery();
        throw diagnostic(this.conversation, 'commit', 'sql_transaction_remains_open');
      }
      if (prepare)
        this.epoch = revision;
    } finally {
      await guard.close();
    }
  }
  override prepareAutoCompaction(active: bigint | null, value: checkpoint.ContextCheckpoint | null): Promise<void> {
    return this.transaction(value?.window_id ?? null, active, true);
  }
  override persistAutoCompaction(value: checkpoint.ContextCheckpoint | null): Promise<void> {
    return this.transaction(value?.window_id ?? null, null, false);
  }
  override autoCompactionScope(): accounting.AutoCompactionScope {
    return 'body_after_prefix';
  }
  override autoCompactionTokens(active: bigint | null, value: checkpoint.ContextCheckpoint | null): bigint | null {
    return this.inner.autoCompactionTokens(active, value);
  }
  override estimate(messages: readonly ModelMessage[], tools: readonly ToolDefinition[]): bigint | null {
    return this.inner.estimate(messages, tools);
  }
  override estimateWindow(messages: readonly ModelMessage[], tools: readonly ToolDefinition[], value: checkpoint.ContextCheckpoint | null): bigint | null {
    return this.inner.estimateWindow(messages, tools, value);
  }
  override estimateCompaction(output: compaction_strategy.CompactionOutput): bigint | null {
    return this.inner.estimateCompaction(output);
  }
  override textByteBudget(tokens: bigint): bigint | null {
    return this.inner.textByteBudget(tokens);
  }
  override observe(messages: readonly ModelMessage[], tools: readonly ToolDefinition[], usage: ModelUsage, value: checkpoint.ContextCheckpoint | null): void {
    this.inner.observe(messages, tools, usage, value);
  }
}
