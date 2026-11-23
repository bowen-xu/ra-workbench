import assert from 'node:assert/strict';
import {stat} from 'node:fs/promises';
import koffi from 'koffi';
import {SharedQuota} from '@research-assistant/data-runtime';
import {WorkerConnection} from '../../src/storage/native-sqlite/worker-connection.mts';
import {sqliteLibraryResource} from '../../src/app/sqlite-library-resource.mts';

const [ledger, source, destination] = process.argv.slice(2);
assert.ok(ledger && source && destination);
assert.equal(process.platform, 'darwin');
const system = koffi.load('/usr/lib/libSystem.B.dylib');
const Limit = koffi.struct({current: 'uint64_t', maximum: 'uint64_t'});
const get = system.func('getrlimit', 'int', ['int', koffi.out(koffi.pointer(Limit))]);
const set = system.func('setrlimit', 'int', ['int', koffi.pointer(Limit)]);
const original: {current: number | bigint; maximum: number | bigint} = {current: 0, maximum: 0};
assert.equal(get(1, original), 0);
const quota = await SharedQuota.open({filename: ledger, hardLimitBytes: 16n * 1024n * 1024n, maintenanceReserveBytes: 1024n * 1024n});
const database = await WorkerConnection.open(source, {
  libraryPath: sqliteLibraryResource(process.platform, process.env.RESEARCH_ASSISTANT_SQLITE_LIBRARY),
  sharedQuota: quota,
});
let code: string | null = null;
let beforeFinishReserved = 'unknown', afterFinishReserved = 'unknown';
try {
  const backup = database.backup(destination);
  try {
    assert.equal(set(1, {current: 16384n, maximum: original.maximum}), 0);
    try { while (!await backup.step(1)) { /* bounded failure injection */ } }
    catch (cause) { code = cause && typeof cause === 'object' && 'code' in cause ? String(cause.code) : String(cause); }
  } finally {
    beforeFinishReserved = (await quota.usage()).reservedBytes.toString();
    assert.equal(set(1, original), 0);
    await backup.finish().catch(() => undefined);
    afterFinishReserved = (await quota.usage()).reservedBytes.toString();
  }
} finally {
  await database.close();
  const usage = await quota.usage();
  let destinationBytes = 0n; try {destinationBytes = BigInt((await stat(destination)).size);} catch {}
  console.log(JSON.stringify({code, beforeFinishReserved, afterFinishReserved, reservedBytes: usage.reservedBytes.toString(), destinationBytes: destinationBytes.toString()}));
  await quota.close();
}
