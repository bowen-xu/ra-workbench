import {createHash, randomUUID} from 'node:crypto';
import {mkdir} from 'node:fs/promises';
import path from 'node:path';
import {SqliteLog} from '@research-assistant/data-runtime/sqlite';
import {acquireEnvironmentLease} from './environment-lease.mts';
import {atomicJson, copyVerifiedFile, hashFile, readJson} from './files.mts';
import {identity, MigrationError} from './contracts.mts';
import type {DataEnvironmentMarker, MigrationCheckpoint, MigrationPhase, TrustedLegacyExporter} from './contracts.mts';
import {resolvePublishedEnvironment} from './data-environment.mts';
import type {DataEnvironmentLease} from './data-environment.mts';
import {decodeLegacyManifest, verifyExportFiles} from './manifest.mts';
import {applyEnvironmentMigration, inspectSnapshot, verifySourceRetired, verifyTargetSnapshot} from './sqlite-evidence.mts';
import {verifyRetainedFacts} from './retained-facts.mts';

const PHASES: readonly MigrationPhase[] = ['exported', 'copied', 'sql-ready', 'wal-ready', 'verified', 'source-retired', 'published'];

export async function migrateLegacyEnvironment(options: {
  readonly root: string;
  readonly exporter: TrustedLegacyExporter;
  readonly migrationId?: string;
  readonly afterPhase?: (phase: MigrationPhase) => Promise<void>;
}): Promise<DataEnvironmentLease> {
  const lease = await acquireEnvironmentLease(options.root);
  let transferred = false;
  try {
    const published = await readJson(path.join(lease.root, '.data-environment.json'));
    if (published !== undefined) {
      const environment = await resolvePublishedEnvironment(lease);
      if (options.migrationId && options.migrationId !== environment.marker.migrationId) {
        throw new MigrationError('data_migration_identity_conflict', options.migrationId);
      }
      const marker = environment.marker;
      await atomicJson(path.join(lease.root, 'migrations', marker.migrationId, 'checkpoint.json'), {
        formatVersion: 1, migrationId: marker.migrationId, manifestSha256: marker.manifestSha256,
        phase: 'published', generation: marker.generation, epoch: marker.epoch, accepted: marker.accepted,
      } satisfies MigrationCheckpoint);
      transferred = true;
      return environment;
    }
    const intent = await readJson(path.join(lease.root, '.data-migration.json'));
    let migrationId: string;
    if (intent === undefined) {
      migrationId = options.migrationId ?? randomUUID();
      if (!identity(migrationId)) throw new MigrationError('data_migration_identity_invalid');
      await atomicJson(path.join(lease.root, '.data-migration.json'), {formatVersion: 1, migrationId});
    } else {
      if (typeof intent !== 'object' || intent === null || !('formatVersion' in intent) || intent.formatVersion !== 1
        || !('migrationId' in intent) || !identity(intent.migrationId)) throw new MigrationError('data_migration_checkpoint_invalid');
      migrationId = intent.migrationId;
      if (options.migrationId && options.migrationId !== migrationId) throw new MigrationError('data_migration_identity_conflict', migrationId);
    }
    const migrationRoot = path.join(lease.root, 'migrations', migrationId);
    const exportRoot = path.join(migrationRoot, 'export');
    const manifest = decodeLegacyManifest(await options.exporter.prepare({source: lease.root, output: exportRoot, migrationId}));
    if (manifest.migrationId !== migrationId) throw new MigrationError('data_migration_identity_conflict', migrationId);
    await verifyExportFiles(exportRoot, manifest);
    await verifyRetainedFacts(exportRoot, manifest);
    const manifestSha256 = createHash('sha256').update(JSON.stringify(manifest)).digest('hex');
    const generation = 'generations/' + migrationId;
    const destination = path.join(lease.root, generation);
    const checkpointFile = path.join(migrationRoot, 'checkpoint.json');
    const recorded = await readJson(checkpointFile);
    let completed = -1;
    if (recorded !== undefined) {
      if (typeof recorded !== 'object' || recorded === null || !('formatVersion' in recorded) || recorded.formatVersion !== 1
        || !('migrationId' in recorded) || recorded.migrationId !== migrationId || !('manifestSha256' in recorded)
        || recorded.manifestSha256 !== manifestSha256 || !('phase' in recorded)
        || !PHASES.includes(recorded.phase as MigrationPhase) || !('generation' in recorded) || recorded.generation !== generation
        || !('epoch' in recorded) || recorded.epoch !== manifest.epoch || !('accepted' in recorded) || recorded.accepted !== manifest.accepted) {
        throw new MigrationError('data_migration_checkpoint_invalid', migrationId);
      }
      completed = PHASES.indexOf(recorded.phase as MigrationPhase);
    }
    async function checkpoint(phase: MigrationPhase): Promise<void> {
      const value: MigrationCheckpoint = {formatVersion: 1, migrationId, manifestSha256, phase, generation,
        epoch: manifest.epoch, accepted: manifest.accepted};
      await atomicJson(checkpointFile, value);
      completed = PHASES.indexOf(phase);
      await options.afterPhase?.(phase);
    }
    if (completed < 0) await checkpoint('exported');
    await verifySourceRetired(path.join(lease.root, 'research-assistant.sqlite3'), manifest, generation);
    const sourceEvidence = await inspectSnapshot(path.join(exportRoot, manifest.snapshot.path));
    await verifyTargetSnapshot(path.join(lease.root, 'research-assistant.sqlite3'), manifest, sourceEvidence);
    if (completed < PHASES.indexOf('copied')) {
      await mkdir(destination, {recursive: true, mode: 0o700});
      for (const file of [manifest.snapshot, ...manifest.files]) await copyVerifiedFile(exportRoot, destination, file);
      if (await hashFile(path.join(destination, manifest.snapshot.path)) !== manifest.snapshot.sha256) {
        throw new MigrationError('data_migration_copy_mismatch', migrationId);
      }
      await checkpoint('copied');
    }
    const sql = path.join(destination, 'research-assistant.sqlite3');
    if (completed < PHASES.indexOf('sql-ready')) {
      await applyEnvironmentMigration(sql, manifest, generation);
      await checkpoint('sql-ready');
    }
    const log = await SqliteLog.restoreMaterializedPrefix(path.join(destination, 'data-log.sqlite'), {
      epoch: manifest.epoch, position: BigInt(manifest.accepted), sqlDurablePosition: BigInt(manifest.materialized),
      retentionSafePosition: BigInt(manifest.accepted), migrationId, snapshotSha256: manifest.snapshot.sha256,
    });
    await log.close();
    if (completed < PHASES.indexOf('wal-ready')) await checkpoint('wal-ready');
    await verifyTargetSnapshot(sql, manifest, sourceEvidence);
    for (const file of manifest.files) {
      if (await hashFile(path.join(destination, file.path)) !== file.sha256) throw new MigrationError('data_migration_copy_mismatch', migrationId);
    }
    if (completed < PHASES.indexOf('verified')) await checkpoint('verified');
    await options.exporter.retire({migrationId, epoch: manifest.epoch, accepted: manifest.accepted,
      snapshotSha256: manifest.snapshot.sha256, schemaVersion: 233, generation});
    await verifySourceRetired(path.join(lease.root, 'research-assistant.sqlite3'), manifest, generation);
    if (completed < PHASES.indexOf('source-retired')) await checkpoint('source-retired');
    const marker: DataEnvironmentMarker = {formatVersion: 1, writerGeneration: 1, migrationId,
      epoch: manifest.epoch, generation, accepted: manifest.accepted, manifestSha256,
      snapshotSha256: manifest.snapshot.sha256};
    await atomicJson(path.join(lease.root, '.data-environment.json'), marker);
    await options.afterPhase?.('published');
    // The hook covers the atomic marker / final checkpoint crash boundary once.
    await atomicJson(checkpointFile, {formatVersion: 1, migrationId, manifestSha256, phase: 'published',
      generation, epoch: manifest.epoch, accepted: manifest.accepted} satisfies MigrationCheckpoint);
    const environment = await resolvePublishedEnvironment(lease);
    transferred = true;
    return environment;
  } catch (cause) {
    if (cause instanceof MigrationError) throw cause;
    throw new MigrationError('data_migration_failed', options.migrationId, cause);
  } finally {
    try {await options.exporter.close();} catch (cause) {transferred = false; throw cause;}
    finally {if (!transferred) await lease.close();}
  }
}
