// Original refs: tests/coordinator_process.rs; tests/process_reopen.rs.
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {mkdir,mkdtemp} from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
import {spawn} from 'node:child_process';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {SqliteLog} from '../../packages/data-runtime/src/sqlite-log.mts';
import {projector,open} from './data-runtime-original-fixture.mts';
const root=fileURLToPath(new URL('../../.tmp/stages-3/original-process/',import.meta.url));await mkdir(root,{recursive:true});
async function child(mode: string,directory: string,epoch: string): Promise<void>{
 const processChild=spawn(process.execPath,[fileURLToPath(new URL('./data-runtime-original-process-child.mts',import.meta.url)),mode,directory,epoch],{stdio:['ignore','pipe','pipe']});
 let stderr='';processChild.stderr.setEncoding('utf8');processChild.stderr.on('data',value=>{stderr+=value;});
 await new Promise<void>((resolve,reject)=>{processChild.on('error',reject);processChild.on('close',(code,signal)=>code===0?resolve():reject(new Error(`child failed code=${code} signal=${signal}: ${stderr}`)));});
}
test('accepted_automatic_write_survives_process_exit_without_shutdown_or_sql_apply',async()=>{
 const dir=await mkdtemp(path.join(root,'coordinator-'));const epoch=randomUUID();await child('coordinator',dir,epoch);const fake=projector(epoch);const restored=await open(dir,fake);
 assert.deepEqual([fake.sql.position,fake.faults.allocations],[1n,0]);assert.equal(fake.sql.total,9n);await restored.close();
});
test('process_exit_without_engine_drop_recovers_every_acknowledged_small_write',async()=>{
 const dir=await mkdtemp(path.join(root,'log-'));const epoch=randomUUID();await child('log',dir,epoch);const log=await SqliteLog.open(path.join(dir,'log.sqlite'),{epoch});assert.equal((await log.head()).position,17n);assert.equal((await log.readRange(1n,17,4096)).length,17);await log.close();
});
