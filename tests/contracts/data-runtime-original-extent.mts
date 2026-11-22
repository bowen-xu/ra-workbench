// Original refs: src/extent/tests.rs; src/extent/file_system/io_tests.rs.
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {mkdtemp, mkdir, stat, writeFile, readdir} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {Account} from '../../packages/data-runtime/src/extent.mts';
import {LogIoCounters} from '../../packages/data-runtime/src/io-counters.mts';
import {ExtentFileSystem, ExtentWriter} from '../../packages/data-runtime/src/extent/file-system.mts';
import {NativeFileSystem, NativeHandle, NativeWriter, writeAll} from './data-runtime-native-filesystem.mts';
const root = fileURLToPath(new URL('../../.tmp/stages-3/original-extent/',import.meta.url)); await mkdir(root,{recursive:true});
async function directory(): Promise<string> {return mkdtemp(path.join(root,'case-'));}
async function setup(root: string) {return new ExtentFileSystem(new NativeFileSystem(),await Account.inventory(root,1048576n,131072n),new LogIoCounters());}

test('unlink_keeps_open_readers_charged_and_rename_does_not_duplicate_extent',async () => {
  const dir=await directory();const fs=await setup(dir);const a=path.join(dir,'a');const b=path.join(dir,'b');
  const handle=await fs.create(a);const writer=await fs.newWriter(handle);await writeAll(writer,Buffer.alloc(1024,1));await writer.close();
  await fs.rename(a,b);await assert.rejects(fs.rename(a,path.join(dir,'failed')));
  const reopened=await fs.open(b,'read');assert.equal(fs.account.usage().managedFileExtentBytes,1024n);
  const reader=await fs.newReader(reopened);await reopened.close();await handle.close();await fs.delete(b);
  assert.equal(fs.account.usage().managedFileExtentBytes,1024n);await reader.close();assert.equal(fs.account.usage().managedFileExtentBytes,0n);
});
test('truncate_releases_only_after_actual_success_and_reopen_rebuilds_the_account',async () => {
  const dir=await directory();let fs=await setup(dir);const filename=path.join(dir,'a');const handle=await fs.create(filename);const writer=await fs.newWriter(handle);
  await writeAll(writer,Buffer.alloc(1024,2));const readonly=await fs.open(filename,'read');await assert.rejects(readonly.truncate(7n));
  assert.equal(fs.account.usage().managedFileExtentBytes,1024n);await writer.truncate(7n);assert.equal(fs.account.usage().managedFileExtentBytes,7n);
  await writer.seek({kind:'start',offset:7n});await writeAll(writer,Buffer.from('more'));assert.equal(fs.account.usage().managedFileExtentBytes,11n);
  await writer.close();await handle.close();await readonly.close();fs=await setup(dir);assert.equal(fs.account.usage().managedFileExtentBytes,11n);
});
test('reservation_denial_has_no_file_side_effects_and_maintenance_uses_protected_slack',async () => {
  const dir=await directory();const account=await Account.inventory(dir,262144n,131072n);
  assert.throws(()=>account.reserve(131072n,'admission'));assert.equal((await readdir(dir)).length,0);
  const reservation=account.reserve(131072n,'maintenance');assert.equal(account.usage().reservedBytes,196608n);reservation.close();assert.equal(account.usage().reservedBytes,65536n);
});
test('tracked_rename_rejection_keeps_the_source_ledger_entry',async()=>{
  const dir=await directory(),source=path.join(dir,'source'),target=path.join(dir,'target');await writeFile(source,Buffer.alloc(17));await writeFile(target,Buffer.alloc(23));
  const account=await Account.inventory(dir,1048576n,131072n);assert.throws(()=>account.rename(source,target),/replaced a tracked file/);
  assert.equal(account.usage().managedFileExtentBytes,40n);account.unlink(source);account.unlink(target);assert.equal(account.usage().managedFileExtentBytes,0n);
});
test('filesystem_rename_validates_the_target_before_moving_physical_bytes',async()=>{
  const dir=await directory(),fs=await setup(dir),source=path.join(dir,'source'),target=path.join(dir,'target');
  const sourceHandle=await fs.create(source),targetHandle=await fs.create(target);await sourceHandle.truncate(17n);await targetHandle.truncate(23n);
  await assert.rejects(fs.rename(source,target),/replaced a tracked file/);
  assert.equal((await stat(source)).size,17);assert.equal((await stat(target)).size,23);
  await sourceHandle.close();await targetHandle.close();await fs.delete(source);await fs.delete(target);
});
test('create_quota_rejection_removes_the_new_physical_file',async()=>{
  class OversizedCreateFileSystem extends NativeFileSystem {
    override async create(filename: string): Promise<NativeHandle> {const handle=await super.create(filename);await handle.truncate(1024n);return handle;}
  }
  const dir=await directory(),filename=path.join(dir,'rejected'),account=await Account.inventory(dir,65536n,0n),fs=new ExtentFileSystem(new OversizedCreateFileSystem(),account,new LogIoCounters());
  await assert.rejects(fs.create(filename)); await assert.rejects(stat(filename),{code:'ENOENT'}); assert.equal(account.usage().managedFileExtentBytes,0n);
});
test('untracked_source_cannot_replace_a_tracked_target',async()=>{
  const dir=await directory(),target=path.join(dir,'target'),source=path.join(dir,'source');await writeFile(target,Buffer.alloc(23));
  const fs=await setup(dir);await writeFile(source,Buffer.alloc(17));await assert.rejects(fs.rename(source,target),/replaced a tracked file/);
  assert.equal((await stat(source)).size,17);assert.equal((await stat(target)).size,23);fs.account.unlink(target);fs.account.unlink(source);
});
test('inventory_over_budget_preserves_existing_files',async () => {
  const dir=await directory();const filename=path.join(dir,'old');await writeFile(filename,Buffer.alloc(204800));
  await assert.rejects(Account.inventory(dir,262144n,65536n));assert.equal((await stat(filename)).size,204800);
});
test('delegated_short_writes_count_returned_bytes_but_failed_partial_bytes_stay_unknown',async () => {
  const dir=await directory();const filename=path.join(dir,'short');const delegate=new NativeFileSystem();const handle=await delegate.create(filename);
  const account=await Account.inventory(dir,1048576n,131072n);const io=new LogIoCounters();const inner=new NativeWriter(handle);inner.maxWrite=2;
  const writer=new ExtentWriter(inner,account.acquire(filename,0n),io,0n);await writeAll(writer,Buffer.from('1234567'));
  assert.equal(io.snapshot().writeCalls,4n);assert.equal(io.snapshot().writeBytes,7n);assert.equal(await writer.write(Buffer.alloc(0)),0);
  inner.failAfterPartial=true;await assert.rejects(writer.write(Buffer.from('unknown partial')));
  assert.equal(io.snapshot().writeCalls,6n);assert.equal(io.snapshot().writeBytes,7n);assert.equal(io.snapshot().writeErrors,1n);
  assert.equal((await stat(filename)).size,10);assert.ok(account.usage().managedFileExtentBytes>10n);
  const before=io.snapshot();await assert.rejects(writer.write(Buffer.alloc(2097152)));assert.deepEqual(io.snapshot(),before);
  await writer.close();await handle.close();
});
test('resize_and_allocation_are_not_reported_as_delegated_write_bytes',async () => {
  const dir=await directory();const io=new LogIoCounters();const fs=new ExtentFileSystem(new NativeFileSystem(),await Account.inventory(dir,1048576n,131072n),io);
  const filename=path.join(dir,'extent');const handle=await fs.create(filename);const writer=await fs.newWriter(handle);
  await writer.allocate(0n,1024n);await writer.truncate(512n);await handle.truncate(256n);await writer.flush();
  assert.deepEqual(io.snapshot(),new LogIoCounters().snapshot());assert.equal((await stat(filename)).size,256);await writer.close();await handle.close();
});
// Original inline extent/file_system.rs test. Both delegates really mutate a file before failing.
test('partial_io_failure_keeps_the_full_requested_extent_until_reopen',async()=>{
 class PartialFailure extends NativeWriter {override failAfterPartial=true;override async allocate(offset:bigint,size:bigint){await this.handle.truncate(offset+size/2n);throw new Error('synthetic partial allocation');}}
 for(const allocate of [false,true]){const dir=await directory(),filename=path.join(dir,'entry'),handle=await new NativeFileSystem().create(filename);const account=await Account.inventory(dir,1048576n,131072n),writer=new ExtentWriter(new PartialFailure(handle),account.acquire(filename,0n),new LogIoCounters(),0n);
 await assert.rejects(allocate?writer.allocate(0n,512n):writeAll(writer,Buffer.alloc(512,1)));assert.equal(account.usage().managedFileExtentBytes,512n);await writer.close();await handle.close();const reopened=await Account.inventory(dir,1048576n,131072n);assert.equal(reopened.usage().managedFileExtentBytes,allocate?256n:3n);}
});
