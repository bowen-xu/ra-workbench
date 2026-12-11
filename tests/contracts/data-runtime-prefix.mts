import assert from 'node:assert/strict';
import {createHash, randomUUID} from 'node:crypto';
import {mkdir, rm, writeFile} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import path from 'node:path';
import {Coordinator, DataRuntimeError} from '@research-assistant/data-runtime';
import {RaftLog} from '@research-assistant/data-runtime/raft';
import type {MaterializedPrefixProof} from '@research-assistant/data-runtime/raft';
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
const logDir = path.join(directory, 'import-raft');
let log = await RaftLog.restoreMaterializedPrefix(logDir, proof);
assert.deepEqual(await log.head(), {epoch: proof.epoch, position: proof.position, synced: proof.position, compacted: proof.position});
assert.deepEqual(await log.importAnchor(), {migrationId: proof.migrationId, snapshotSha256: proof.snapshotSha256, position: proof.position});
await log.append(proof.position + 1n, Buffer.from('new accepted bytes'), true);
await log.close();
log = await RaftLog.restoreMaterializedPrefix(logDir, proof);
assert.equal((await log.head()).position, proof.position + 1n);
assert.equal((await log.readRange(proof.position + 1n, 1, 1000))[0]?.payload.toString(), 'new accepted bytes');
await log.close();
await assert.rejects(RaftLog.restoreMaterializedPrefix(logDir, {...proof, migrationId: randomUUID()}),
  error => error instanceof DataRuntimeError && error.code === 'data_import_identity_conflict');
await assert.rejects(RaftLog.restoreMaterializedPrefix(path.join(directory, 'unsafe-raft'), {...proof, sqlDurablePosition: 0n}),
  error => error instanceof DataRuntimeError && error.code === 'data_invalid_prefix_proof');

const emptyDir = path.join(directory, 'interrupted-empty-raft');
log = await RaftLog.open(emptyDir, {epoch: proof.epoch, initialize: 'fresh'});
await log.close();
log = await RaftLog.restoreMaterializedPrefix(emptyDir, proof);
assert.equal((await log.head()).position, proof.position);
await log.close();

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
  'interrupted empty-log initialization resumes', 'native exclusive environment lease', 'missing marker requires migration'];
await writeFile(path.join(directory, 'result.json'), JSON.stringify({node: process.version, passed}, null, 2) + '\n');
console.log(JSON.stringify({count: passed.length, passed}));
