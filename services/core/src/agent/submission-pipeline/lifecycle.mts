import type { ModelIdentity } from '@research-assistant/agent-core/protocol';
import type { UserInput } from '@research-assistant/agent-api';
import type { Connection } from '../../storage/connection.mts';
import type { AppStore } from '../../storage/index.mts';
import { freezeRemoteCompaction } from '../config.mts';
import { WorkerRetention } from '../repository/catalog/worker-retention.mts';
import { freezeApplication } from '../skills/injection.mts';

/** Runs an async operation inside a disposable `WorkerRetention` owner, translating worker join/spawn failures via `onWorkerFailure`. */
export async function runRetainedOwned<T, E extends globalThis.Error>(
  operation: () => Promise<T>,
  onWorkerFailure: () => E,
): Promise<T> {
  const retention = new WorkerRetention();
  let outcome:
    | { readonly ok: true; readonly value: T }
    | { readonly ok: false; readonly error: unknown };
  try {
    outcome = await retention.spawn(async () => {
      try {
        return { ok: true as const, value: await operation() };
      } catch (error) {
        return { ok: false as const, error };
      }
    });
  } catch {
    throw onWorkerFailure();
  } finally {
    await retention[Symbol.asyncDispose]();
  }
  if (!outcome.ok) {
    throw outcome.error;
  }
  return outcome.value;
}

/** Runs `operation` inside an explicit SQLite `BEGIN <behavior>` transaction with automatic rollback on failure or read-only exit. */
export async function runSubmissionTransaction<T, E extends globalThis.Error>(
  store: AppStore,
  behavior: 'IMMEDIATE' | 'DEFERRED',
  commit: boolean,
  operation: (tx: Connection) => Promise<T>,
  onUnavailable: () => E,
): Promise<T> {
  let guard;
  try {
    guard = await store.connection();
  } catch {
    throw onUnavailable();
  }
  const db = guard.raw;
  let active = false;
  try {
    try {
      await db.exec(`BEGIN ${behavior}`);
      active = true;
    } catch {
      throw onUnavailable();
    }
    const result = await operation(db);
    if (commit) {
      try {
        await db.exec('COMMIT');
        active = false;
      } catch {
        throw onUnavailable();
      }
    }
    return result;
  } finally {
    if (active) {
      try {
        await db.exec('ROLLBACK');
      } catch {
        /* Read-only or failed transaction drop cleanup ignores secondary rollback error. */
      }
    }
    await guard.close();
  }
}

/** Blocks the shared data owner until restart when a submission operation detects corrupt records. */
export async function blockCorruptDataOwner(store: AppStore): Promise<void> {
  try {
    const guard = await store.connection();
    try {
      guard.requireRecovery();
    } finally {
      await guard.close();
    }
  } catch {
    /* Data owner is already unavailable. */
  }
}

/** Freezes application-level skill definitions, matched skill instructions, and optional remote V2 compaction flags from the host configuration directory. */
export async function freezeHostApplicationFacts<E>(options: {
  readonly configurationDirectory: string;
  readonly text: string;
  readonly userInput: readonly UserInput[];
  readonly modelIdentity?: ModelIdentity | null;
  readonly onFailure: (cause: unknown) => E;
}): Promise<{
  readonly skills: Awaited<ReturnType<typeof freezeApplication>>[0];
  readonly skillInstructions: Awaited<ReturnType<typeof freezeApplication>>[1];
  readonly remoteCompactionV2: boolean | null;
}> {
  let skills: Awaited<ReturnType<typeof freezeApplication>>[0];
  let skillInstructions: Awaited<ReturnType<typeof freezeApplication>>[1];
  try {
    [skills, skillInstructions] = await freezeApplication(
      options.configurationDirectory,
      options.text,
      options.userInput,
    );
  } catch (cause) {
    throw options.onFailure(cause);
  }
  let remoteCompactionV2: boolean | null = null;
  if (options.modelIdentity !== undefined && options.modelIdentity !== null) {
    try {
      remoteCompactionV2 = await freezeRemoteCompaction(
        options.configurationDirectory,
        options.modelIdentity,
      );
    } catch (cause) {
      throw options.onFailure(cause);
    }
  }
  return { skills, skillInstructions, remoteCompactionV2 };
}
