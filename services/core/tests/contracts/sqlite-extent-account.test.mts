import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {mkdtemp, rm, stat} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {test} from 'node:test';
import {Account, QuotaFailure, SharedQuota} from '@research-assistant/data-runtime';
import {sqliteLibraryResource} from '../../src/app/sqlite-library-resource.mts';
import {WorkerConnection} from '../../src/storage/native-sqlite/worker-connection.mts';
import {NativeConnection} from '../../src/storage/native-sqlite/connection.mts';

async function runSharedQuotaChild(ledger: string, filename: string): Promise<{ok: boolean; error: string | null}> {
  const child = spawn(process.execPath, ['--no-experimental-strip-types', fileURLToPath(new URL('./sqlite-shared-quota-child.mjs', import.meta.url)), ledger, filename], {
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stdout = '', stderr = '';
  child.stdout.on('data', value => {stdout += String(value);}); child.stderr.on('data', value => {stderr += String(value);});
  const code = await new Promise<number | null>((resolve, reject) => {child.once('error', reject); child.once('close', resolve);});
  assert.equal(code, 0, stderr || stdout);
  return JSON.parse(stdout.trim()) as {ok: boolean; error: string | null};
}

async function runSharedQuotaOpenChild(ledger: string): Promise<void> {
  const child = spawn(process.execPath, ['--no-experimental-strip-types', fileURLToPath(new URL('./shared-quota-open-child.mjs', import.meta.url)), ledger], {
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stdout = '', stderr = '';
  child.stdout.on('data', value => {stdout += String(value);}); child.stderr.on('data', value => {stderr += String(value);});
  const code = await new Promise<number | null>((resolve, reject) => {child.once('error', reject); child.once('close', resolve);});
  assert.equal(code, 0, stderr || stdout);
  assert.deepEqual(JSON.parse(stdout.trim()), {ok: true});
}

async function runSharedQuotaStressChild(ledger: string): Promise<{ok: boolean; error?: string}> {
  const child = spawn(process.execPath, ['--no-experimental-strip-types', fileURLToPath(new URL('./sqlite-shared-quota-stress-child.mjs', import.meta.url)), ledger], {
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stdout = '', stderr = '';
  child.stdout.on('data', value => {stdout += String(value);}); child.stderr.on('data', value => {stderr += String(value);});
  const code = await new Promise<number | null>((resolve, reject) => {child.once('error', reject); child.once('close', resolve);});
  assert.equal(code, 0, stderr || stdout);
  return JSON.parse(stdout.trim()) as {ok: boolean; error?: string};
}

async function runSharedQuotaCrashChild(ledger: string): Promise<void> {
  const child = spawn(process.execPath, ['--no-experimental-strip-types', fileURLToPath(new URL('./sqlite-shared-quota-crash-child.mjs', import.meta.url)), ledger], {
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stdout = '', stderr = '';
  child.stdout.on('data', value => {stdout += String(value);}); child.stderr.on('data', value => {stderr += String(value);});
  const code = await new Promise<number | null>((resolve, reject) => {child.once('error', reject); child.once('close', resolve);});
  assert.equal(code, 0, stderr || stdout);
  assert.equal(JSON.parse(stdout.trim()).ok, true);
}

async function runSharedBackupFailureChild(ledger: string, source: string, destination: string): Promise<{code: string | null; reservedBytes: string; destinationBytes: string}> {
  const child = spawn(process.execPath, ['--no-experimental-strip-types', fileURLToPath(new URL('./sqlite-shared-backup-failure-child.mjs', import.meta.url)), ledger, source, destination], {
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stdout = '', stderr = '';
  child.stdout.on('data', value => {stdout += String(value);}); child.stderr.on('data', value => {stderr += String(value);});
  const code = await new Promise<number | null>((resolve, reject) => {child.once('error', reject); child.once('close', resolve);});
  assert.equal(code, 0, stderr || stdout);
  return JSON.parse(stdout.trim()) as {code: string | null; reservedBytes: string; destinationBytes: string};
}


test('worker SQL owner reconciles the database main file with the shared extent account', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'ra-sqlite-extent-'));
  const filename = path.join(root, 'database.sqlite');
  const account = await Account.inventoryFiles([filename, filename + '-wal', filename + '-shm'], 1024n * 1024n, 128n * 1024n);
  const database = await WorkerConnection.open(filename, {libraryPath: sqliteLibraryResource(process.platform, process.env.RESEARCH_ASSISTANT_SQLITE_LIBRARY), extentAccount: account});
  try {
    await database.exec('create table extent_probe(value text);');
    await database.run('insert into extent_probe values(?1)', 'physical extent');
    const mainFile = BigInt((await stat(filename)).size);
    assert.ok(mainFile > 0n);
    assert.ok(account.usage().managedFileExtentBytes >= mainFile);
  } finally {await database.close(); await rm(root, {recursive: true, force: true});}
});

test('worker backup peer reconciles destination growth through the shared extent account', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'ra-sqlite-backup-extent-'));
  const filename = path.join(root, 'database.sqlite'), destination = path.join(root, 'backup.sqlite');
  const account = await Account.inventoryFiles([filename, filename + '-wal', filename + '-shm'], 16n * 1024n * 1024n, 1024n * 1024n);
  const database = await WorkerConnection.open(filename, {libraryPath: sqliteLibraryResource(process.platform, process.env.RESEARCH_ASSISTANT_SQLITE_LIBRARY), extentAccount: account});
  try {
    await database.exec('pragma journal_mode=wal; create table backup_probe(value text);'); await database.run('insert into backup_probe values(?1)', 'worker backup');
    const backup = database.backup(destination); try {while (!await backup.step(1)) { /* bounded physical copy */ }} finally {await backup.finish();}
    const bytes = BigInt((await stat(destination)).size); assert.ok(bytes > 0n); assert.ok(account.usage().managedFileExtentBytes >= bytes); assert.ok(account.usage().managedFiles >= 2);
  } finally {await database.close(); await rm(root, {recursive: true, force: true});}
});

test('worker backup reserves and reconciles the cross-process maintenance quota', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'ra-sqlite-shared-backup-'));
  const filename = path.join(root, 'database.sqlite'), destination = path.join(root, 'backup.sqlite'), ledger = path.join(root, 'quota.sqlite');
  const quota = await SharedQuota.open({filename: ledger, hardLimitBytes: 16n * 1024n * 1024n, maintenanceReserveBytes: 1024n * 1024n});
  const database = await WorkerConnection.open(filename, {libraryPath: sqliteLibraryResource(process.platform, process.env.RESEARCH_ASSISTANT_SQLITE_LIBRARY), sharedQuota: quota});
  try {
    await database.exec('create table shared_backup_probe(value text);');
    await database.run('insert into shared_backup_probe values(?1)', 'shared worker backup');
    const backup = database.backup(destination);
    try {while (!await backup.step(1)) { /* bounded physical copy */ }} finally {await backup.finish();}
    const usage = await quota.usage();
    assert.ok(usage.managedFileExtentBytes >= BigInt((await stat(destination)).size));
    assert.equal(usage.reservedBytes, 64n * 1024n);
  } finally {await database.close(); await quota.close(); await rm(root, {recursive: true, force: true});}
});

test('worker SQL owner reserves SharedQuota before a native mutation', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'ra-sqlite-shared-write-'));
  const filename = path.join(root, 'database.sqlite'), ledger = path.join(root, 'quota.sqlite');
  const quota = await SharedQuota.open({filename: ledger, hardLimitBytes: 256n * 1024n, maintenanceReserveBytes: 64n * 1024n});
  const database = await WorkerConnection.open(filename, {libraryPath: sqliteLibraryResource(process.platform, process.env.RESEARCH_ASSISTANT_SQLITE_LIBRARY), sharedQuota: quota});
  try {
    await assert.rejects(database.exec(`create table shared_quota_probe(value text); -- ${'x'.repeat(100_000)}`), cause => cause instanceof Error && cause.name === 'SharedQuotaError');
    assert.equal((await quota.usage()).managedFileExtentBytes, 0n);
  } finally {await database.close(); await quota.close(); await rm(root, {recursive: true, force: true});}
});

