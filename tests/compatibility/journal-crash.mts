import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {mkdir, rm, writeFile} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {openFixture} from './journal-fixture.mts';

const directory = fileURLToPath(new URL('../../.tmp/stages-1-2/journal-crash/', import.meta.url));
await rm(directory, {recursive: true, force: true});
await mkdir(directory, {recursive: true});
const phases = ['accepted', 'device', 'beforeAppend', 'afterAppendCommit', 'beforeSyncCommit', 'afterSyncCommit',
  'afterProjectionData', 'beforeProjectionCommit', 'afterProjectionCommit', 'beforeCompactCommit', 'afterCompactCommit',
  'afterPreparing', 'afterLog'];
const results: {phase: string; accepted: string; materialized: string; receipts: number}[] = [];
for (const phase of phases) {
  const target = path.join(directory, phase);
  const extension = import.meta.url.endsWith('.mts') ? '.mts' : '.mjs';
  const loading = process.execArgv.filter(value => /^--(?:no-)?experimental-(?:strip|transform)-types$/u.test(value));
  const child = spawn(process.execPath, [...loading, fileURLToPath(new URL('./journal-crash-child' + extension, import.meta.url)), target, phase],
    {stdio: ['ignore', 'pipe', 'pipe']});
  let output = '';
  let errorOutput = '';
  child.stderr.setEncoding('utf8').on('data', chunk => {errorOutput += String(chunk);});
  const finished = new Promise<void>((resolve, reject) => {
    const timeout = setTimeout(() => {child.kill('SIGKILL'); reject(new Error(`crash boundary timeout ${phase} ${errorOutput}`));}, 15000);
    child.once('error', cause => {clearTimeout(timeout); reject(cause);});
    child.stdout.setEncoding('utf8').on('data', chunk => {
      output += String(chunk);
      if (output.includes('CRASH_BOUNDARY')) child.kill('SIGKILL');
    });
    child.once('exit', (exitCode, signal) => {
      clearTimeout(timeout);
      if (signal === 'SIGKILL' && output.includes('CRASH_BOUNDARY')) resolve();
      else reject(new Error(`unexpected child exit ${phase} ${exitCode} ${signal} ${errorOutput}`));
    });
  });
  await finished;
  const fixture = await openFixture(target, {coordinator: {replayBatchRecords: 7}});
  const state = await fixture.owner.inspect();
  const expected = ['beforeAppend', 'afterPreparing', 'afterLog'].includes(phase) ? 0 : phase === 'accepted' || phase === 'device' ? 64 : 1;
  assert.equal(state.accepted.position, BigInt(expected));
  assert.equal(state.materialized, BigInt(expected));
  const receipts = Number((await fixture.projector.database.get('select count(*) as count from receipts'))?.count);
  assert.equal(receipts, expected);
  const expectedBody = Array.from({length: expected}, (_, index) => `fragment-${index + 1}\u0000合成🙂`).join('');
  const body = await fixture.projector.database.get('select body from messages where id=?', 'message');
  assert.equal(body?.body ?? '', expectedBody);
  const rows = await fixture.projector.database.all('select position,ordinal from logical_journal order by position');
  assert.equal(rows.length, expected);
  for (let index = 0; index < rows.length; index++) assert.equal(rows[index]?.ordinal, index + 1);
  results.push({phase, accepted: state.accepted.position.toString(), materialized: state.materialized.toString(), receipts});
  await fixture.owner.close();
  await fixture.projector.database.close();
}
await writeFile(path.join(directory, 'result.json'), JSON.stringify({node: process.version, platform: process.platform,
  termination: 'SIGKILL after native transaction boundaries', results, powerLossTested: false}, null, 2) + '\n');
console.log(JSON.stringify({count: results.length, results}));
