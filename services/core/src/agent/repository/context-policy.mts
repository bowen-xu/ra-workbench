// Original repository/context_policy.rs, c54f796: frozen non-secret model policy and immutable submission lineage.
import { ModelError, checkModelSignal } from '@research-assistant/agent-core/model';
import { SubmissionError, SubmissionInputSerde, type SubmissionRecord } from '@research-assistant/agent-core/submission';
import { accounting, compaction_strategy, token_budget, text_compaction } from '@research-assistant/agent-core/context';
import { ModelIdentitySerde, type ModelIdentity } from '@research-assistant/agent-core/protocol';
import { isNilUuid, ownedValueEqual, rustTrim, hasControl, utf8Length } from '@research-assistant/agent-core/primitives';
import { defineSerde } from '@research-assistant/workbench-backend-sdk/serde';
import { Database } from '../../data-interface/database.mts';
import type { Connection } from '../../storage/connection.mts';
import { readHistoricalRecord } from './submissions/history.mts';
import { ResponsesReasoningSummarySerde, type ResponsesReasoningSummary } from '../model/responses-reasoning.mts';
import { ResolvedTokenBudgetSettingsSerde, ResolvedTokenBudgetSettings } from '../execution-profile/token-budget.mts';
import { TruncationPolicySerde, type TruncationPolicy, sharedTruncationPolicy } from '../../ai/codex-model-catalog/index.mts';

export type ContextAuthentication = 'api_key' | 'codex_backend';

export interface FrozenContextPolicy {
  readonly reasoning_summary: ResponsesReasoningSummary | null;
  readonly compact_prompt: string | null;
  readonly chat_developer_model: ModelIdentity | null;
  readonly token_budget_settings: ResolvedTokenBudgetSettings | null;
  readonly tool_truncation_policy: TruncationPolicy | null;
  readonly schema_version: number;
  readonly binding: compaction_strategy.CompactionBinding;
  readonly budget: compaction_strategy.CompactionBudget | null;
  readonly max_output_tokens: number;
  readonly scope: accounting.AutoCompactionScope;
  readonly unknown_window_trigger_tokens: bigint | null;
  readonly comp_hash: string | null;
  readonly authentication: ContextAuthentication;
}
export const FrozenContextPolicySerde = defineSerde<FrozenContextPolicy>({
  kind: 'struct',
  denyUnknown: true,
  fields: {
    reasoning_summary: {
      shape: {
        kind: 'option',
        item: { kind: 'ref', resolve: () => ResponsesReasoningSummarySerde.shape },
      },
      skipNone: true,
      default: null,
    },
    compact_prompt: {
      shape: { kind: 'option', item: { kind: 'string' } },
      skipNone: true,
      default: null,
    },
    chat_developer_model: {
      shape: { kind: 'option', item: ModelIdentitySerde.shape },
      skipNone: true,
      default: null,
    },
    token_budget_settings: {
      shape: {
        kind: 'option',
        item: { kind: 'ref', resolve: () => ResolvedTokenBudgetSettingsSerde.shape },
      },
      skipNone: true,
      default: null,
    },
    tool_truncation_policy: {
      shape: {
        kind: 'option',
        item: { kind: 'ref', resolve: () => TruncationPolicySerde.shape },
      },
      skipNone: true,
      default: null,
    },
    schema_version: { shape: { kind: 'u32' } },
    binding: { shape: compaction_strategy.CompactionBindingSerde.shape },
    budget: { shape: { kind: 'option', item: compaction_strategy.CompactionBudgetSerde.shape } },
    max_output_tokens: { shape: { kind: 'u32' } },
    scope: { shape: accounting.AutoCompactionScopeSerde.shape },
    unknown_window_trigger_tokens: { shape: { kind: 'option', item: { kind: 'u64' } } },
    comp_hash: { shape: { kind: 'option', item: { kind: 'string' } } },
    authentication: {
      shape: {
        kind: 'enum',
        variants: [
          {
            name: 'api_key',
            shape: { kind: 'unit' },
            unit: true,
          },
          {
            name: 'codex_backend',
            shape: { kind: 'unit' },
            unit: true,
          },
        ],
      },
    },
  },
});

function invalid(): never {
  throw new ModelError('InvalidRequest');
}

function canceled(): ModelError {
  return new ModelError('Canceled');
}
/**
 * Keep the SQL owner running after the caller stops waiting.  Database.lock()
 * owns a physical connection and transaction, so dropping the returned
 * promise would otherwise leave a late guard/result outside the caller's
 * lifetime.  The owner consumes that late result while the foreground call
 * observes cancellation promptly.
 */