test('independent Node process cannot bypass a held SharedQuota admission reservation', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'ra-sqlite-shared-child-'));
  const filename = path.join(root, 'database.sqlite'), ledger = path.join(root, 'quota.sqlite');
  const quota = await SharedQuota.open({filename: ledger, hardLimitBytes: 256n * 1024n, maintenanceReserveBytes: 0n});
  const owner = await WorkerConnection.open(filename, {libraryPath: sqliteLibraryResource(process.platform, process.env.RESEARCH_ASSISTANT_SQLITE_LIBRARY), sharedQuota: quota});
  try {
    await owner.exec('create table existing(value text)'); await owner.close();
    const held = await quota.reserve(180n * 1024n, 'admission');
    try {
      assert.deepEqual(await runSharedQuotaChild(ledger, filename), {ok: false, error: 'SharedQuotaError'});
    } finally {await held.close();}
  } finally {if (owner.open) await owner.close(); await quota.close(); await rm(root, {recursive: true, force: true});}
});

test('independent SharedQuota owners serialize first-open schema creation', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'ra-shared-quota-open-race-'));
  const ledger = path.join(root, 'quota.sqlite');
  try {
    await Promise.all(Array.from({length: 8}, () => runSharedQuotaOpenChild(ledger)));
    const quota = await SharedQuota.open({filename: ledger, hardLimitBytes: 1024n * 1024n, maintenanceReserveBytes: 128n * 1024n});
    try {assert.equal((await quota.usage()).reservedBytes, 64n * 1024n);}
    finally {await quota.close();}
  } finally {await rm(root, {recursive: true, force: true});}
});

