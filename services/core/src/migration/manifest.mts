import {decimal, identity, MigrationError, sha256} from './contracts.mts';
import type {LegacyExportManifest, MigrationFile} from './contracts.mts';
import {relativeFile, verifyFile} from './files.mts';

export function decodeLegacyManifest(value: unknown, extraRoots: readonly string[] = []): LegacyExportManifest {
  if (!record(value) || value.formatVersion !== 1 || !identity(value.migrationId) || !identity(value.epoch)
    || value.runtimeRevision !== 'c54f79601cc6bd5fb778b939535a4ef95dd32d70'
    || !Number.isInteger(value.sourceSchemaVersion) || Number(value.sourceSchemaVersion) < 207
    || Number(value.sourceSchemaVersion) > 232 || value.schemaVersion !== 232 || value.integrity !== 'ok') {
    throw new MigrationError('data_migration_manifest_invalid');
  }
  for (const key of ['beforeMaterialized', 'accepted', 'synced', 'compacted', 'materialized']) {
    if (!decimal(value[key])) throw new MigrationError('data_migration_manifest_invalid', value.migrationId);
  }
  const accepted = BigInt(String(value.accepted));
  if (BigInt(String(value.beforeMaterialized)) > accepted || value.accepted !== value.materialized
    || value.accepted !== value.synced || BigInt(String(value.compacted)) > accepted
    || !file(value.snapshot) || !file(value.retainedFacts) || !record(value.backup)
    || !file(value.backup.sqlite) || !file(value.backup.manifest) || !Array.isArray(value.backup.raft)
    || !value.backup.raft.every(file) || !Array.isArray(value.files) || !value.files.every(file)) {
    throw new MigrationError('data_migration_manifest_invalid', value.migrationId);
  }
  if (!decimal(value.retainedFacts.first) || !decimal(value.retainedFacts.last) || !decimal(value.retainedFacts.count)) {
    throw new MigrationError('data_migration_manifest_invalid', value.migrationId);
  }
  const first = BigInt(value.retainedFacts.first);
  const last = BigInt(value.retainedFacts.last);
  const count = BigInt(value.retainedFacts.count);
  if ((count === 0n && (first !== 0n || last !== 0n))
    || (count > 0n && (last - first + 1n !== count || last !== accepted))
    || (BigInt(String(value.beforeMaterialized)) < accepted
      && (count === 0n || first > BigInt(String(value.beforeMaterialized)) + 1n))) {
    throw new MigrationError('data_migration_manifest_invalid', value.migrationId);
  }
  const allowedRoots = new Set(['objects', 'workspaces', 'semantic-indexes', 'agent-workspaces', 'plugin-workspaces', ...extraRoots]);
  for (const asset of value.files) {
    if (!allowedRoots.has(asset.path.split('/')[0] ?? '')) {
      throw new MigrationError('data_migration_asset_scope_invalid', value.migrationId);
    }
  }
  const paths = [value.snapshot.path, value.retainedFacts.path, value.backup.sqlite.path,
    value.backup.manifest.path, ...value.backup.raft.map(item => item.path), ...value.files.map(item => item.path)];
  if (new Set(paths).size !== paths.length || value.snapshot.path !== 'research-assistant.sqlite3') {
    throw new MigrationError('data_migration_manifest_invalid', value.migrationId);
  }
  return value as unknown as LegacyExportManifest;
}

export async function verifyExportFiles(root: string, manifest: LegacyExportManifest): Promise<void> {
  for (const item of [manifest.snapshot, manifest.retainedFacts, manifest.backup.sqlite,
    manifest.backup.manifest, ...manifest.backup.raft, ...manifest.files]) await verifyFile(root, item);
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function file(value: unknown): value is MigrationFile & Record<string, unknown> {
  return record(value) && typeof value.path === 'string' && relativeFile(value.path)
    && decimal(value.bytes) && sha256(value.sha256);
}
