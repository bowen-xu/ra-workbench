import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {mkdir, readdir, stat} from 'node:fs/promises';
import path from 'node:path';
import sqlite3 from '@appthreat/sqlite3';
import {Coordinator} from '../../packages/data-runtime/src/coordinator.mts';
import {DataRuntimeError} from '../../packages/data-runtime/src/contracts.mts';
import type {Accepted, Admission, CoordinatorConfig, OperationReceipt, Projector, ReadFence, ReclaimFence} from '../../packages/data-runtime/src/contracts.mts';
import {RaftLog} from '../../packages/data-runtime/src/raft-log.mts';
import type {RaftLogOptions} from '../../packages/data-runtime/src/raft-log.mts';

type Connection = Awaited<ReturnType<typeof sqlite3.open>>;
export interface Command {
  readonly operationId: string;
  readonly messageId: string;
  readonly ordinal: number;
  readonly text: string;
  readonly createdAt: string;
  readonly legacy?: boolean;
}
export interface Result {readonly ordinal: number; readonly createdAt: string;}
export type ProjectionFault = 'beforeProjectionCommit' | 'afterProjectionCommit' | 'afterProjectionData';

export class SyntheticProjector implements Projector<Command, Result> {
  readonly database: Connection;
  fault: ((phase: ProjectionFault) => void | Promise<void>) | undefined;
  retentionSafe = true;
  proofOverride: ReclaimFence | undefined;
  sqlCommits = 0;
  bodyUpdates = 0;

  constructor(database: Connection) {this.database = database;}
  operationId(command: Command): string {return command.operationId;}
  decodeCommand(value: unknown): Command {
    assert.ok(typeof value === 'object' && value !== null);
    assert.ok('operationId' in value && typeof value.operationId === 'string');
    assert.ok('messageId' in value && typeof value.messageId === 'string');
    assert.ok('ordinal' in value && typeof value.ordinal === 'number' && Number.isSafeInteger(value.ordinal) && value.ordinal > 0);
    assert.ok('text' in value && typeof value.text === 'string');
    assert.ok('createdAt' in value && typeof value.createdAt === 'string');
    assert.ok(!('legacy' in value) || typeof value.legacy === 'boolean');
    return value as Command;
  }
  decodeResult(value: unknown): Result {
    assert.ok(typeof value === 'object' && value !== null && 'ordinal' in value && 'createdAt' in value);
    assert.equal(typeof value.ordinal, 'number');
    assert.equal(typeof value.createdAt, 'string');
    return value as Result;
  }
  async state(): Promise<ReadFence> {
    const row = await this.database.get('select epoch,position from pair where singleton=1');
    assert.ok(row && typeof row.epoch === 'string');
    return {epoch: row.epoch, position: BigInt(row.position as bigint | number)};
  }
  async lookup(operationId: string): Promise<OperationReceipt<Result> | undefined> {
    const row = await this.database.get('select * from receipts where operation_id=?', operationId);
    if (!row) return undefined;
    assert.equal(typeof row.fingerprint, 'string');
    assert.equal(typeof row.result, 'string');
    return {operationId, position: BigInt(row.position as bigint | number), fingerprint: String(row.fingerprint),
      result: this.decodeResult(JSON.parse(String(row.result)) as unknown)};
  }
  async validate(command: Command, pending: readonly Accepted<Command, Result>[]): Promise<Admission<Result>> {
    const row = await this.database.get('select ordinal from messages where id=?', command.messageId);
    const last = pending.filter(record => record.command.messageId === command.messageId).at(-1)?.command.ordinal
      ?? Number(row?.ordinal ?? 0);
    if (command.legacy) return {kind: 'legacy', result: {ordinal: command.ordinal, createdAt: command.createdAt}};
    if (command.ordinal !== last + 1) throw new DataRuntimeError('synthetic_cas_conflict');
    return {kind: 'new', result: {ordinal: command.ordinal, createdAt: command.createdAt}};
  }
  async applyBatch(records: readonly Accepted<Command, Result>[]): Promise<void> {
    assert.ok(records.length > 0);
    const before = await this.state();
    let position = before.position;
    let updates = 0;
    await this.database.transaction(async transaction => {
      let currentMessage = '';
      let fragment = '';
      let ordinal = 0;
      async function flush(): Promise<void> {
        if (!currentMessage) return;
        await transaction.run(`insert into messages values (?, ?, ?) on conflict(id) do update set body=messages.body || excluded.body, ordinal=excluded.ordinal`,
          currentMessage, fragment, ordinal);
        updates++;
      }
      for (const record of records) {
        assert.equal(record.epoch, before.epoch);
        assert.equal(record.position, position + 1n);
        const command = record.command;
        const existing = await transaction.get('select max(ordinal) as ordinal from logical_journal where message_id=?', command.messageId);
        assert.equal(command.ordinal, Number(existing?.ordinal ?? 0) + 1);
        await transaction.run('insert into logical_journal values (?, ?, ?, ?)', record.position,
          command.messageId, command.ordinal, command.text);
        await transaction.run('insert into receipts values (?, ?, ?, ?)', record.operationId,
          record.position, record.fingerprint, JSON.stringify(record.result));
        if (currentMessage !== command.messageId) {
          await flush();
          currentMessage = command.messageId;
          fragment = '';
        }
        fragment += command.text;
        ordinal = command.ordinal;
        position = record.position;
      }
      await flush();
      await this.fault?.('afterProjectionData');
      await transaction.run('update pair set position=? where singleton=1', position);
      await this.fault?.('beforeProjectionCommit');
    });
    this.sqlCommits++;
    this.bodyUpdates += updates;
    await this.fault?.('afterProjectionCommit');
  }
  async reclaimFence(through: ReadFence): Promise<ReclaimFence | undefined> {
    if (this.proofOverride) return this.proofOverride;
    if (!this.retentionSafe) return undefined;
    await this.database.exec('pragma synchronous=full;');
    await this.database.transaction(async transaction => {
      await transaction.run('update pair set durable_position=position where singleton=1');
    });
    const checkpoint = await this.database.get('pragma wal_checkpoint(full)');
    assert.equal(checkpoint?.busy, 0);
    await this.database.exec('pragma synchronous=normal;');
    return {...through, sqlDurablePosition: through.position, retentionSafePosition: through.position};
  }
}

