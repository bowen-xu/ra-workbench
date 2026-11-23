import assert from 'node:assert/strict';
import {createHash, randomUUID} from 'node:crypto';
import {mkdir, rm, writeFile} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import path from 'node:path';
import sqlite3 from '@appthreat/sqlite3';
import {Coordinator, DataRuntimeError} from '@research-assistant/data-runtime';
import {SqliteLog} from '@research-assistant/data-runtime/sqlite';
import type {MaterializedPrefixProof} from '@research-assistant/data-runtime/sqlite';
import {openDataEnvironment} from '../../services/core/src/migration/data-environment.mts';
import {acquireEnvironmentLease} from '../../services/core/src/migration/environment-lease.mts';
import {decodeLegacyManifest} from '../../services/core/src/migration/manifest.mts';
import {migrateLegacyEnvironment} from '../../services/core/src/migration/migrate-legacy-environment.mts';

const directory = fileURLToPath(new URL('../../.tmp/stages-3/data-runtime-contract/', import.meta.url));
await rm(directory, {recursive: true, force: true});
await mkdir(directory, {recursive: true});
assert.equal(typeof Coordinator.open, 'function');
const proof: MaterializedPrefixProof = {epoch: randomUUID(), position: 9007199254740993n,
  sqlDurablePosition: 9007199254740993n, retentionSafePosition: 9007199254740993n,
  migrationId: randomUUID(), snapshotSha256: createHash('sha256').update('synthetic FULL snapshot').digest('hex')};
const filename = path.join(directory, 'import.sqlite');
let log = await SqliteLog.restoreMaterializedPrefix(filename, proof);
assert.deepEqual(await log.head(), {epoch: proof.epoch, position: proof.position, synced: proof.position, compacted: proof.position});
assert.deepEqual(await log.importAnchor(), {migrationId: proof.migrationId, snapshotSha256: proof.snapshotSha256, position: proof.position});
await log.append(proof.position + 1n, Buffer.from('new accepted bytes'), true);
await log.close();
log = await SqliteLog.restoreMaterializedPrefix(filename, proof);
assert.equal((await log.head()).position, proof.position + 1n);
assert.equal((await log.readRange(proof.position + 1n, 1, 1000))[0]?.payload.toString(), 'new accepted bytes');
await log.close();
await assert.rejects(SqliteLog.restoreMaterializedPrefix(filename, {...proof, migrationId: randomUUID()}),
  error => error instanceof DataRuntimeError && error.code === 'data_import_identity_conflict');
await assert.rejects(SqliteLog.restoreMaterializedPrefix(path.join(directory, 'unsafe.sqlite'), {...proof, sqlDurablePosition: 0n}),
  error => error instanceof DataRuntimeError && error.code === 'data_invalid_prefix_proof');

const emptyFile = path.join(directory, 'interrupted-empty.sqlite');
log = await SqliteLog.open(emptyFile, {epoch: proof.epoch, initialize: 'fresh'});
await log.close();
log = await SqliteLog.restoreMaterializedPrefix(emptyFile, proof);
assert.equal((await log.head()).position, proof.position);
await log.close();

const deployedFile = path.join(directory, 'version-one.sqlite');
const old = await sqlite3.open(deployedFile);
await old.exec(`
  create table log_state (
    singleton integer primary key check(singleton=1), schema_version integer not null check(schema_version=1),
    epoch text not null, accepted integer not null check(accepted>=0),
    synced integer not null check(synced>=0 and synced<=accepted),
    compacted integer not null check(compacted>=0 and compacted<=accepted)
  );
  create table log_entries (position integer primary key check(position>0), payload blob not null,
    checksum blob not null check(length(checksum)=32));
`);
await old.run('insert into log_state values(1,1,?,1,1,0)', proof.epoch);
const payload = Buffer.from('version one retained bytes');
await old.run('insert into log_entries values(1,?,?)', payload, createHash('sha256').update(payload).digest());
await old.close();
log = await SqliteLog.open(deployedFile, {epoch: proof.epoch});
assert.deepEqual((await log.readRange(1n, 1, 1000))[0]?.payload, payload);
assert.equal(await log.importAnchor(), undefined);
await log.close();
const inspect = await sqlite3.open(deployedFile);
assert.equal((await inspect.get('pragma user_version'))?.user_version, 2);
await inspect.run("update log_schema_migrations set sha256=? where version=2", '0'.repeat(64));
await inspect.close();
await assert.rejects(SqliteLog.open(deployedFile, {epoch: proof.epoch}),
  error => error instanceof DataRuntimeError && error.code === 'data_log_schema_checksum_mismatch');

const lease = await acquireEnvironmentLease(path.join(directory, 'leased-environment'));
await assert.rejects(acquireEnvironmentLease(lease.root), /data_environment_in_use/);
await lease.close();
const again = await acquireEnvironmentLease(lease.root);
await again.close();
await assert.rejects(openDataEnvironment(lease.root), /data_environment_migration_required/);
assert.throws(() => decodeLegacyManifest({formatVersion: 1, schemaVersion: 232}), /data_migration_manifest_invalid/);
assert.equal(typeof migrateLegacyEnvironment, 'function');
const passed = ['public ESM exports', 'FULL prefix proof and exact Int64 anchor', 'new log append above imported watermark',
  'idempotent restore preserves later accepts', 'conflicting migration identity rejected', 'unsafe durability proof rejected',
  'interrupted empty-log initialization resumes', 'numbered version-one log upgrade retains original payload',
  'log migration checksum rejects tampering', 'native exclusive environment lease', 'missing marker requires migration'];
await writeFile(path.join(directory, 'result.json'), JSON.stringify({node: process.version, passed}, null, 2) + '\n');
console.log(JSON.stringify({count: passed.length, passed}));