test('independent SharedQuota owners never over-admit a concurrent hard-quota reservation', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'ra-shared-quota-stress-'));
  const ledger = path.join(root, 'quota.sqlite');
  try {
    const results = await Promise.all(Array.from({length: 8}, () => runSharedQuotaStressChild(ledger)));
    assert.equal(results.filter(result => result.ok).length, 2);
    assert.equal(results.filter(result => result.error === 'SharedQuotaError').length, 6);
    const quota = await SharedQuota.open({filename: ledger, hardLimitBytes: 256n * 1024n, maintenanceReserveBytes: 0n});
    try {assert.equal((await quota.usage()).reservedBytes, 64n * 1024n);}
    finally {await quota.close();}
  } finally {await rm(root, {recursive: true, force: true});}
});

test('new SharedQuota owner prunes a reservation abandoned by a crashed process', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'ra-shared-quota-crash-'));
  const ledger = path.join(root, 'quota.sqlite');
  try {
    await runSharedQuotaCrashChild(ledger);
    const quota = await SharedQuota.open({filename: ledger, hardLimitBytes: 256n * 1024n, maintenanceReserveBytes: 0n});
    try {assert.equal((await quota.usage()).reservedBytes, 64n * 1024n);}
    finally {await quota.close();}
  } finally {await rm(root, {recursive: true, force: true});}
});

test('worker backup releases SharedQuota and reopens after a real macOS file-size failure', {skip: process.platform !== 'darwin'}, async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'ra-sqlite-shared-backup-failure-'));
  const source = path.join(root, 'source.sqlite'), destination = path.join(root, 'destination.sqlite'), ledger = path.join(root, 'quota.sqlite');
  const quota = await SharedQuota.open({filename: ledger, hardLimitBytes: 16n * 1024n * 1024n, maintenanceReserveBytes: 1024n * 1024n});
  const database = await WorkerConnection.open(source, {libraryPath: sqliteLibraryResource(process.platform, process.env.RESEARCH_ASSISTANT_SQLITE_LIBRARY), sharedQuota: quota});
  try {
    await database.exec('pragma journal_mode=delete; pragma synchronous=full; create table failure_probe(value blob)');
    await database.run('insert into failure_probe values(?1)', Buffer.alloc(128 * 1024, 0x61));
  } finally {await database.close(); await quota.close();}
  const result = await runSharedBackupFailureChild(ledger, source, destination);
  assert.ok(result.code === 'SQLITE_IOERR' || result.code === 'SQLITE_FULL' || result.code === 'SQLITE_IOERR_WRITE');
  assert.equal(result.reservedBytes, (64n * 1024n).toString(), JSON.stringify(result));
  const reopenedQuota = await SharedQuota.open({filename: ledger, hardLimitBytes: 16n * 1024n * 1024n, maintenanceReserveBytes: 1024n * 1024n});
  const reopened = await WorkerConnection.open(source, {libraryPath: sqliteLibraryResource(process.platform, process.env.RESEARCH_ASSISTANT_SQLITE_LIBRARY), sharedQuota: reopenedQuota});
  try {assert.equal((await reopened.get<{count: number | bigint}>('select count(*) as count from failure_probe'))?.count, 1);}
  finally {await reopened.close(); await reopenedQuota.close(); await rm(root, {recursive: true, force: true});}
});

