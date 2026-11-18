import sqlite3 from '@appthreat/sqlite3';
import type { Connection } from '../../storage/connection.mts';
import { migrate } from '../../storage/testing-migrations.mts';
import { LEGACY_MIGRATIONS } from '../../storage/migrations.mts';
import { register as registerIdentity } from '../../data-interface/operation-identity.mts';
import { registerProjectionFunctions } from '../../notes/projection-functions.mts';
import { registerFunctions } from '../../storage/schema-compat.mts';
import type { DoclingSettings } from '../model.mts';
import type { RegistryRecord } from '../protocol.mts';
import { saveParseResponse } from '../repository.mts';

export async function migratedConnection(): Promise<Connection> { const db = await sqlite3.open(':memory:'); await migrate(db); return db; }
export async function insertAttachmentFixture(db: Connection): Promise<void> {
  await db.run(`insert into bibliographic_items(id,item_type,title,created_at,updated_at)
    values('paper-1','document','Paper','2026-08-09T00:00:00.000Z','2026-08-09T00:00:00.000Z')`);
  await db.run(`insert into content_objects(sha256,relative_path,mime_type,byte_size,created_at)
    values(?1,'aa/file.pdf','application/pdf',10,'2026-08-09T00:00:00.000Z')`, ['a'.repeat(64)]);
  await db.run(`insert into attachments(id,item_id,content_sha256,display_name,created_at)
    values('att-1','paper-1',?1,'file.pdf','2026-08-09T00:00:00.000Z')`, ['a'.repeat(64)]);
}
export async function saveRun(db: Connection, status: string, createdAt: string): Promise<string> {
  const saved = await saveParseResponse(db, { itemId: 'paper-1', attachmentId: 'att-1', contentSha256: 'a'.repeat(64),
    serviceBaseUrl: 'http://127.0.0.1:5001', doclingStatus: status, parseStatus: status,
    jsonContent: status === 'failure' ? null : { pages: [] }, rawResponse: { status }, errorMessage: null, processingTimeSeconds: 1.25 });
  await db.run('update docling_parse_runs set created_at=?1,finished_at=?1 where id=?2', [createdAt, saved.id]); return saved.id;
}
export function registryRecord(): RegistryRecord {
  return { modelIdentity: null, precision: null, schemaVersion: 1, protocolVersion: 2, serviceInstanceId: 'service-1', state: 'ready',
    httpBaseUrl: 'http://127.0.0.1:5001', websocketUrl: 'ws://127.0.0.1:5001/local-service/v1/lease', pid: 123,
    startedAt: '2026-08-10T00:00:00Z', wrapperVersion: '1', doclingServeVersion: '1.30.0', heartbeatIntervalMs: 10_000n,
    leaseTimeoutMs: 30_000n, idleShutdownMs: 1_200_000n };
}
export function settings(): DoclingSettings {
  return { enabled: true, modelManifestUrl: 'http://127.0.0.1:4174/models/docling/latest.json', defaultPort: 5001,
    fallbackStartPort: 5010, fallbackEndPort: 5099, idleShutdownMs: 60_000n, requestTimeoutMs: 300_000n, updatedAt: '2026-08-10T00:00:00Z' };
}
/** Original storage_migration_tests::migrate_through, preserving deployed bytes. */
export async function migrateThrough(db: Connection, maximum: number): Promise<void> {
  registerIdentity(db); await registerProjectionFunctions(db); registerFunctions(db);
  await db.exec('pragma foreign_keys=on; create table schema_migrations(version integer primary key,applied_at text not null);');
  for (const migration of LEGACY_MIGRATIONS) {
    if (migration.version > maximum) break;
    if (migration.foreignKeysDisabled) await db.exec('pragma foreign_keys=off;');
    await db.transaction(async transaction => { await transaction.exec(migration.sql); await transaction.run("insert into schema_migrations(version,applied_at) values(?1,'now')", [migration.version]); });
    if (migration.foreignKeysDisabled) await db.exec('pragma foreign_keys=on;');
  }
}
