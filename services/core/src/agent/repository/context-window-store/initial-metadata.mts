// Original context_window_store/initial_metadata.rs methods, c54f796; same store/database owner.
import { checkpoint_store } from '@research-assistant/agent-core/context';
import type { Database } from '../../../data-interface/database.mts';
import type { AgentCancellation } from '../../cancellation.mts';
import * as metadata from '../context-windows/initial-metadata.mts';
import { ContextWindowError } from '../context-windows.mts';
import { mapError } from '../context-window-store.mts';

export async function initialMetadata(connection: Database, conversation: string, window: string, through: bigint): Promise<string | null> {
  let guard;
  try {
    guard = await connection.lock();
  } catch {
    throw new checkpoint_store.CheckpointStoreError('Unavailable');
  }
  try {
    try {
      return (await metadata.read(guard.raw, conversation, window, through))?.body ?? null;
    } catch (cause) {
      if (cause instanceof ContextWindowError)
        throw mapError(cause);
      throw cause;
    }
  } finally {
    await guard.close();
  }
}

export async function recordInitialMetadata(connection: Database, snapshot: metadata.Snapshot, signal: AgentCancellation): Promise<string> {
  let guard;
  try {
    guard = await connection.lock();
  } catch {
    throw new checkpoint_store.CheckpointStoreError('Unavailable');
  }
  try {
    try {
      return await metadata.record(guard.raw, snapshot, signal);
    } catch (cause) {
      if (cause instanceof ContextWindowError)
        throw mapError(cause);
      throw cause;
    }
  } finally {
    await guard.close();
  }
}
