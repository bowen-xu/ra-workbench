import { integer as sqlInteger } from '../../storage/sql-values.mts';
// Original repository/context_usage.rs, c54f796: observations fenced to the exact journal and context window.
import { parse as parseUuid, stringify as stringifyUuid } from '../../runtime/uuid.mts';
import { isNilUuid, ownedValueEqual, rustTrim, utf8Length } from '@research-assistant/agent-core/primitives';
import { ModelIdentitySerde, type ModelIdentity } from '@research-assistant/agent-core/protocol';
import { WindowUsageSampleSerde, validateSample, observedTokens, type WindowUsageSample, type WindowUsageResponse } from '../context-usage.mts';
import type { Connection } from '../../storage/connection.mts';

export class UsageError extends Error {
  constructor(readonly code: 'Invalid' | 'NotFound' | 'Conflict' | 'Corrupt' | 'Storage', readonly original?: unknown) {
    super(code, original === undefined ? undefined : { cause: original });
  }
}

async function identity(db: Connection, conversation: string): Promise<readonly [bigint, string | null, bigint]> {
  try {
    const row = await db.get('select archived,durable_count from agent_conversations where id=?1', [conversation]);
    if (row === undefined || row.archived)
      throw new UsageError('NotFound');
    const window = await db.get('select window_id from agent_active_context_windows where conversation_id=?1', [conversation]);
    let id: string | null = null;
    if (window !== undefined) {
      try {
        id = stringifyUuid(parseUuid(String(window.window_id)));
      } catch {
        throw new UsageError('Corrupt');
      }
    }
    const epoch = await db.get("select count(*) as count from agent_items where conversation_id=?1 and json_extract(payload_json,'$.payload.type')='conversationRolledBack'", [conversation]);
    return [BigInt(row.durable_count as bigint), id, BigInt(epoch?.count as bigint)];
  } catch (cause) {
    throw cause instanceof UsageError ? cause : new UsageError('Storage', cause);
  }
}

async function transaction<T>(db: Connection, immediate: boolean, body: () => Promise<T>): Promise<T> {
  try {
    await db.exec(immediate ? 'BEGIN IMMEDIATE' : 'BEGIN DEFERRED');
    const value = await body();
    await db.exec('COMMIT');
    return value;
  } catch (cause) {
    try {
      await db.exec('ROLLBACK');
    } catch { }
    throw cause instanceof UsageError ? cause : new UsageError('Storage', cause);
  }
}

export async function record(db: Connection, conversation: string, sample: WindowUsageSample): Promise<void> {
  if (isNilUuid(conversation) || !validateSample(sample)) {
    throw new UsageError('Invalid');
  }
  let model: string;
  let encoded: string;
  try {
    model = new TextDecoder().decode(ModelIdentitySerde.encode(sample.model));
    encoded = new TextDecoder().decode(WindowUsageSampleSerde.encode(sample));
  } catch {
    throw new UsageError('Invalid');
  }
  if (utf8Length(model) > 4096n || utf8Length(encoded) > 8192n) {
    throw new UsageError('Invalid');
  }
  await transaction(db, true, async () => {
    const [watermark, window, epoch] = await identity(db, conversation);
    if (watermark === 0n || window !== sample.windowId) {
      throw new UsageError('Conflict');
    }
    const finish = await db.get("select ordinal,json_extract(payload_json,'$.payload.inputTokens') as input,json_extract(payload_json,'$.payload.outputTokens') as output from agent_items where conversation_id=?1 and json_extract(payload_json,'$.payload.type')='modelRequestFinished' and json_extract(payload_json,'$.payload.turnId')=?2 and json_extract(payload_json,'$.payload.attemptId')=?3", [conversation, sample.turnId, sample.requestId]);
    if (finish === undefined || !ownedValueEqual([
      finish.input === null ? null : BigInt(finish.input as bigint),
      finish.output === null ? null : BigInt(finish.output as bigint),
    ], [sample.inputTokens, sample.outputTokens])) {
      throw new UsageError('Conflict');
    }
    if ((await db.get("select exists(select 1 from agent_items where conversation_id=?1 and ordinal>?2 and json_extract(payload_json,'$.payload.type') not in ('phaseChanged','turnFinished','usage','itemPhaseChanged','itemCompleted')) as advanced", [conversation, sqlInteger(finish.ordinal)]))?.advanced) {
      throw new UsageError('Conflict');
    }
    await db.run("insert into agent_context_usage_observations(conversation_id,model_json,window_id,window_key,rollback_epoch,source_ordinal,sample_json) values(?1,?2,?3,coalesce(?3,''),?4,?5,?6) on conflict(conversation_id,model_json,window_key,rollback_epoch) do update set source_ordinal=excluded.source_ordinal,sample_json=excluded.sample_json,updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') where excluded.source_ordinal>=agent_context_usage_observations.source_ordinal", [conversation, model, window, epoch, watermark - 1n, encoded]);
  });
}

export async function read(db: Connection, conversation: string, model: ModelIdentity): Promise<WindowUsageResponse> {
  if (isNilUuid(conversation) || rustTrim(model.providerId) === '' || rustTrim(model.modelId) === '') {
    throw new UsageError('Invalid');
  }
  let modelJson;
  try {
    modelJson = new TextDecoder().decode(ModelIdentitySerde.encode(model));
  } catch {
    throw new UsageError('Invalid');
  }
  if (utf8Length(modelJson) > 4096n)
    throw new UsageError('Invalid');
  return transaction<WindowUsageResponse>(db, false, async () => {
    const [watermark, window_id, rollback_epoch] = await identity(db, conversation);
    const saved = await db.get('select source_ordinal,sample_json from agent_context_usage_observations where conversation_id=?1 and model_json=?2 and window_key=?3 and rollback_epoch=?4', [conversation, modelJson, window_id ?? '', rollback_epoch]);
    const response: WindowUsageResponse = {
      schemaVersion: 1,
      conversationId: conversation,
      model,
      windowId: window_id,
      watermark,
      rollbackEpoch: rollback_epoch,
      status: 'unknown',
      currentTokens: null,
      observation: null,
    };
    if (saved !== undefined) {
      let sample: WindowUsageSample;
      try {
        sample = WindowUsageSampleSerde.decode(Buffer.from(String(saved.sample_json)));
      } catch {
        throw new UsageError('Corrupt');
      }
      const ordinal = BigInt(saved.source_ordinal as bigint);
      if (!validateSample(sample) || !ownedValueEqual(sample.model, model) || sample.windowId !== window_id || ordinal >= watermark) {
        throw new UsageError('Corrupt');
      }
      const stale = Boolean((await db.get("select exists(select 1 from agent_items where conversation_id=?1 and ordinal>?2 and json_extract(payload_json,'$.payload.type') not in ('phaseChanged','turnFinished','usage')) as stale", [conversation, ordinal]))?.stale);
      const observed = observedTokens(sample);
      return {
        ...response,
        status: stale ? 'stale' : observed !== null ? 'observed' : sample.estimatedTokens !== null ? 'estimated' : 'unknown',
        currentTokens: stale ? null : observed ?? sample.estimatedTokens,
        observation: {
          sourceWatermark: ordinal + 1n,
          rollbackEpoch: rollback_epoch,
          sample,
        },
      };
    }
    return response;
  });
}
