import {randomUUID} from 'node:crypto';
import assert from 'node:assert/strict';
import {mkdir, mkdtemp, rm} from 'node:fs/promises';
import path from 'node:path';
import type {TestContext} from 'node:test';
import {AgentEvent, type EventPayload} from '@research-assistant/agent-core/protocol';
import {openFixtureConnection} from '../original/agent/sqlite-fixture-owner.mts';
import {migrate} from '../../src/storage/testing-migrations.mts';
import {Database} from '../../src/data-interface/database.mts';
import {AppStore} from '../../src/storage/app-store.mts';
import {createConversation} from '../../src/agent/repository/journal.mts';
import {JournalCommand} from '../../src/data-interface/journal/command.mts';
import type {ContextPrepareIntent} from '../../src/data-interface/sql-immediate/context-prepare.mts';
import type {ModelIdentity} from '@research-assistant/agent-core/protocol';
import type {Preview} from '../../src/agent/context-session.mts';
import {DataError} from '../../src/data-interface/error.mts';
import {DataRuntimeError} from '@research-assistant/data-runtime';
export const recovery = (cause: unknown): boolean => cause instanceof DataError && cause.kind === 'Admission' && cause.cause instanceof DataRuntimeError && cause.cause.code === 'data_recovery_required';
export const conversation = '10000000-0000-4000-8000-000000000002', operation = '10000000-0000-4000-8000-000000000001', input = '10000000-0000-4000-8000-000000000004';
export const model: readonly [ModelIdentity, null, null] = [{providerId: 'fixture', modelId: 'synthetic', revision: null}, null, null];
export function intent(): ContextPrepareIntent {return {request: {conversationId: conversation, requestId: operation, text: 'frozen', userInput: [], resources: [], retrieval: null, model: null, queue: null}, expectedEpoch: null};}
export async function fixture(t: TestContext) {
  const parent = path.resolve('.tmp/tests/context-prepare-replay'); await mkdir(parent, {recursive: true});
  const directory = await mkdtemp(path.join(parent, 'case-')), filename = path.join(directory, 'data.sqlite'), logfile = path.join(directory, 'log.sqlite');
  let database: Database | undefined, recoveryExpected = false;
  async function close() {if (!database) return; if (recoveryExpected) await assert.rejects(database.close(), recovery); else await database.close();}
  t.after(async () => {try {await close();} finally {await rm(directory, {recursive: true, force: true});}});
  let sql = await openFixtureConnection(filename); await migrate(sql); await createConversation(sql, conversation, 'synthetic independent context');
  database = await Database.open(sql, logfile); let store = await AppStore.forTestDatabase(database, path.join(directory, 'objects'));
  return {get sql() {return sql;}, get database() {if (!database) throw new Error('fixture not open'); return database;}, get store() {return store;},
    get source() {return {store, model};},
    expectRecovery() {recoveryExpected = true;},
    async reopen() {await close(); recoveryExpected = false; sql = await openFixtureConnection(filename); database = await Database.open(sql, logfile); store = await AppStore.forTestDatabase(database, path.join(directory, 'objects'));},
    async history(preview: Preview, finished = false, extra: readonly EventPayload[] = []) {
      if (!database) throw new Error('fixture not open');
      const payloads: EventPayload[] = [{type: 'turnStarted', taskKind: 'regular', turnId: preview.turnId, contextSnapshotId: preview.contextSnapshotId, model: preview.input.model}];
      payloads.push(...extra);
      if (finished) payloads.push({type: 'turnFinished', turnId: preview.turnId, outcome: 'completed'});
      const events = payloads.map((payload, index) => AgentEvent.new(conversation, BigInt(index + 1), 0n, operation, payload));
      await database.write(JournalCommand.new(conversation, randomUUID(), 0n, events, null, 1790000000000n), {mode: 'immediate'});
    },
  };
}
