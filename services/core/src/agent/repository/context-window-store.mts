// Original agent/repository/context_window_store.rs, c54f796: Core Database adapter for the unique shared checkpoint port.
import { v7 as nowV7 } from '../../runtime/uuid.mts';
import { checkpoint, checkpoint_store } from '@research-assistant/agent-core/context';
import { ModelError } from '@research-assistant/agent-core/model';
import { RunError } from '@research-assistant/agent-core/runner';
import type { Connection } from '../../storage/connection.mts';
import { Database, type DatabaseGuard } from '../../data-interface/database.mts';
import type { AgentCancellation } from '../cancellation.mts';
import * as windows from './context-windows.mts';
import * as fragments from './context-fragments.mts';
import * as identity from './context-windows/identity.mts';
import * as managed from './context-windows/install-managed.mts';
import * as sessionStart from './context-windows/session-start.mts';
import * as metadata from './context-window-store/initial-metadata.mts';

export function mapError(error: windows.ContextWindowError): checkpoint_store.CheckpointStoreError {
  return new checkpoint_store.CheckpointStoreError(error.code === 'Storage' ? 'Unavailable' : error.code);
}

export class SqliteContextCheckpointStore extends checkpoint_store.ContextCheckpointStore {
  readonly connection: Database;
  constructor(connection: Database | Connection) {
    super();
    this.connection = connection instanceof Database ? connection : Database.forCompatibilityFixture(connection);
  }
  async #guard<Value>(operation: (guard: DatabaseGuard) => Promise<Value>, unavailable: () => Error): Promise<Value> {
    let guard;
    try {
      guard = await this.connection.lock();
    } catch {
      throw unavailable();
    }
    try {
      return await operation(guard);
    } finally {
      await guard.close();
    }
  }
  async contextFragments(conversation: string, expected: string | null, after: bigint): Promise<fragments.FragmentBatch[]> {
    return this.#guard(async (guard) => {
      let value: identity.WindowIdentity;
      try {
        value = await identity.readOrCreateManaged(guard, conversation, nowV7());
      } catch (cause) {
        if (cause instanceof identity.ManagedIdentityError && cause.kind === 'persistence') {
          throw RunError.fromModel(new ModelError('PersistenceDiagnostic', cause.diagnostic));
        }
        throw new RunError('EventSink');
      }
      if (expected !== null && value.current !== expected || expected === null && value.number !== 0n) {
        throw new RunError('EventSink');
      }
      try {
        return await fragments.read(guard.raw, conversation, value.current, after);
      } catch {
        throw new RunError('EventSink');
      }
    }, () => new RunError('EventSink'));
  }
  recordContextFragments(batch: fragments.FragmentBatch): Promise<void> {
    return this.#guard(async (guard) => {
      await fragments.managed.record(guard, batch);
    }, () => new checkpoint_store.CheckpointStoreError('Unavailable'));
  }
  windowIdentity(conversation: string): Promise<identity.WindowIdentity> {
    return this.#guard(async (guard) => {
      try {
        return await identity.readOrCreateManaged(guard, conversation, nowV7());
      } catch (cause) {
        if (!(cause instanceof identity.ManagedIdentityError))
          throw cause;
        if (cause.kind === 'persistence') {
          throw new checkpoint_store.CheckpointStoreError('PersistenceDiagnostic', cause.diagnostic);
        }
        throw mapError(cause.domain);
      }
    }, () => new checkpoint_store.CheckpointStoreError('Unavailable'));
  }
  override takePendingSessionStart(conversation: string): Promise<checkpoint.ContextCheckpoint | null> {
    return this.#guard(guard => sessionStart.takeManaged(guard, conversation), () => new checkpoint_store.CheckpointStoreError('Unavailable'));
  }
  readActive(conversation: string): Promise<checkpoint.ContextCheckpoint | null> {
    return this.#guard(async (guard) => {
      try {
        return await windows.readActive(guard.raw, conversation);
      } catch (cause) {
        if (cause instanceof windows.ContextWindowError)
          throw mapError(cause);
        throw cause;
      }
    }, () => new checkpoint_store.CheckpointStoreError('Unavailable'));
  }
  installAt(value: checkpoint.ContextCheckpoint, revision: bigint): Promise<checkpoint_store.CheckpointInstallation> {
    return this.installOwned(value, revision, null);
  }
  installOwned(value: checkpoint.ContextCheckpoint, revision: bigint, cancellation: AgentCancellation | null): Promise<checkpoint_store.CheckpointInstallation> {
    return this.#guard(guard => managed.install(guard, value, revision, cancellation), () => new checkpoint_store.CheckpointStoreError('Unavailable'));
  }
  initialMetadata(conversation: string, window: string, through: bigint): Promise<string | null> {
    return metadata.initialMetadata(this.connection, conversation, window, through);
  }
  recordInitialMetadata(snapshot: windows.initialMetadata.Snapshot, signal: AgentCancellation): Promise<string> {
    return metadata.recordInitialMetadata(this.connection, snapshot, signal);
  }
}