export async function openFixture(directory: string, options: {
  log?: Omit<RaftLogOptions, 'epoch' | 'initialize'>;
  coordinator?: Partial<CoordinatorConfig>;
  bootstrapFault?: 'afterPreparing' | 'afterLog';
  bootstrapHook?: (phase: 'afterPreparing' | 'afterLog') => Promise<void>;
} = {}): Promise<{owner: Coordinator<Command, Result>; projector: SyntheticProjector; log: RaftLog}> {
  await mkdir(directory, {recursive: true});
  const sqlFile = path.join(directory, 'projection.sqlite');
  const logFile = path.join(directory, 'journal-raft');
  const sqlExists = await exists(sqlFile);
  const logExists = await directoryHasFiles(logFile);
  if (!sqlExists && logExists) throw new DataRuntimeError('data_orphan_log');
  const database = await sqlite3.open(sqlFile);
  database.configure('integerMode', 'mixed');
  try {
    await database.exec('pragma journal_mode=wal; pragma synchronous=full; pragma wal_autocheckpoint=0;');
    await database.exec(`
      create table if not exists pair(singleton integer primary key, epoch text not null,position integer not null,
        bootstrap text not null,durable_position integer not null);
      create table if not exists messages(id text primary key, body text not null, ordinal integer not null);
      create table if not exists logical_journal(position integer primary key,message_id text not null,ordinal integer not null,text text not null);
      create table if not exists receipts(operation_id text primary key,position integer not null unique,fingerprint text not null,result text not null);
    `);
    let pair = await database.get('select * from pair where singleton=1');
    if (!pair) {
      if (logExists) throw new DataRuntimeError('data_orphan_log');
      await database.run("insert into pair values (1,?,0,'preparing',0)", randomUUID());
      pair = await database.get('select * from pair where singleton=1');
    }
    assert.ok(pair && typeof pair.epoch === 'string');
    await options.bootstrapHook?.('afterPreparing');
    if (options.bootstrapFault === 'afterPreparing') throw new Error('synthetic bootstrap stop');
    const preparing = pair.bootstrap === 'preparing' && pair.position === 0;
    if (!preparing && pair.bootstrap !== 'ready') throw new DataRuntimeError('data_invalid_pairing');
    const log = await RaftLog.open(logFile, {...options.log, epoch: pair.epoch,
      ...(preparing ? {initialize: 'preparing' as const} : {})});
    try {
      await options.bootstrapHook?.('afterLog');
      if (options.bootstrapFault === 'afterLog') throw new Error('synthetic bootstrap stop');
      if (preparing) await database.run("update pair set bootstrap='ready' where singleton=1");
      await database.exec('pragma synchronous=normal;');
      const projector = new SyntheticProjector(database);
      const owner = await Coordinator.open(log, projector, options.coordinator);
      return {owner, projector, log};
    } catch (cause) {
      await log.close();
      throw cause;
    }
  } catch (cause) {
    await database.close();
    throw cause;
  }
}

export function makeCommand(ordinal: number, text = '合成🙂\u0000fragment', messageId = 'message'): Command {
  return {operationId: randomUUID(), messageId, ordinal, text, createdAt: '2026-11-17T00:00:00.123Z'};
}

async function exists(filename: string): Promise<boolean> {
  try {await stat(filename); return true;} catch (cause) {
    if (typeof cause === 'object' && cause !== null && 'code' in cause && cause.code === 'ENOENT') return false;
    throw cause;
  }
}

async function directoryHasFiles(directory: string): Promise<boolean> {
  try {
    const info = await stat(directory);
    if (!info.isDirectory()) return true;
    return (await readdir(directory)).length > 0;
  } catch (cause) {
    if (typeof cause === 'object' && cause !== null && 'code' in cause && cause.code === 'ENOENT') return false;
    throw cause;
  }
}
