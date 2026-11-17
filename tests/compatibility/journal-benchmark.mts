import assert from 'node:assert/strict';
import {mkdir, rm, stat, writeFile} from 'node:fs/promises';
import path from 'node:path';
import {performance} from 'node:perf_hooks';
import {fileURLToPath} from 'node:url';
import {commandFingerprint} from '../../packages/data-runtime/src/codec.mts';
import {makeCommand, openFixture} from './journal-fixture.mts';
import {processIo} from './journal-io.mts';

const directory = fileURLToPath(new URL('../../.tmp/stages-1-2/journal-benchmark/', import.meta.url));
await rm(directory, {recursive: true, force: true});
await mkdir(directory, {recursive: true});
interface Measurement {
  round: number; mode: string; workload: string; queryEvery: number; processWriteBytes: number;
  windowMs: number; bodyUpdates: number; sqlCommits: number; queryMedianMs: number;
  logicalBytes: number; logExtentBytes: number; projectionWalBytes: number;
}
const measurements: Measurement[] = [];
for (let round = 1; round <= 3; round++) {
  for (const largePrefix of [false, true]) {
    for (const queryEvery of [0, 128]) {
      for (const mode of ['legacy', 'sqlite-wal'] as const) {
        const workload = largePrefix ? '1MiB-prefix-128KiB-stream' : '128KiB-stream';
        const target = path.join(directory, `${round}-${workload}-${queryEvery}-${mode}`);
        const fixture = await openFixture(target);
        const epoch = (await fixture.projector.state()).epoch;
        const fragments = Array.from({length: 1024}, () => 'x'.repeat(128));
        const commands = [...(largePrefix ? [makeCommand(1, 'T'.repeat(1024 * 1024), 'tool-result')] : []),
          ...fragments.map((text, index) => makeCommand(index + 1, text))];
        const queries: number[] = [];
        const before = await processIo();
        const started = performance.now();
        let logicalBytes = 0;
        for (let index = 0; index < commands.length; index++) {
          const command = commands[index];
          assert.ok(command);
          logicalBytes += Buffer.byteLength(command.text);
          if (mode === 'legacy') {
            const admission = await fixture.projector.validate(command, []);
            await fixture.projector.applyBatch([{epoch, position: BigInt(index + 1), operationId: command.operationId,
              fingerprint: commandFingerprint(command).fingerprint, command, result: admission.result}]);
          } else {
            await fixture.owner.write(command);
          }
          if (queryEvery !== 0 && (index + 1) % queryEvery === 0) {
            const queryStarted = performance.now();
            if (mode === 'legacy') await fixture.projector.database.get('select body from messages where id=?', 'message');
            else await fixture.owner.read(async () => fixture.projector.database.get('select body from messages where id=?', 'message'));
            queries.push(performance.now() - queryStarted);
          }
        }
        if (mode === 'sqlite-wal') await fixture.owner.barrier();
        // Both variants end with the same FULL-sync SQL durability barrier.
        const position = BigInt(commands.length);
        await fixture.projector.reclaimFence({epoch, position});
        if (mode === 'sqlite-wal') await fixture.owner.sync();
        const windowMs = performance.now() - started;
        const after = await processIo();
        const projectionWalBytes = (await stat(path.join(target, 'projection.sqlite-wal'))).size;
        const logExtentBytes = await fixture.log.managedBytes();
        const row = await fixture.projector.database.get('select body,ordinal from messages where id=?', 'message');
        assert.equal(row?.body, fragments.join(''));
        assert.equal(row?.ordinal, fragments.length);
        if (largePrefix) assert.equal((await fixture.projector.database.get('select body from messages where id=?', 'tool-result'))?.body,
          'T'.repeat(1024 * 1024));
        assert.equal((await fixture.projector.database.get('select count(*) as count from receipts'))?.count, commands.length);
        const sorted = queries.toSorted((left, right) => left - right);
        measurements.push({round, mode, workload, queryEvery, processWriteBytes: Number(after.writeBytes - before.writeBytes),
          windowMs, bodyUpdates: fixture.projector.bodyUpdates, sqlCommits: fixture.projector.sqlCommits,
          queryMedianMs: sorted.length === 0 ? 0 : sorted[Math.floor(sorted.length / 2)] ?? 0,
          logicalBytes, logExtentBytes, projectionWalBytes});
        await fixture.owner.close(false);
        await fixture.projector.database.close();
        await rm(target, {recursive: true});
      }
    }
  }
}
const summary = [...new Set(measurements.map(value => `${value.workload}/${value.queryEvery}`))].map(key => {
  const rows = measurements.filter(value => `${value.workload}/${value.queryEvery}` === key);
  const median = (mode: string, field: 'processWriteBytes' | 'windowMs' | 'queryMedianMs'): number =>
    rows.filter(row => row.mode === mode).map(row => row[field]).toSorted((left, right) => left - right)[1] ?? 0;
  const legacyBytes = median('legacy', 'processWriteBytes');
  const candidateBytes = median('sqlite-wal', 'processWriteBytes');
  return {workload: key, legacyBytes, candidateBytes, reduction: 1 - candidateBytes / legacyBytes,
    legacyWindowMs: median('legacy', 'windowMs'), candidateWindowMs: median('sqlite-wal', 'windowMs'),
    legacyQueryMedianMs: median('legacy', 'queryMedianMs'), candidateQueryMedianMs: median('sqlite-wal', 'queryMedianMs')};
});
const result = {node: process.version, platform: process.platform, driver: '@appthreat/sqlite3@9.1.0',
  ioMethod: process.platform === 'darwin' ? 'proc_pid_rusage RUSAGE_INFO_V2 diskio_byteswritten' : '/proc/self/io write_bytes',
  fixture: 'Synthetic same-schema projection, identical logical journal and receipt rows, NORMAL per-write, final FULL SQL sync',
  archivedReference: {workload: '128KiB/1024 fragments/no queries', raftMedianWriteMiB: 8.42, sqlCommits: 5,
    comparableApplicationSchema: false}, measurements, summary};
await writeFile(path.join(directory, 'result.json'), JSON.stringify(result, null, 2) + '\n');
console.log(JSON.stringify({summary, cases: measurements.length}));
