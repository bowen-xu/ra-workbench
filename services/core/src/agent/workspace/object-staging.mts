// Original workspace/object_staging.rs, c54f796: write-ahead discovery precedes object bytes, independent of runtime sessions.
import { realpath } from 'node:fs/promises';
import type { FileVersion } from '@research-assistant/agent-core/workspace';
import type { AppStore } from '../../storage/app-store.mts';
import type { Connection } from '../../storage/connection.mts';
import { LeaseError, ProposalObjects } from '../workspace.mts';

export class StagingError extends Error {
  constructor(readonly kind: 'Lease' | 'Storage' | 'RecoveryRequired', readonly original?: LeaseError) {
    super(kind, original === undefined ? undefined : { cause: original });
  }
}
const lease = (cause: unknown): StagingError => cause instanceof StagingError ? cause : cause instanceof LeaseError ? new StagingError('Lease', cause) : new StagingError('Storage');

async function connection<T>(store: AppStore, body: (db: Connection) => Promise<T>): Promise<T> {
  let guard;
  try {
    guard = await store.connection();
  } catch {
    throw new StagingError('Storage');
  }
  try {
    return await body(guard.raw);
  } finally {
    await guard.close();
  }
}

export async function registered(store: AppStore, version: FileVersion): Promise<string | null> {
  return connection(store, async (db) => {
    let row;
    try {
      row = await db.get('select relative_path,byte_size from content_objects where sha256=?1', [version.sha256]);
    } catch {
      throw new StagingError('Storage');
    }
    if (row === undefined)
      return null;
    if (BigInt(row.byte_size as bigint) !== version.byte_size) {
      throw new StagingError('Lease', new LeaseError('Conflict'));
    }
    return String(row.relative_path);
  });
}

export async function stage(store: AppStore, objects: ProposalObjects, version: FileVersion, bytes: Uint8Array): Promise<void> {
  try {
    const known = await registered(store, version);
    if (known !== null) {
      await objects.verifyRegistered(version, known);
      return;
    }
    await connection(store, async (db) => {
      try {
        await db.run('insert into agent_object_staging(sha256,byte_size) values(?1,?2) on conflict(sha256) do nothing', [version.sha256, version.byte_size]);
        const row = await db.get('select byte_size from agent_object_staging where sha256=?1', [version.sha256]);
        if (row === undefined)
          throw new StagingError('Storage');
        if (BigInt(row.byte_size as bigint) !== version.byte_size) {
          throw new StagingError('Lease', new LeaseError('Conflict'));
        }
      } catch (cause) {
        throw lease(cause);
      }
    });
    const path = await objects.stage(version, bytes);
    await register(store, objects, version, path);
  } catch (cause) {
    throw lease(cause);
  }
}

export async function register(store: AppStore, objects: ProposalObjects, version: FileVersion, path: string): Promise<void> {
  try {
    await objects.verifyRegistered(version, path);
  } catch (cause) {
    throw lease(cause);
  }
  let guard;
  try {
    guard = await store.connection();
  } catch {
    throw new StagingError('Storage');
  }
  const db = guard.raw;
  try {
    try {
      await db.exec('BEGIN IMMEDIATE');
    } catch {
      throw new StagingError('Storage');
    }
    let prepared: StagingError | undefined;
    try {
      await db.run("insert into content_objects(sha256,relative_path,mime_type,byte_size,created_at) values(?1,?2,'application/octet-stream',?3,strftime('%Y-%m-%dT%H:%M:%fZ','now')) on conflict(sha256) do nothing", [version.sha256, path, version.byte_size]);
      const row = await db.get('select relative_path,byte_size from content_objects where sha256=?1', [version.sha256]);
      if (row === undefined)
        throw new StagingError('Storage');
      if (BigInt(row.byte_size as bigint) !== version.byte_size) {
        throw new LeaseError('Conflict');
      }
      await objects.verifyRegistered(version, String(row.relative_path));
      await db.run("insert into content_object_gc_candidates(content_sha256,unreferenced_since,not_before,reason) select ?1,strftime('%Y-%m-%dT%H:%M:%fZ','now'),strftime('%Y-%m-%dT%H:%M:%fZ','now','+30 days'),'live_reference_removed' where not exists(select 1 from content_object_references where content_sha256=?1) on conflict(content_sha256) do nothing", [version.sha256]);
      await db.run('delete from agent_object_staging where sha256=?1', [version.sha256]);
    } catch (cause) {
      prepared = lease(cause);
    }
    if (prepared === undefined) {
      try {
        await db.exec('COMMIT');
        if (!db.inTransaction)
          return;
      } catch { }
      if (db.inTransaction) {
        try {
          await db.exec('ROLLBACK');
        } catch { }
      }
      guard.requireRecovery();
      throw new StagingError('RecoveryRequired');
    }
    try {
      await db.exec('ROLLBACK');
      if (!db.inTransaction)
        throw prepared;
    } catch (cause) {
      if (cause === prepared)
        throw cause;
    }
    guard.requireRecovery();
    throw new StagingError('RecoveryRequired');
  } finally {
    await guard.close();
  }
}

export async function recover(store: AppStore): Promise<readonly [bigint, bigint]> {
  let entered = false;
  try {
    return await store.withContentWrite(async () => {
      entered = true;
      let objects: ProposalObjects | undefined;
      try {
        const pending = await connection(store, async (db) => {
          try {
            return (await db.all("select sha256,byte_size from agent_object_staging order by coalesce(last_attempt_at,''),created_at,sha256 limit 100")).map(row => ({
              sha256: String(row.sha256),
              byte_size: BigInt(row.byte_size as bigint),
              executable: false,
            }));
          } catch {
            throw new StagingError('Storage');
          }
        });
        try {
          objects = await ProposalObjects.open(await realpath(store.contentDirectory()));
        } catch {
          throw new StagingError('Storage');
        }
        let recovered = 0n;
        let unresolved = 0n;
        let budget = 256n * 1024n * 1024n;
        for (const version of pending) {
          if (version.byte_size > budget)
            break;
          budget -= version.byte_size;
          await connection(store, async (db) => {
            try {
              await db.run("update agent_object_staging set last_attempt_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') where sha256=?1", [version.sha256]);
            } catch {
              throw new StagingError('Storage');
            }
          });
          const path = await registered(store, version) ?? `${version.sha256.slice(0, 2)}/${version.sha256.slice(2, 4)}/${version.sha256}`;
          try {
            await register(store, objects, version, path);
            recovered++;
          } catch (cause) {
            if (cause instanceof StagingError && cause.kind === 'RecoveryRequired')
              throw cause;
            unresolved++;
          }
        }
        return [recovered, unresolved] as const;
      } finally {
        await objects?.close();
      }
    });
  } catch (cause) {
    if (!entered) throw new StagingError('Storage');
    throw cause;
  }
}
