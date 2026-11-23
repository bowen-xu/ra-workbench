import assert from 'node:assert/strict';
import {SharedQuota} from '@research-assistant/data-runtime';

const ledger = process.argv[2];
assert.ok(ledger);
const quota = await SharedQuota.open({filename: ledger, hardLimitBytes: 1024n * 1024n, maintenanceReserveBytes: 128n * 1024n});
try {
  const reservation = await quota.reserve(16n * 1024n, 'admission');
  try {console.log(JSON.stringify({ok: true}));}
  finally {await reservation.close();}
} finally {await quota.close();}
