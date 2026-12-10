import assert from 'node:assert/strict';
import {mkdir, mkdtemp, rm} from 'node:fs/promises';
import path from 'node:path';
import type {TestContext} from 'node:test';
import sqlite3 from '@appthreat/sqlite3';
import {Database} from '../../src/data-interface/database.mts';
import type {PrepareIntent} from '../../src/agent/repository/input-queue/queued-compaction.mts';
import type {QueuePreviewPrepareIntent} from '../../src/agent/repository/input-queue/preview-prepare.mts';
import type {CancelPreviewIntent} from '../../src/data-interface/sql-immediate/preview-cancel/types.mts';

export const operation = '10000000-0000-4000-8000-000000000001';
export const conversation = '10000000-0000-4000-8000-000000000002';
export const workspaceResource = '10000000-0000-4000-8000-000000000003';
export const input = '10000000-0000-4000-8000-000000000004';
export const cancel: CancelPreviewIntent = {conversationId: conversation, resourceId: workspaceResource, requestId: operation, expectedQueueRevision: 1n, inputId: input, previewRequestId: '10000000-0000-4000-8000-000000000005'};
export const prepare: QueuePreviewPrepareIntent = {conversationId: conversation, resourceId: workspaceResource, requestId: operation, inputId: input, expectedQueueRevision: 1n, requestJson: {synthetic: true}};
export const compact: PrepareIntent = {...prepare, expectedRevision: 0n, previousRequestId: null};
export async function rejected(action: () => Promise<unknown>): Promise<unknown> {try {await action();} catch (cause) {return cause;} return assert.fail('expected rejection');}

/** Real paired SQL/log owner, synthetic projection and authorization tables; no application startup. */
export async function fixture(t: TestContext) {
  const parent = path.resolve('.tmp/tests/queue-mutation-errors'); await mkdir(parent, {recursive: true});
  const directory = await mkdtemp(path.join(parent, 'case-')), filename = path.join(directory, 'data.sqlite'), log = path.join(directory, 'log.sqlite');
  let sql = await sqlite3.open(filename); sql.configure('integerMode', 'mixed');
  let database: Database;
  t.after(async () => {try {await database?.owner?.close(false);} finally {try {if (sql.open) await sql.close();} finally {await rm(directory, {recursive: true, force: true});}}});
  await sql.exec(`CREATE TABLE data_runtime_state(singleton PRIMARY KEY,schema_version,epoch,materialized_position,bootstrap_state);
CREATE TABLE data_projection_control(singleton PRIMARY KEY,coalesce_text); INSERT INTO data_projection_control VALUES(1,0);
CREATE TABLE fixture_data(value TEXT); INSERT INTO fixture_data VALUES('before');
CREATE TABLE data_sql_operation_receipts(operation_id TEXT,epoch TEXT,kind TEXT,version INTEGER,fingerprint BLOB,sql_fence_position INTEGER,result_json TEXT);
CREATE TABLE data_operation_receipts(operation_id TEXT); CREATE TABLE data_journal_operation_ids(operation_id TEXT);
CREATE TABLE agent_conversations(id TEXT,archived INTEGER); CREATE TABLE sample_workspaces(id TEXT,status TEXT);
CREATE TABLE agent_conversation_bindings(conversation_id TEXT,resource_kind TEXT,resource_id TEXT);
CREATE TABLE agent_input_queue_receipts(request_id TEXT,conversation_id TEXT,command_json TEXT,result_json TEXT);`);
  await sql.run('INSERT INTO agent_conversations VALUES(?,0)', [conversation]); await sql.run("INSERT INTO sample_workspaces VALUES(?,'active')", [workspaceResource]);
  await sql.run("INSERT INTO agent_conversation_bindings VALUES(?,'workspace',?)", [conversation, workspaceResource]);
  database = await Database.open(sql, log);
  return {get sql() {return sql;}, get database() {return database;},
    async reopen() {await database.owner?.close(false); await sql.close(); sql = await sqlite3.open(filename); sql.configure('integerMode', 'mixed'); database = await Database.open(sql, log);},
  };
}
