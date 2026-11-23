import assert from 'node:assert/strict';
import {SharedQuota} from '@research-assistant/data-runtime';
import {WorkerConnection} from '../../src/storage/native-sqlite/worker-connection.mts';
import {sqliteLibraryResource} from '../../src/app/sqlite-library-resource.mts';

const [ledger, filename] = process.argv.slice(2);
assert.ok(ledger && filename);
const quota = await SharedQuota.open({filename: ledger, hardLimitBytes: 256n * 1024n, maintenanceReserveBytes: 0n});
let result: {ok: boolean; error: string | null};
try {
  const database = await WorkerConnection.open(filename, {
    libraryPath: sqliteLibraryResource(process.platform, process.env.RESEARCH_ASSISTANT_SQLITE_LIBRARY),
    sharedQuota: quota,
  });
  try {
    await database.exec('create table child_quota_probe(value text)');
    result = {ok: true, error: null};
  } catch (cause) {
    result = {ok: false, error: cause instanceof Error ? cause.name : String(cause)};
  } finally { await database.close(); }
} finally { await quota.close(); }
console.log(JSON.stringify(result));
