import assert from 'node:assert/strict';
import {SharedQuota} from '@research-assistant/data-runtime';

const ledger = process.argv[2];
assert.ok(ledger);
const quota = await SharedQuota.open({filename: ledger, hardLimitBytes: 256n * 1024n, maintenanceReserveBytes: 0n});
const reservation = await quota.reserve(80n * 1024n, 'admission');
console.log(JSON.stringify({ok: true, id: reservation.id}));
// Deliberately abandon the live SQLite connection and reservation row. The
// next owner must prune it using the recorded PID/lease rather than a normal
// release path.
process.exit(0);
