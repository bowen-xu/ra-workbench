import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {once} from 'node:events';
import {cp, mkdir, readFile, rm, writeFile} from 'node:fs/promises';
import path from 'node:path';
import sqlite3 from '@appthreat/sqlite3';
import {SqliteLog} from '@research-assistant/data-runtime/sqlite';
import {LegacyRuntimeExporter} from '../../services/core/src/migration/legacy-runtime-exporter.mts';
import {migrateLegacyEnvironment} from '../../services/core/src/migration/migrate-legacy-environment.mts';
import {openDataEnvironment} from '../../services/core/src/migration/data-environment.mts';
import {decodeLegacyManifest} from '../../services/core/src/migration/manifest.mts';
import {hashFile, readJson} from '../../services/core/src/migration/files.mts';
import {acquireEnvironmentLease} from '../../services/core/src/migration/environment-lease.mts';
import {copyPair, descriptor, output, runLegacy, workbench} from './data-migration-fixture.mts';

// Only the synthetic directory this suite owns is reset.
await rm(output, {recursive: true, force: true});
await mkdir(output, {recursive: true});
const baseline = path.join(output, 'baseline');
const seed = await runLegacy('seed', baseline, path.join(output, 'seed'));
const cases: string[] = [];
const exporter = (): LegacyRuntimeExporter => new LegacyRuntimeExporter(descriptor, {signal: AbortSignal.timeout(180000)});
const code = (expected: string) => (cause: unknown): boolean => typeof cause === 'object' && cause !== null && 'code' in cause && cause.code === expected;
async function test(name: string, action: () => Promise<void>): Promise<void> {await action(); cases.push(name); console.log('PASS ' + name);}

await test('real v211 pending rollback pair drains through original startup and migrates all physical values', async () => {
  const root = path.join(output, 'complete'); await copyPair(baseline, root);
  const environment = await migrateLegacyEnvironment({root, exporter: exporter()});
  const manifest = decodeLegacyManifest(await readJson(path.join(root, 'migrations', environment.marker.migrationId, 'export/manifest.json')));
  assert.equal(manifest.sourceSchemaVersion, 211); assert.equal(manifest.schemaVersion, 232);
  assert.ok(BigInt(manifest.beforeMaterialized) < BigInt(manifest.accepted));
  assert.equal(manifest.accepted, manifest.materialized); assert.equal(manifest.accepted, manifest.synced);
  assert.equal(manifest.accepted, '5'); assert.equal(manifest.files.length, 4);
  for (const file of manifest.files) assert.equal(await hashFile(path.join(environment.directory, file.path)), file.sha256);
  await assert.rejects(openDataEnvironment(root), code('data_environment_in_use'));
  await assert.rejects(migrateLegacyEnvironment({root, exporter: exporter()}), code('data_environment_in_use'));
  await runLegacy('probe-old-writer', root, path.join(output, 'old-during-export'));
  const log = await SqliteLog.open(environment.log, {epoch: manifest.epoch});
  assert.deepEqual(await log.head(), {epoch: manifest.epoch, position: 5n, synced: 5n, compacted: 5n});
  await log.append(6n, Buffer.from('public-new-generation-record'), true); await log.close();
  await environment.close();
  const refused = await runLegacy('probe-old-writer', root, path.join(output, 'old-source'));
  assert.deepEqual(refused, {kind: 'unknown-version', refused: true});
  await runLegacy('probe-old-writer', environment.directory, path.join(output, 'old-target'));
  const reopened = await openDataEnvironment(root); assert.equal(reopened.marker.migrationId, environment.marker.migrationId); await reopened.close();
  const again = await migrateLegacyEnvironment({root, exporter: exporter()});
  const retained = await SqliteLog.open(again.log, {epoch: manifest.epoch}); assert.equal((await retained.head()).position, 6n); await retained.close(); await again.close();
  await assert.rejects(migrateLegacyEnvironment({root, exporter: exporter(), migrationId: randomUUID()}), code('data_migration_identity_conflict'));
  // Restore the exact paired pre-drain backup into a second isolated root, then use the same trusted importer.
  const restored = path.join(output, 'restored-backup'); await mkdir(restored);
  const exports = path.join(root, 'migrations', environment.marker.migrationId, 'export');
  await cp(path.join(exports, manifest.backup.sqlite.path), path.join(restored, 'research-assistant.sqlite3'));
  const firstRaft = manifest.backup.raft[0]; assert.ok(firstRaft);
  const raftRoot = path.dirname(path.join(exports, firstRaft.path));
  await cp(raftRoot, path.join(restored, 'data-log'), {recursive: true});
  const recovered = await migrateLegacyEnvironment({root: restored, exporter: exporter()});
  assert.equal(recovered.marker.epoch, manifest.epoch); assert.equal(recovered.marker.accepted, manifest.accepted); await recovered.close();
});

