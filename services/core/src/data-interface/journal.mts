import {decodeAgentEvent, encodeAgentEvent} from '@research-assistant/agent-core/protocol';
import {decodeJsonValue, encodeJsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import type {Accepted, Admission, OperationReceipt, Projector, ReadFence, ReclaimFence} from '@research-assistant/data-runtime';
import type {Connection} from '../storage/connection.mts';
import {AsyncMutex} from '../storage/synchronization.mts';
import * as storage from '../agent/repository/journal.mts';
import {JournalError} from '../agent/repository/journal.mts';
import {sqlReceiptExists} from './operation-identity.mts';
import {JournalCommand, check, operation, resultCount} from './journal/command.mts';
import {BodyCoalescer} from './journal/coalescer.mts';
import {validateHookPrompts} from './journal/hook-prompts.mts';
export {JournalCommand} from './journal/command.mts';

export class SqlProjector implements Projector<JournalCommand, bigint> {
  constructor(private readonly raw: AsyncMutex<Connection>) {}
  commandValue(command: JournalCommand) {
    return {schema_version: 1n, conversation_id: command.conversation_id, batch_id: command.batch_id,
      expected_count: command.expected_count, events: command.events.map(event => decodeJsonValue(encodeAgentEvent(event))),
      new_title: command.new_title, accepted_at_ms: command.accepted_at_ms};
  }
  resultValue(result: bigint): bigint {return result;}
  operationId(command: JournalCommand): string {return operation(command);}
  decodeCommand(value: unknown): JournalCommand {
    if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new JournalError('InvalidInput');
    const record = value as Record<string, unknown>;
    const keys = ['schema_version','conversation_id','batch_id','expected_count','events','new_title','accepted_at_ms'];
    if (Object.keys(record).length !== keys.length || keys.some(key => !Object.hasOwn(record, key))
      || (record.schema_version !== 1 && record.schema_version !== 1n) || typeof record.conversation_id !== 'string'
      || typeof record.batch_id !== 'string' || !Array.isArray(record.events)
      || (record.new_title !== null && typeof record.new_title !== 'string')) throw new JournalError('InvalidInput');
    const command: JournalCommand = {schema_version: 1, conversation_id: record.conversation_id, batch_id: record.batch_id,
      expected_count: unsigned(record.expected_count), events: record.events.map(value => decodeAgentEvent(encodeJsonValue(value))),
      new_title: record.new_title, accepted_at_ms: unsigned(record.accepted_at_ms)};
    check(command); return command;
  }
  decodeResult(value: unknown): bigint {return unsigned(value);}
  state(): Promise<ReadFence> {return this.raw.run(readState);}
  lookup(id: string): Promise<OperationReceipt<bigint> | undefined> {return this.raw.run(async db => lookup(db, await readState(db), id));}
  validate(command: JournalCommand, pending: readonly Accepted<JournalCommand, bigint>[]): Promise<Admission<bigint>> {
    check(command);
    return this.raw.run(async database => {
      await readState(database);
      if (await sqlReceiptExists(database, operation(command))) throw new JournalError('BatchConflict');
      const row = await database.get('select durable_count,archived from agent_conversations where id=?1', command.conversation_id);
      if (command.new_title !== null) {
        if (row) throw new JournalError('AlreadyExists');
        if ((await database.get('select exists(select 1 from agent_conversation_deletions where conversation_id=?1) as deleted', command.conversation_id))?.deleted === 1) throw new JournalError('NotFound');
      }
      const legacy = await legacyReceipt(database, command);
      if (legacy !== undefined) return {kind: 'legacy', result: legacy};
      if (command.events.some(event => event.payload().type === 'turnStarted')) {
        const supported = await database.get("select exists(select 1 from sqlite_schema where type='table' and name='agent_legacy_import_recovery_guards') as supported");
        if (supported?.supported === 1) for (const event of command.events) {
          const payload = event.payload();
          if (payload.type !== 'turnStarted') continue;
          const protectedRow = await database.get('select exists(select 1 from agent_legacy_import_recovery_guards g join agent_submissions s on s.conversation_id=g.conversation_id where g.conversation_id=?1 and s.request_id=?2 and s.turn_id=?3) as protected', command.conversation_id, event.requestId(), payload.turnId);
          if (protectedRow?.protected === 1) throw new JournalError('LegacyMigrationIncomplete');
        }
      }
      let exists = row !== undefined; let count = row ? BigInt(String(row.durable_count)) : 0n;
      const archived = row?.archived === 1;
      for (const accepted of pending.filter(record => record.command.conversation_id === command.conversation_id)) {
        const prior = accepted.command;
        if (prior.new_title !== null) {if (exists) throw new JournalError('Corrupt'); exists = true;}
        if (!exists || prior.expected_count !== count || resultCount(prior) !== accepted.result) throw new JournalError('Corrupt');
        count = accepted.result;
      }
      if (command.new_title !== null) {if (exists) throw new JournalError('AlreadyExists');}
      else if (!exists) throw new JournalError('NotFound');
      if (archived) throw new JournalError('Archived');
      if (command.expected_count !== count) throw new JournalError('RevisionConflict');
      await validateHookPrompts(database, command, pending);
      for (const event of command.events) await storage.validateAuthority(database, event);
      return {kind: 'new', result: resultCount(command)};
    });
  }
  applyBatch(records: readonly Accepted<JournalCommand, bigint>[]): Promise<void> {
    if (!records.length) return Promise.resolve();
    return this.raw.run(async database => database.transaction(async transaction => {
      const state = await readState(transaction); let position = state.position;
      if ((await transaction.get('select coalesce_text from data_projection_control where singleton=1'))?.coalesce_text !== 0) throw new JournalError('Corrupt');
      await transaction.run('update data_projection_control set coalesce_text=1 where singleton=1');
      const bodies = new BodyCoalescer();
      for (const record of records) {
        const command = record.command; check(command);
        if (record.epoch !== state.epoch || record.operationId !== operation(command) || resultCount(command) !== record.result) throw new JournalError('Corrupt');
        if (record.position <= position) {
          const saved = await lookup(transaction, {epoch: state.epoch, position}, record.operationId);
          if (!saved || saved.position !== record.position || saved.fingerprint !== record.fingerprint || saved.result !== record.result) throw new JournalError('Corrupt');
          continue;
        }
        if (record.position !== position + 1n) throw new JournalError('Corrupt');
        const at = await transaction.get("select strftime('%Y-%m-%dT%H:%M:%fZ',?1 / 1000.0,'unixepoch') as value", command.accepted_at_ms);
        if (typeof at?.value !== 'string') throw new JournalError('InvalidInput');
        if (command.events.some(event => {const payload = event.payload(); return payload.type === 'itemAccepted' && payload.kind.type === 'hookPrompt';})) {
          await bodies.flush(transaction); await validateHookPrompts(transaction, command, []);
        }
        const result = await storage.writeBatchInTx(transaction, {id: command.conversation_id, batchId: command.batch_id,
          expectedCount: command.expected_count, items: command.events, newTitle: command.new_title, frozenAt: at.value},
          (tx: Connection, ordinal: bigint, event) => bodies.beforeInsert(tx, ordinal, event));
        if (result !== record.result) throw new JournalError('Corrupt');
        await transaction.run('insert into data_operation_receipts(operation_id,epoch,position,fingerprint,result_json) values(?1,?2,?3,?4,?5)',
          record.operationId, state.epoch, record.position, Buffer.from(record.fingerprint, 'hex'), Buffer.from(encodeJsonValue(record.result)).toString('utf8'));
        position = record.position;
      }
      await bodies.flush(transaction);
      await transaction.run('update data_projection_control set coalesce_text=0 where singleton=1');
      const changed = await transaction.run("update data_runtime_state set materialized_position=?1 where singleton=1 and schema_version=1 and epoch=?2 and bootstrap_state='ready'", position, state.epoch);
      if (changed.changes !== 1) throw new JournalError('Corrupt');
    }, {mode: 'immediate'}));
  }
  reclaimFence(through: ReadFence): Promise<ReclaimFence | undefined> {
    return this.raw.run(async database => {
      const state = await readState(database);
      if (state.epoch !== through.epoch || state.position < through.position) throw new JournalError('Corrupt');
      const synchronous = await database.get('pragma synchronous');
      if (Number(synchronous?.synchronous) < 2) throw new JournalError('Corrupt');
      const checkpoint = await database.get('pragma wal_checkpoint(full)');
      if (!checkpoint || checkpoint.busy !== 0 || (Number(checkpoint.log) >= 0 && Number(checkpoint.checkpointed) < Number(checkpoint.log))) return undefined;
      return {...through, sqlDurablePosition: through.position, retentionSafePosition: through.position};
    });
  }
}

export async function readState(database: Connection): Promise<ReadFence> {
  const row = await database.get('select schema_version,epoch,materialized_position,bootstrap_state from data_runtime_state where singleton=1');
  if (!row || (row.schema_version !== 1 && row.schema_version !== 1n) || typeof row.epoch !== 'string' || row.epoch === '00000000-0000-0000-0000-000000000000' || row.bootstrap_state !== 'ready') throw new JournalError('Corrupt');
  return {epoch: row.epoch, position: unsigned(row.materialized_position)};
}
export async function lookup(database: Connection, state: ReadFence, operationId: string): Promise<OperationReceipt<bigint> | undefined> {
  const row = await database.get('select epoch,position,fingerprint,result_json from data_operation_receipts where operation_id=?1', operationId);
  if (!row) return undefined;
  const position = unsigned(row.position);
  if (row.epoch !== state.epoch || position === 0n || position > state.position || !(row.fingerprint instanceof Uint8Array)
    || row.fingerprint.byteLength !== 32 || typeof row.result_json !== 'string') throw new JournalError('Corrupt');
  return {operationId, position, fingerprint: Buffer.from(row.fingerprint).toString('hex'), result: unsigned(decodeJsonValue(Buffer.from(row.result_json)))};
}
export async function legacyReceipt(database: Connection, command: JournalCommand): Promise<bigint | undefined> {
  const row = await database.get('select expected_count,result_count,payload_hash from agent_journal_batches where conversation_id=?1 and batch_id=?2', command.conversation_id, command.batch_id);
  if (!row) return undefined;
  if (unsigned(row.expected_count) !== command.expected_count || unsigned(row.result_count) !== resultCount(command) || row.payload_hash !== await storage.payloadHash(command.events)) throw new JournalError('BatchConflict');
  return unsigned(row.result_count);
}
function unsigned(value: unknown): bigint {
  if (typeof value === 'bigint' && value >= 0n && value <= 0xffff_ffff_ffff_ffffn) return value;
  if (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0) return BigInt(value);
  throw new JournalError('Corrupt');
}