test('worker backup releases SharedQuota after an invalid destination failure', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'ra-sqlite-shared-backup-invalid-'));
  const source = path.join(root, 'source.sqlite'), destination = path.join(root, 'missing-parent', 'destination.sqlite'), ledger = path.join(root, 'quota.sqlite');
  const quota = await SharedQuota.open({filename: ledger, hardLimitBytes: 16n * 1024n * 1024n, maintenanceReserveBytes: 1024n * 1024n});
  const database = await WorkerConnection.open(source, {libraryPath: sqliteLibraryResource(process.platform, process.env.RESEARCH_ASSISTANT_SQLITE_LIBRARY), sharedQuota: quota});
  try {
    await database.exec('create table invalid_destination_probe(value text)'); await database.run('insert into invalid_destination_probe values(?1)', 'retained');
    const backup = database.backup(destination);
    try {await assert.rejects(backup.step(1));} finally {await backup.finish().catch(() => undefined);}
    assert.equal((await quota.usage()).reservedBytes, 64n * 1024n);
  } finally {await database.close(); await quota.close();}
  const reopenedQuota = await SharedQuota.open({filename: ledger, hardLimitBytes: 16n * 1024n * 1024n, maintenanceReserveBytes: 1024n * 1024n});
  const reopened = await WorkerConnection.open(source, {libraryPath: sqliteLibraryResource(process.platform, process.env.RESEARCH_ASSISTANT_SQLITE_LIBRARY), sharedQuota: reopenedQuota});
  try {assert.equal((await reopened.get<{count: number}>('select count(*) as count from invalid_destination_probe'))?.count, 1);}
  finally {await reopened.close(); await reopenedQuota.close(); await rm(root, {recursive: true, force: true});}
});


test('shared extent account admits overlapping SQLite and log reservations', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'ra-sqlite-extent-reservations-'));
  const account = await Account.inventoryFiles([], 1024n * 1024n, 128n * 1024n);
  const first = account.reserve(64n * 1024n, 'admission'), second = account.reserve(64n * 1024n, 'admission');
  try {assert.ok(account.usage().reservedBytes >= 128n * 1024n);}
  finally {second.close(); first.close(); await rm(root, {recursive: true, force: true});}
  assert.equal(account.usage().reservedBytes, 64n * 1024n);
});

test('worker SQL owner rejects an oversized mutation before native execution', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'ra-sqlite-extent-quota-'));
  const filename = path.join(root, 'database.sqlite');
  const account = await Account.inventoryFiles([filename, filename + '-wal', filename + '-shm'], 256n * 1024n, 64n * 1024n);
  const database = await WorkerConnection.open(filename, {libraryPath: sqliteLibraryResource(process.platform, process.env.RESEARCH_ASSISTANT_SQLITE_LIBRARY), extentAccount: account});
  try {await assert.rejects(database.exec(`create table quota_probe(value text); -- ${'x'.repeat(100_000)}`), cause => cause instanceof QuotaFailure);}
  finally {await database.close(); await rm(root, {recursive: true, force: true});}
});

test('direct native SQL owner also rejects an oversized mutation before execution', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'ra-native-extent-quota-'));
  const filename = path.join(root, 'database.sqlite');
  const account = await Account.inventoryFiles([filename, filename + '-wal', filename + '-shm'], 256n * 1024n, 64n * 1024n);
  const database = await NativeConnection.open(filename, {libraryPath: sqliteLibraryResource(process.platform, process.env.RESEARCH_ASSISTANT_SQLITE_LIBRARY), extentAccount: account});
  try {await assert.rejects(database.exec(`create table quota_probe(value text); -- ${'x'.repeat(100_000)}`), cause => cause instanceof QuotaFailure);}
  finally {await database.close(); await rm(root, {recursive: true, force: true});}
});

test('direct native run does not double-reserve its statement admission', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'ra-native-extent-run-'));
  const filename = path.join(root, 'database.sqlite');
  const account = await Account.inventoryFiles([filename, filename + '-wal', filename + '-shm'], 180n * 1024n, 0n);
  const database = await NativeConnection.open(filename, {libraryPath: sqliteLibraryResource(process.platform, process.env.RESEARCH_ASSISTANT_SQLITE_LIBRARY), extentAccount: account});
  try {await database.run('create table quota_probe(value text)');}
  finally {await database.close(); await rm(root, {recursive: true, force: true});}
});