for (const phase of ['exported', 'copied', 'sql-ready', 'wal-ready', 'verified', 'source-retired', 'published']) {
  await test('SIGKILL after ' + phase + ' resumes same identity with source writer barrier', async () => {
    const root = path.join(output, 'crash-' + phase); await copyPair(baseline, root);
    const child = spawn(process.execPath, ['tests/integration/data-migration-crash-child.mts', root,
      path.join(workbench, '.tmp/stages-3/legacy-tool/descriptor.json'), phase], {cwd: workbench, detached: true, stdio: ['ignore', 'pipe', 'pipe']});
    let diagnostic = ''; child.stderr.on('data', chunk => {diagnostic += String(chunk);});
    const stopped = once(child, 'close');
    let stdout = '';
    try {
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('DATA_MIGRATION_CHILD_TIMEOUT ' + diagnostic)), 180000);
        child.stdout.on('data', chunk => {stdout += String(chunk); if (stdout.includes('DATA_MIGRATION_PHASE ' + phase)) {clearTimeout(timer); resolve();}});
        child.once('error', cause => {clearTimeout(timer); reject(cause);});
        child.once('close', () => {clearTimeout(timer); reject(new Error('DATA_MIGRATION_CHILD_EARLY_EXIT ' + diagnostic));});
      });
      assert.ok(child.pid); process.kill(-child.pid, 'SIGKILL');
      await stopped;
    } finally {try {if (child.pid) process.kill(-child.pid, 'SIGKILL');} catch { /* All members already reaped. */ }}
    const intent = await readJson(path.join(root, '.data-migration.json')) as {migrationId: string};
    const refusal = await runLegacy('probe-old-writer', root, path.join(output, 'refused-' + phase));
    assert.deepEqual(refusal, {kind: 'unknown-version', refused: true});
    const environment = await migrateLegacyEnvironment({root, exporter: exporter()});
    assert.equal(environment.marker.migrationId, intent.migrationId); assert.equal(environment.marker.accepted, '5');
    await environment.close();
    const checkpoint = await readJson(path.join(root, 'migrations', intent.migrationId, 'checkpoint.json')) as {phase: string};
    assert.equal(checkpoint.phase, 'published');
  });
}

await test('concurrent old writer is excluded by the real held engine lock', async () => {
  const root = path.join(output, 'engine-lock'); await copyPair(baseline, root);
  const owner = exporter(); const migrationId = randomUUID();
  const manifest = await owner.prepare({source: root, output: path.join(root, 'migrations', migrationId, 'export'), migrationId});
  assert.equal(manifest.accepted, '5');
  const refused = await runLegacy('probe-old-writer', root, path.join(output, 'engine-lock-refusal'));
  assert.deepEqual(refused, {kind: 'log-refused', refused: true});
  await owner.close();
  assert.deepEqual(await runLegacy('probe-old-writer', root, path.join(output, 'engine-after-close')), {kind: 'unknown-version', refused: true});
});

await test('published epoch and materialized prefix mismatch fail before ordinary Core open', async () => {
  const root = path.join(output, 'bad-prefix'); await copyPair(baseline, root);
  const environment = await migrateLegacyEnvironment({root, exporter: exporter()}); await environment.close();
  const database = await sqlite3.open(environment.database);
  await database.run('update data_runtime_state set materialized_position=99 where singleton=1'); await database.close();
  await assert.rejects(openDataEnvironment(root), code('data_environment_prefix_mismatch'));
  const lease = await acquireEnvironmentLease(root); await lease.close();
});

for (const mutation of ['checksum', 'epoch', 'missing-log']) {
  await test('real original startup refuses ' + mutation + ' before target publication', async () => {
    const root = path.join(output, 'invalid-' + mutation); await copyPair(baseline, root);
    if (mutation === 'missing-log') await rm(path.join(root, 'data-log'), {recursive: true});
    else {
      const database = await sqlite3.open(path.join(root, 'research-assistant.sqlite3'));
      if (mutation === 'checksum') await database.run('update migration_checksums set sha256=? where version=211', '0'.repeat(64));
      else await database.run('update data_runtime_state set epoch=? where singleton=1', randomUUID());
      await database.close();
    }
    await assert.rejects(migrateLegacyEnvironment({root, exporter: exporter()}), code('data_legacy_exporter_failed'));
    await assert.rejects(readFile(path.join(root, '.data-environment.json')), {code: 'ENOENT'});
    const lease = await acquireEnvironmentLease(root); await lease.close();
  });
}

await test('typed physical values survive real trusted upgrade including Int64, NUL and blobs', async () => {
  const root = path.join(output, 'typed-physical'); await copyPair(baseline, root);
  const database = await sqlite3.open(path.join(root, 'research-assistant.sqlite3'));
  await database.exec('create table migration_fidelity_probe(id integer primary key, exact_integer integer, raw_text text, bytes blob, floating real, absent text)');
  await database.run('insert into migration_fidelity_probe values(1,?,cast(? as text),?,?,null)',
    -9223372036854775808n, Buffer.from([0x61,0x00,0xff,0x62]), Buffer.from([0,255,1]), Math.PI);
  await database.close();
  const environment = await migrateLegacyEnvironment({root, exporter: exporter()}); await environment.close();
  const target = await sqlite3.open(environment.database); target.configure('integerMode', 'bigint');
  const row = await target.get('select exact_integer,hex(cast(raw_text as blob)) as raw,hex(bytes) as bytes,floating,absent from migration_fidelity_probe');
  assert.equal(row?.exact_integer, -9223372036854775808n); assert.equal(row?.raw, '6100FF62');
  assert.equal(row?.bytes, '00FF01'); assert.equal(row?.floating, Math.PI); assert.equal(row?.absent, null); await target.close();
});

const receipt = {formatVersion: 1, runtimeRevision: descriptor.runtimeRevision, toolSha256: descriptor.sha256,
  patchSha256: descriptor.patchSha256, seed, cases, passed: cases.length};
await writeFile(path.join(output, 'receipt.json'), JSON.stringify(receipt, null, 2) + '\n');
console.log(JSON.stringify({passed: cases.length, receipt: path.join(output, 'receipt.json')}));
