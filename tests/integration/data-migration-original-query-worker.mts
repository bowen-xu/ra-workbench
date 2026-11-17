// Direct port: storage_query.rs inline tests. Off-caller execution assertions remain required.
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {readFile,writeFile} from 'node:fs/promises';
import path from 'node:path';
import {setImmediate as yieldNow} from 'node:timers/promises';
import sqlite3 from '@appthreat/sqlite3';
import {AppStore} from '../../services/core/src/storage/app-store.mts';
import {StorageError} from '../../services/core/src/storage/error.mts';
import {NotesCommandError} from '../../services/core/src/notes/commands.mts';
import {CommandError as StructuredResourceCommandError} from '../../services/core/src/structured-resources/commands.mts';
import {upgradeFilename} from './data-migration-original-upgrade-fixture.mts';
test('contended_query_yields_and_reads_committed_state_on_worker',async()=>{
 const root=path.dirname(await upgradeFilename()),sql=await sqlite3.open(':memory:'),store=await AppStore.forTest(sql,path.join(root,'objects'));await store.sharedAgentConnection().withGuard(guard=>guard.raw.exec("create table sample(value text);insert into sample values('before');"));const held=await store.connection();let completed=false;const query=store.query(async db=>{const {isMainThread}=await import('node:worker_threads');assert.equal(isMainThread,false,'query callback must execute off the caller thread');return (await db.get('select value from sample'))!.value;}).then(value=>{completed=true;return value;});await yieldNow();assert.equal(completed,false,'database contention must yield to the caller');await held.raw.run("update sample set value='after'");await held.close();assert.equal(await query,'after');await sql.close();
});
test('file_operation_waits_for_bibliography_lock_off_caller_thread',async()=>{
 const root=path.dirname(await upgradeFilename()),filename=path.join(root,'main.tex');await writeFile(filename,'before');const sql=await sqlite3.open(':memory:'),store=await AppStore.forTest(sql,path.join(root,'objects')),held=await store.bibliographyIo();let completed=false;const operation=store.blocking(async store=>{const {isMainThread}=await import('node:worker_threads');assert.equal(isMainThread,false,'finite blocking callback must execute off caller thread');const io=await store.bibliographyIo(),db=await store.connection();try{return await readFile(filename,'utf8');}finally{await db.close();io.release();}}).then(value=>{completed=true;return value;});await yieldNow();assert.equal(completed,false);await writeFile(filename,'committed');held.release();assert.equal(await operation,'committed');await sql.close();
});
test('query_keeps_original_errors_and_reports_worker_failure',async()=>{
 const root=path.dirname(await upgradeFilename()),sql=await sqlite3.open(':memory:'),store=await AppStore.forTest(sql,path.join(root,'objects'));await assert.rejects(store.query(async db=>{await db.run('select * from missing_table');}),error=>error instanceof StorageError&&error.kind==='Database');await assert.rejects(store.query(async()=>{throw new Error('synthetic worker failure');}),error=>error instanceof StorageError&&error.kind==='QueryWorker'&&String(error).includes('synthetic worker failure'));
 const cause='synthetic worker failure';for(const error of [NotesCommandError.from(new StorageError('QueryWorker',cause)),StructuredResourceCommandError.from(new StorageError('QueryWorker',cause))]){const wire=error.toJSON();assert.equal(wire.code,'db_query_worker_failed');assert.ok(wire.message.includes(cause));}await sql.close();
});
