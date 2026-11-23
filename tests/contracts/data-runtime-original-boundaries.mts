// The original extent ledger is deliberately process-local. These contracts
// prove the surrounding owner boundary: a second process cannot open the
// exclusive SQLite owner, and a real OS write failure leaves an unaccepted
// suffix that can be reopened after the device failure is gone.
import assert from 'node:assert/strict';
import {execFile, spawn} from 'node:child_process';
import {mkdir, mkdtemp, rm} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {promisify} from 'node:util';
import os from 'node:os';
import path from 'node:path';
import {test} from 'node:test';
import {SqliteLog} from '../../packages/data-runtime/src/sqlite-log.mts';
import {SharedQuota} from '../../packages/data-runtime/src/shared-quota.mts';

const epoch = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const root = fileURLToPath(new URL('../../.tmp/stages-3/data-runtime-boundaries/', import.meta.url));
const childExtension = import.meta.url.endsWith('.mts') ? '.mts' : '.mjs';
const child = fileURLToPath(new URL('./data-runtime-boundaries-child' + childExtension, import.meta.url));
await mkdir(root, {recursive: true});
async function directory(): Promise<string> { return mkdtemp(path.join(root, 'case-')); }

async function childSharedAttempt(ledger: string, bytes: bigint): Promise<{reserved: boolean; quota: boolean}> {
  const childProcess = spawn(process.execPath,
    [childExtension === '.mts' ? '--experimental-transform-types' : '--no-experimental-strip-types', child,
      'shared-attempt', ledger, bytes.toString()], {stdio: ['ignore', 'pipe', 'inherit']});
  let output = '';
  childProcess.stdout.on('data', chunk => { output += String(chunk); });
  const code = await new Promise<number | null>(resolve => childProcess.once('exit', exitCode => resolve(exitCode)));
  assert.equal(code, 0);
  return JSON.parse(output.trim()) as {reserved: boolean; quota: boolean};
}

test('shared_quota_reservation_is_visible_to_a_second_process_and_releases_after_owner_close', async () => {
  const dir = await directory(), ledger = path.join(dir, 'quota.sqlite');
  const quota = await SharedQuota.open({filename: ledger, hardLimitBytes: 512n * 1024n, maintenanceReserveBytes: 0n});
  try {
    const held = await quota.reserve(300n * 1024n, 'admission');
    const denied = await childSharedAttempt(ledger, 200n * 1024n);
    assert.deepEqual(denied, {reserved: false, quota: true});
    await held.close();
    assert.deepEqual(await childSharedAttempt(ledger, 200n * 1024n), {reserved: true});
  } finally { await quota.close(); await rm(dir, {recursive: true, force: true}); }
});

test('sqlite_log_uses_shared_quota_before_a_second_process_enters_native_write', async () => {
  const dir = await directory(), ledger = path.join(dir, 'quota.sqlite'), firstFilename = path.join(dir, 'first.sqlite'), secondFilename = path.join(dir, 'second.sqlite');
  const quota = await SharedQuota.open({filename: ledger, hardLimitBytes: 280n * 1024n, maintenanceReserveBytes: 0n});
  const log = await SqliteLog.open(firstFilename, {epoch, initialize: 'fresh', sharedQuota: quota});
  try {
    await log.append(1n, Buffer.alloc(64 * 1024, 0x61), false);
    const result = await promisify(execFile)(process.execPath,
      [childExtension === '.mts' ? '--experimental-transform-types' : '--no-experimental-strip-types', child,
        'shared-log', ledger, secondFilename, epoch, String(280 * 1024), String(64 * 1024)],
      {timeout: 15000, maxBuffer: 65536});
    const observed = JSON.parse(result.stdout.trim()) as {code: string | null};
    assert.equal(observed.code, 'data_capacity_not_accepted');
  } finally { await log.close(); await quota.close(); await rm(dir, {recursive: true, force: true}); }
});

test('sqlite_backup_reserves_shared_maintenance_budget_and_reconciles_destination', async () => {
  const dir = await directory(), source = path.join(dir, 'source.sqlite'), deniedLedger = path.join(dir, 'denied-quota.sqlite');
  const deniedQuota = await SharedQuota.open({filename: deniedLedger, hardLimitBytes: 300n * 1024n, maintenanceReserveBytes: 0n});
  const first = await SqliteLog.open(source, {epoch, initialize: 'fresh', sharedQuota: deniedQuota});
  try {
    await first.append(1n, Buffer.alloc(64 * 1024, 0x61), false);
    await assert.rejects(first.backup(path.join(dir, 'denied-backup.sqlite')), /shared_log_extent_quota/u);
  } finally { await first.close(); await deniedQuota.close(); }
  const acceptedLedger = path.join(dir, 'accepted-quota.sqlite'), acceptedQuota = await SharedQuota.open({filename: acceptedLedger, hardLimitBytes: 2n * 1024n * 1024n, maintenanceReserveBytes: 0n});
  const reopened = await SqliteLog.open(source, {epoch, sharedQuota: acceptedQuota}), destination = path.join(dir, 'accepted-backup.sqlite');
  try {
    await reopened.backup(destination);
    const usage = await acceptedQuota.usage(); assert.ok(usage.managedFileExtentBytes > 0n);
  } finally { await reopened.close(); await acceptedQuota.close(); await rm(dir, {recursive: true, force: true}); }
});

test('exclusive_log_owner_prevents_a_second_process_from_bypassing_the_extent_owner', async () => {
  const dir = await directory();
  const filename = path.join(dir, 'log.sqlite');
  const log = await SqliteLog.open(filename, {epoch, initialize: 'fresh'});
  try {
    const result = await promisify(execFile)(process.execPath,
      [childExtension === '.mts' ? '--experimental-transform-types' : '--no-experimental-strip-types', child, 'owner', filename, epoch],
      {timeout: 15000, maxBuffer: 65536});
    const observed = JSON.parse(result.stdout.trim()) as {opened: boolean; code: string | null};
    assert.equal(observed.opened, false);
    assert.equal(observed.code, 'data_log_open_failed');
    assert.equal((await log.head()).position, 0n);
  } finally {
    await log.close();
    await rm(dir, {recursive: true, force: true});
  }
});

test('real_file_size_failure_keeps_the_log_unaccepted_and_reopens_cleanly', {skip: process.platform !== 'darwin'}, async () => {
  const dir = await directory();
  const filename = path.join(dir, 'log.sqlite');
  const log = await SqliteLog.open(filename, {epoch, initialize: 'fresh'});
  await log.close();
  try {
    const result = await promisify(execFile)(process.execPath,
      [childExtension === '.mts' ? '--experimental-transform-types' : '--no-experimental-strip-types', child, 'device', filename, epoch],
      {timeout: 15000, maxBuffer: 65536});
    const observed = JSON.parse(result.stdout.trim()) as {code: string | null; position: string};
    assert.equal(observed.code, 'data_commit_unknown');
    assert.equal(observed.position, '0');
    const reopened = await SqliteLog.open(filename, {epoch});
    try { assert.equal((await reopened.head()).position, 0n); }
    finally { await reopened.close(); }
  } finally {
    await rm(dir, {recursive: true, force: true});
  }
});
