import {createHash} from 'node:crypto';
import {createReadStream} from 'node:fs';
import path from 'node:path';
import {createInterface} from 'node:readline';
import {decimal, MigrationError, sha256} from './contracts.mts';
import type {LegacyExportManifest} from './contracts.mts';

/** Raft bytes are read only by the trusted old engine. This verifies its versioned export. */
export async function verifyRetainedFacts(root: string, manifest: LegacyExportManifest): Promise<void> {
  const lines = createInterface({input: createReadStream(path.join(root, manifest.retainedFacts.path)), crlfDelay: Infinity});
  let expected = BigInt(manifest.retainedFacts.first);
  let count = 0n;
  try {
    for await (const line of lines) {
      const value: unknown = JSON.parse(line);
      if (typeof value !== 'object' || value === null || !('schemaVersion' in value) || value.schemaVersion !== 1
        || !('position' in value) || !decimal(value.position) || BigInt(value.position) !== expected
        || !('payloadBase64' in value) || typeof value.payloadBase64 !== 'string'
        || !('sha256' in value) || !sha256(value.sha256)) throw new MigrationError('data_migration_facts_invalid', manifest.migrationId);
      const bytes = Buffer.from(value.payloadBase64, 'base64');
      if (bytes.toString('base64') !== value.payloadBase64 || createHash('sha256').update(bytes).digest('hex') !== value.sha256) {
        throw new MigrationError('data_migration_facts_invalid', manifest.migrationId);
      }
      expected++;
      count++;
    }
  } finally {lines.close();}
  if (count !== BigInt(manifest.retainedFacts.count)) throw new MigrationError('data_migration_facts_invalid', manifest.migrationId);
}