function awaitOwned<Value>(operation: Promise<Value>, signal: AbortSignal | undefined): Promise<Value> {
  if (signal === undefined)
    return operation;
  return new Promise<Value>((resolve, reject) => {
    const abort = (): void => reject(canceled());
    signal.addEventListener('abort', abort, { once: true });
    operation.then(value => {
      signal.removeEventListener('abort', abort);
      if (signal.aborted) {
        abort();
      } else {
        resolve(value);
      }
    }, error => {
      signal.removeEventListener('abort', abort);
      reject(error);
    });
    if (signal.aborted)
      abort();
  });
}

export function cloneFrozenContextPolicy(policy: FrozenContextPolicy): FrozenContextPolicy {
  const settings = policy.token_budget_settings;
  return {
    ...structuredClone({ ...policy, token_budget_settings: null }),
    token_budget_settings: settings === null ? null : new ResolvedTokenBudgetSettings(settings.intoSettings()),
  };
}

export function tokenBudgetPolicy(policy: FrozenContextPolicy): token_budget.TokenBudgetPolicy | null {
  if (policy.binding.kind !== 'reset_window') {
    if (policy.token_budget_settings !== null)
      invalid();
    return null;
  }
  return policy.token_budget_settings === null ? token_budget.TokenBudgetPolicy.resolve(token_budget.defaultTokenBudgetSettings()) : policy.token_budget_settings.policy();
}

export function validate(policy: FrozenContextPolicy): void {
  if ((policy.tool_truncation_policy !== null || policy.reasoning_summary !== null) && policy.authentication !== 'codex_backend') {
    invalid();
  }
  tokenBudgetPolicy(policy);
  if (policy.chat_developer_model !== null && (!ownedValueEqual(policy.chat_developer_model, policy.binding.model) || policy.authentication !== 'api_key')) {
    invalid();
  }
  if (policy.compact_prompt !== null) {
    if (policy.binding.kind !== 'text_summary')
      invalid();
    try {
      text_compaction.validateCompactPrompt(policy.compact_prompt);
    } catch {
      invalid();
    }
  }
  try {
    compaction_strategy.validateCompactionBinding(policy.binding);
  } catch {
    invalid();
  }
  if (policy.schema_version !== 1 || policy.max_output_tokens === 0 || policy.unknown_window_trigger_tokens === 0n || policy.comp_hash !== null && (rustTrim(policy.comp_hash) === '' || utf8Length(policy.comp_hash) > 256n || hasControl(policy.comp_hash))) {
    invalid();
  }
  if (policy.budget !== null) {
    if (policy.budget.output_reserve_tokens !== BigInt(policy.max_output_tokens)) {
      invalid();
    }
    try {
      compaction_strategy.compactionLimitsForScope(policy.budget, policy.scope);
    } catch {
      invalid();
    }
  }
}

function decode(encoded: string): FrozenContextPolicy {
  let policy;
  try {
    policy = FrozenContextPolicySerde.decode(Buffer.from(encoded));
    validate(policy);
  } catch {
    throw new ModelError('InvalidStream');
  }
  return policy;
}

