import {closeFencedFixture} from './fixture.mts';
// Original context_windows/session_start_tests.rs seven complete cases.
import test from 'node:test';import assert from 'node:assert/strict';import {join} from 'node:path';
import {Database} from '../../../../src/data-interface/database.mts';
import {install,readActive} from '../../../../src/agent/repository/context-windows.mts';
import {take,takeManaged} from '../../../../src/agent/repository/context-windows/session-start.mts';
import {fixture as windowFixture,raw,open,id,clone,count,kind,temporary,migrate,migrationSql,persistence,denyRollback} from './fixture.mts';
import type {Connection} from '../../../../src/storage/connection.mts';
async function fixture(db:Connection){const saved=await windowFixture(db);await db.exec(migrationSql(131));await db.exec(migrationSql(221));return saved;}
test('managed_consume_commit_failure_blocks_owner_and_reopen_keeps_pending',async t=>{
 const root=temporary(t),path=join(root,'data.sqlite'),log=join(root,'log'),sql=await open(path),saved=await windowFixture(sql);await migrate(sql);await sql.exec('pragma foreign_keys=on');await install(sql,saved);await sql.exec('create table fixture_parent(id integer primary key); create table fixture_child(id integer references fixture_parent(id) deferrable initially deferred); create trigger fixture_fail after delete on agent_compact_session_start begin insert into fixture_child values(1); end;');
 const db=await Database.open(sql,log),guard=await db.lock();try{await assert.rejects(takeManaged(guard,saved.conversation_id),persistence(saved.conversation_id,'commit','sql_commit_outcome_unknown',787));}finally{await guard.close();}await assert.rejects(db.lock());await closeFencedFixture(db,sql);const reopened=await Database.open(await open(path),log),again=await reopened.lock();try{assert.equal((await again.raw.get('select window_id from agent_compact_session_start where conversation_id=?1',[saved.conversation_id]))!.window_id,saved.window_id);}finally{await again.close();await reopened.close();}
});
test('managed_consume_known_rollback_stays_available_and_failed_rollback_blocks',async t=>{
 const root=temporary(t),sql=await open(join(root,'data.sqlite')),saved=await windowFixture(sql);await migrate(sql);await install(sql,saved);await sql.exec("create trigger fixture_fail before delete on agent_compact_session_start begin select raise(abort,'synthetic failure'); end;");const db=await Database.open(sql,join(root,'log'));let guard=await db.lock();try{await assert.rejects(takeManaged(guard,saved.conversation_id),kind('Unavailable'));}finally{await guard.close();}guard=await db.lock();try{await denyRollback(guard.raw);await assert.rejects(takeManaged(guard,saved.conversation_id),persistence(saved.conversation_id,'rollback','sql_rollback_failed'));}finally{await guard.close();}await assert.rejects(db.lock());
});
test('pending_session_start_survives_reopen_and_install_replay_does_not_requeue',async t=>{
 const path=join(temporary(t),'hooks.sqlite');let db=await open(path);const saved=await fixture(db);await install(db,saved);await db.close();db=await open(path);assert.equal((await take(db,saved.conversation_id))!.window_id,saved.window_id);assert.equal(await take(db,saved.conversation_id),null);assert.deepEqual(await install(db,saved),{kind:'alreadyInstalled',active:true});assert.equal(await take(db,saved.conversation_id),null);
});
test('successive_windows_queue_in_order_and_survive_reopen',async t=>{
 const path=join(temporary(t),'queue.sqlite');let db=await open(path);const first=await fixture(db);await install(db,first);const second={...clone(first),window_id:id(),previous_window_id:first.window_id};await install(db,second);await db.close();db=await open(path);assert.equal((await take(db,first.conversation_id))!.window_id,first.window_id);assert.equal((await take(db,first.conversation_id))!.window_id,second.window_id);assert.equal(await take(db,first.conversation_id),null);assert.deepEqual(await install(db,second),{kind:'alreadyInstalled',active:true});assert.equal(await take(db,first.conversation_id),null);
});
test('pending_from_a_discarded_descendant_is_not_dispatched',async()=>{
 const db=await raw(),first=await fixture(db);await install(db,first);const second={...clone(first),window_id:id(),previous_window_id:first.window_id};await install(db,second);await db.run('update agent_active_context_windows set window_id=?1 where conversation_id=?2',[first.window_id,first.conversation_id]);assert.equal((await take(db,first.conversation_id))!.window_id,first.window_id);assert.equal(await take(db,first.conversation_id),null);
});
test('enqueue_failure_rolls_back_window_and_pointer_in_the_same_transaction',async()=>{
 const db=await raw(),saved=await fixture(db);await db.exec("create trigger fail_hook_enqueue before insert on agent_compact_session_start begin select raise(abort,'test failure'); end;");await assert.rejects(install(db,saved),kind('Storage'));assert.equal(await readActive(db,saved.conversation_id),null);assert.equal(await take(db,saved.conversation_id),null);assert.equal(await count(db,'agent_context_checkpoints'),0n);
});
test('stale_window_pending_hook_is_consumed_without_dispatch',async()=>{
 const db=await raw(),saved=await fixture(db);await install(db,saved);await db.run('delete from agent_active_context_windows where conversation_id=?1',[saved.conversation_id]);assert.equal(await take(db,saved.conversation_id),null);assert.equal(await count(db,'agent_compact_session_start'),0n);
});
