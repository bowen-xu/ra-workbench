import assert from 'node:assert/strict';
import {SharedQuota, SharedQuotaError} from '@research-assistant/data-runtime';

const ledger = process.argv[2];
assert.ok(ledger);
const quota = await SharedQuota.open({filename: ledger, hardLimitBytes: 256n * 1024n, maintenanceReserveBytes: 0n});
let reservation;
try {
  try {reservation = await quota.reserve(80n * 1024n, 'admission');}
  catch (cause) {
    if (!(cause instanceof SharedQuotaError)) throw cause;
    console.log(JSON.stringify({ok: false, error: cause.name}));
    process.exitCode = 0;
  }
  if (reservation !== undefined) {
    console.log(JSON.stringify({ok: true}));
    await new Promise(resolve => setTimeout(resolve, 5000));
    await reservation.close();
  }
} finally {await quota.close();}