export class SqliteContextPolicy {
  readonly connection: Database;
  readonly conversation: string;
  readonly request: string;
  readonly turn: string;
  readonly snapshotId: string;
  readonly policy: FrozenContextPolicy;
  constructor(connection: Database | Connection, record: SubmissionRecord, policy: FrozenContextPolicy) {
    validate(policy);
    if (!ownedValueEqual(policy.binding.model, record.input.model) || [
      record.conversation_id,
      record.request_id,
      record.turn_id,
      record.context_snapshot_id,
    ].some(isNilUuid)) {
      invalid();
    }
    this.connection = connection instanceof Database ? connection : Database.forCompatibilityFixture(connection);
    this.conversation = record.conversation_id;
    this.request = record.request_id;
    this.turn = record.turn_id;
    this.snapshotId = record.context_snapshot_id;
    this.policy = cloneFrozenContextPolicy(policy);
  }
  static async restored(connection: Database | Connection, record: SubmissionRecord): Promise<FrozenContextPolicy | null> {
    const database = connection instanceof Database ? connection : Database.forCompatibilityFixture(connection);
    let guard;
    try {
      guard = await database.lock();
    } catch {
      throw new ModelError('Unavailable');
    }
    try {
      let row;
      try {
        row = await guard.raw.get('select p.policy_json from agent_context_policies p join agent_submissions s on s.turn_id=p.turn_id where s.conversation_id=?1 and s.request_id=?2 and s.turn_id=?3 and s.context_snapshot_id=?4', [
          record.conversation_id,
          record.request_id,
          record.turn_id,
          record.context_snapshot_id,
        ]);
      } catch {
        throw new ModelError('Unavailable');
      }
      if (row === undefined)
        return null;
      const encoded = String(row.policy_json);
      if (utf8Length(encoded) > 131072n)
        throw new ModelError('InvalidStream');
      const policy = decode(encoded);
      if (!ownedValueEqual(policy.binding.model, record.input.model))
        invalid();
      return policy;
    } finally {
      await guard.close();
    }
  }
  snapshot(): FrozenContextPolicy {
    return cloneFrozenContextPolicy(this.policy);
  }
  toolOutputPolicy() {
    return this.policy.tool_truncation_policy === null ? null : sharedTruncationPolicy(this.policy.tool_truncation_policy);
  }
  private async run<T>(immediate: boolean, body: (db: Connection) => Promise<T>): Promise<T> {
    let guard;
    try {
      guard = await this.connection.lock();
    } catch {
      throw new ModelError('Unavailable');
    }
    const db = guard.raw;
    try {
      try {
        await db.exec(immediate ? 'BEGIN IMMEDIATE' : 'BEGIN DEFERRED');
      } catch {
        throw new ModelError('Unavailable');
      }
      try {
        const value = await body(db);
        try {
          await db.exec('COMMIT');
        } catch {
          throw new ModelError('Unavailable');
        }
        return value;
      } catch (error) {
        await db.exec('ROLLBACK');
        throw error;
      }
    } finally {
      await guard.close();
    }
  }
  previous(turn: string, model: ModelIdentity, signal?: AbortSignal): Promise<readonly [SubmissionRecord, FrozenContextPolicy] | null> {
    return awaitOwned(this.run(false, async (db) => {
      let record;
      try {
        record = await readHistoricalRecord(db, this.conversation, turn);
      } catch (cause) {
        if (cause instanceof SubmissionError && cause.code === 'NotFound')
          return null;
        throw new ModelError(cause instanceof SubmissionError && cause.code === 'Unavailable' ? 'Unavailable' : 'InvalidStream');
      }
      if (!ownedValueEqual(record.input.model, model)) {
        throw new ModelError('InvalidStream');
      }
      let row;
      try {
        row = await db.get('select policy_json from agent_context_policies where turn_id=?1', [record.turn_id]);
      } catch {
        throw new ModelError('Unavailable');
      }
      if (row === undefined)
        return null;
      const policy = decode(String(row.policy_json));
      if (!ownedValueEqual(policy.binding.model, model)) {
        throw new ModelError('InvalidStream');
      }
      return [record, policy];
    }), signal);
  }
  async prepare(signal?: AbortSignal): Promise<void> {
    checkModelSignal(signal);
    await this.run(true, async (db) => {
      let row;
      try {
        row = await db.get('select s.input_json from agent_submissions s join agent_conversations c on c.id=s.conversation_id where s.conversation_id=?1 and s.request_id=?2 and s.turn_id=?3 and s.context_snapshot_id=?4 and c.archived=0', [this.conversation, this.request, this.turn, this.snapshotId]);
      } catch {
        throw new ModelError('Unavailable');
      }
      if (row === undefined)
        invalid();
      let input;
      try {
        input = SubmissionInputSerde.decode(Buffer.from(String(row.input_json)));
      } catch {
        throw new ModelError('InvalidStream');
      }
      if (!ownedValueEqual(input.model, this.policy.binding.model))
        invalid();
      let encoded;
      try {
        encoded = new TextDecoder().decode(FrozenContextPolicySerde.encode(this.policy));
      } catch {
        invalid();
      }
      if (utf8Length(encoded) > 131072n)
        invalid();
      let saved;
      try {
        await db.run('insert into agent_context_policies(turn_id,policy_json) values(?1,?2) on conflict(turn_id) do nothing', [this.turn, encoded]);
        saved = await db.get('select policy_json from agent_context_policies where turn_id=?1', [this.turn]);
        if (saved === undefined)
          throw new Error();
      } catch {
        throw new ModelError('Unavailable');
      }
      const stored = decode(String(saved.policy_json));
      if (!ownedValueEqual(stored, this.policy))
        invalid();
    });
    checkModelSignal(signal);
  }
}
