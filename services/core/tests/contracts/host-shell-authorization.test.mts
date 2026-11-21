import {observeSql} from '../../src/storage/sql-authorizer.mts';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {test} from 'node:test';
import sqlite3 from '@appthreat/sqlite3';
import {fixture, conversation} from './context-prepare-replay-fixture.mts';
import {agentListExecutionHosts, agentSetHostShellAuthorization} from '../../src/agent/host-execution.mts';

test('host authorization preserves original approval, renewal, revocation and bound-resource identity', async t => {
  const f = await fixture(t), note = randomUUID();
  await f.sql.run("insert into note_pages(id,title,created_at,updated_at) values(?1,'Synthetic','now','now')", note);
  await f.sql.run("insert into agent_conversation_bindings(conversation_id,resource_kind,resource_id) values(?1,'note',?2)", conversation, note);
  assert.deepEqual(await agentListExecutionHosts(f.store), [{conversationId: conversation, title: 'synthetic independent context', kind: 'note', resourceId: note, approved: false}]);
  await agentSetHostShellAuthorization(f.store, conversation, true);
  const first = await f.sql.get('select revision from agent_host_shell_grants where conversation_id=?1', conversation);
  assert.equal(typeof first?.revision, 'string'); assert.equal((await agentListExecutionHosts(f.store))[0]?.approved, true);
  await agentSetHostShellAuthorization(f.store, conversation, true);
  const second = await f.sql.get('select revision from agent_host_shell_grants where conversation_id=?1', conversation);
  assert.notEqual(second?.revision, first?.revision);
  await agentSetHostShellAuthorization(f.store, conversation, false);
  assert.equal(await f.sql.get('select revision from agent_host_shell_grants where conversation_id=?1', conversation), undefined);
  assert.equal((await agentListExecutionHosts(f.store))[0]?.approved, false); assert.equal(f.sql.inTransaction, false);
});

test('host authorization retains original refusal reasons and confirmed rollback after actual SQL denial', async t => {
  const f = await fixture(t), note = randomUUID();
  await assert.rejects(agentSetHostShellAuthorization(f.store, conversation, true), error => error === '对话授权范围无效');
  await f.sql.run("insert into agent_conversation_bindings(conversation_id,resource_kind,resource_id) values(?1,'note',?2)", conversation, note);
  await assert.rejects(agentSetHostShellAuthorization(f.store, conversation, true), error => error === '对话宿主已不可用');
  await f.sql.run("insert into note_pages(id,title,created_at,updated_at) values(?1,'Synthetic','now','now')", note);
  await observeSql(f.sql, [{action: sqlite3.INSERT, argument1: 'agent_host_shell_grants', decision: 'deny'}]);
  try {await assert.rejects(agentSetHostShellAuthorization(f.store, conversation, true), error => error === '无法保存授权');}
  finally {await observeSql(f.sql, null);}
  assert.equal(f.sql.inTransaction, false); assert.equal((await f.sql.get('select count(*) as count from agent_host_shell_grants'))?.count, 0);
  await agentSetHostShellAuthorization(f.store, conversation, true);
  await f.sql.run('update agent_conversations set archived=1 where id=?1', conversation);
  assert.deepEqual(await agentListExecutionHosts(f.store), []);
  await assert.rejects(agentSetHostShellAuthorization(f.store, conversation, false), error => error === '对话授权范围无效');
  await f.sql.run('update agent_conversations set archived=0 where id=?1', conversation);
  await f.sql.run("update agent_conversation_bindings set resource_kind='manuscript' where conversation_id=?1", conversation);
  assert.deepEqual(await agentListExecutionHosts(f.store), []);
  await assert.rejects(agentSetHostShellAuthorization(f.store, conversation, true), error => error === '对话授权范围无效');
  assert.equal(f.sql.inTransaction, false);
});

test('host list retains original ordering and limit and releases its iterator and guard after invalid rows', async t => {
  const f = await fixture(t), note = randomUUID();
  await f.sql.run("insert into note_pages(id,title,created_at,updated_at) values(?1,'Synthetic','now','now')", note);
  const expected: string[] = [];
  for (let index = 0; index < 258; index++) {
    const id = randomUUID(); expected.push(id);
    await f.sql.run('insert into agent_conversations(id,title,updated_at) values(?1,?2,?3)', id, 'host ' + index, String(index).padStart(4, '0'));
    await f.sql.run("insert into agent_conversation_bindings(conversation_id,resource_kind,resource_id) values(?1,'note',?2)", id, note);
  }
  const rows = await agentListExecutionHosts(f.store); assert.equal(rows.length, 256);
  assert.deepEqual(rows.map(row => row.conversationId), expected.reverse().slice(0, 256));
  await f.sql.run("insert into agent_conversations(id,title,updated_at) values('invalid','Synthetic','9999')");
  await f.sql.run("insert into agent_conversation_bindings(conversation_id,resource_kind,resource_id) values('invalid','note',?1)", note);
  await assert.rejects(agentListExecutionHosts(f.store), error => error === '授权身份无效');
  await f.sql.run("delete from agent_conversations where id='invalid'");
  assert.equal((await agentListExecutionHosts(f.store)).length, 256);
  await observeSql(f.sql, [{action: sqlite3.READ, argument1: 'agent_conversations', decision: 'deny'}]);
  try {await assert.rejects(agentListExecutionHosts(f.store), error => error === '无法读取授权');}
  finally {await observeSql(f.sql, null);}
  assert.equal((await agentListExecutionHosts(f.store)).length, 256); await f.database.withGuard(async () => {});
});
