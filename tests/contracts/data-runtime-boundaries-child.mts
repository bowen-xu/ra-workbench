import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import koffi from 'koffi';
import {RaftLog} from '../../packages/data-runtime/src/raft-log.mts';
import {SharedQuota, SharedQuotaError} from '../../packages/data-runtime/src/shared-quota.mts';

const [mode, filename, epoch] = process.argv.slice(2);
if (mode === 'shared-attempt') {
  assert.ok(filename && epoch);
  const quota = await SharedQuota.open({filename, hardLimitBytes: 512n * 1024n, maintenanceReserveBytes: 0n});
  try {
    const reservation = await quota.reserve(BigInt(epoch), 'admission');
    await reservation.close();
    console.log(JSON.stringify({reserved: true}));
  } catch (error) {
    console.log(JSON.stringify({reserved: false, quota: error instanceof SharedQuotaError}));
  } finally { await quota.close(); }
  process.exit(0);
}
if (mode === 'shared-log') {
  const [ledger, logFilename, logEpoch, hardRaw, payloadRaw] = process.argv.slice(3);
  assert.ok(ledger && logFilename && logEpoch && hardRaw && payloadRaw);
  const hard = Number(hardRaw), payloadBytes = Number(payloadRaw);
  assert.ok(Number.isSafeInteger(hard) && Number.isSafeInteger(payloadBytes));
  const quota = await SharedQuota.open({filename: ledger, hardLimitBytes: BigInt(hard), maintenanceReserveBytes: 0n});
  let code: string | null = null;
  try {
    const log = await RaftLog.open(logFilename, {epoch: logEpoch, initialize: 'fresh', sharedQuota: quota,
      targetFileBytes: 64 * 1024, purgeThresholdBytes: 64 * 1024, rewriteThresholdBytes: 64 * 1024, maintenanceReserveBytes: 128 * 1024});
    try { await log.append(1n, randomBytes(payloadBytes), false); }
    catch (error) { code = error && typeof error === 'object' && 'code' in error ? String(error.code) : null; }
    finally { await log.close(); }
  } catch (error) { code = error && typeof error === 'object' && 'code' in error ? String(error.code) : null; }
  finally { await quota.close(); }
  console.log(JSON.stringify({code}));
  process.exit(0);
}
assert.ok((mode === 'owner' || mode === 'device') && filename && epoch);

if (mode === 'owner') {
  try {
    const log = await RaftLog.open(filename, {epoch});
    await log.close();
    console.log(JSON.stringify({opened: true}));
  } catch (error) {
    console.log(JSON.stringify({opened: false,
      code: error && typeof error === 'object' && 'code' in error ? error.code : null}));
  }
} else {
  assert.equal(process.platform, 'darwin');
  const system = koffi.load('/usr/lib/libSystem.B.dylib');
  const Limit = koffi.struct({current: 'uint64_t', maximum: 'uint64_t'});
  const get = system.func('getrlimit', 'int', ['int', koffi.out(koffi.pointer(Limit))]);
  const set = system.func('setrlimit', 'int', ['int', koffi.pointer(Limit)]);
  const original: {current: number | bigint; maximum: number | bigint} = {current: 0, maximum: 0};
  assert.equal(get(1, original), 0);
  const log = await RaftLog.open(filename, {epoch});
  let code: unknown;
  try {
    assert.equal(set(1, {current: 16384n, maximum: original.maximum}), 0);
    try {
      await log.append(1n, randomBytes(262144), true);
    } catch (error) {
      code = error && typeof error === 'object' && 'code' in error ? error.code : null;
    }
  } finally {
    assert.equal(set(1, original), 0);
    await log.close();
  }
  const reopened = await RaftLog.open(filename, {epoch});
  try {
    console.log(JSON.stringify({code, position: (await reopened.head()).position.toString()}));
  } finally {
    await reopened.close();
  }
}
