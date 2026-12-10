// Direct port: preview_prepare/tests/context.rs.
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {randomUUID} from 'node:crypto';
import sqlite3 from '@appthreat/sqlite3';
import {Flow} from '../../services/core/src/ai/structured-resource-validation.mts';
import {Waiting} from './data-migration-original-workspace-source.mts';
import {PreviewFixture} from './data-migration-original-preview-fixture.mts';
test('native_pause_releases_sql_without_claim_and_rechecks_changed_queue',async()=>{
 const f=await PreviewFixture.create(),original=await f.queue();await assert.rejects(f.db.prepareQueuePreviewContext(f.intent,f.source(),new Waiting()),error=>error instanceof Flow&&error.kind==='need');await f.db.withGuard(async guard=>assert.equal(guard.raw.inTransaction,false));const observer=await f.observer();assert.deepEqual(await f.counts(observer),[0,0,0]);assert.equal((await f.queue()).equals(original),true);await f.edit({kind:'add',input:{id:randomUUID(),text:'Later',userInput:[],origin:null}});await assert.rejects(f.db.prepareQueuePreviewContext(f.intent,f.source(),new Waiting()),error=>error instanceof Flow&&error.kind==='fail'&&error.failure.error.kind==='Domain'&&error.failure.error.reason.code==='Conflict');assert.deepEqual(await f.counts(observer),[0,0,0]);assert.equal((await f.queue()).preparing(),null);await observer.close();await f.close();
});
test('native_pause_rollback_failure_fences_queue_and_never_returns_input',async()=>{
 const f=await PreviewFixture.create();await f.db.withGuard(async guard=>{guard.raw.authorizer({default:'allow',deny:[{action:sqlite3.TRANSACTION,arg1:'ROLLBACK'}]});});await assert.rejects(f.db.prepareQueuePreviewContext(f.intent,f.source(),new Waiting()),error=>error instanceof Flow&&error.kind==='fail'&&error.failure.error.kind==='Unknown'&&error.failure.error.diagnostic().phase==='rollback');await assert.rejects(f.db.lock());const observer=await f.observer();assert.deepEqual(await f.counts(observer),[0,0,0]);await observer.close();await f.db.raw.run(async sql=>{sql.authorizer(null);if(sql.inTransaction)await sql.exec('rollback');});await f.close();
});
