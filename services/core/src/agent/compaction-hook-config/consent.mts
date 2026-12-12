// Original compaction_hook_config/consent.rs, c54f796. Live admission denies while a serialized durable update is pending or failed.
import { ownedValueEqual } from '@research-assistant/agent-core/primitives';
import { Database, type IntoDatabase } from '../../data-interface/database.mts';
import type { Connection } from '../../storage/connection.mts';
import { AsyncMutex, MutexPoisonedError } from '../../storage/synchronization.mts';
import type { InstructionRootIdentity } from '../instructions.mts';
import * as repository from '../repository/compaction-hook-trust.mts';
import { GrantKey, GrantState, TrustError } from '../repository/compaction-hook-trust.mts';

export const MAX_LOADED_GRANTS = 4096;

export class LiveHookGrant implements Disposable {
  readonly writer = new AsyncMutex(undefined);
  readonly state = new AsyncMutex<{
    value: GrantState | null;
  }>({ value: null });
  ready = false;
  references = 0;
  constructor(readonly key: GrantKey) { }
  retain() {
    this.references++;
    return this;
  }
  [Symbol.dispose]() {
    if (this.references <= 0)
      throw new TrustError('Storage');
    this.references--;
  }
  /** Original nonblocking admission: pending updates, contention and poison deny. */
  allows(key: GrantKey, root: InstructionRootIdentity, configurationRevision: string): boolean {
    if (!this.ready || !ownedValueEqual(key, this.key))
      return false;
    try {
      const guard = this.state.tryAcquire();
      if (guard === null)
        return false;
      try {
        return guard.value.value !== null && guard.value.value.allows(key, root, configurationRevision) && this.ready;
      } finally {
        guard.release();
      }
    } catch (cause) {
      if (cause instanceof MutexPoisonedError)
        return false;
      throw cause;
    }
  }
}

export class SqliteHookConsent {
  readonly db: Database;
  readonly loaded: LiveHookGrant[] = [];
  constructor(db: IntoDatabase, readonly capacity = MAX_LOADED_GRANTS) {
    this.db = db instanceof Database ? db : Database.forCompatibilityFixture(db);
  }
  slot(key: GrantKey): LiveHookGrant {
    const existing = this.loaded.find(slot => ownedValueEqual(slot.key, key));
    if (existing !== undefined)
      return existing;
    if (this.loaded.length >= this.capacity) {
      const retained = this.loaded.filter(slot => slot.references > 0);
      this.loaded.splice(0, this.loaded.length, ...retained);
    }
    if (this.loaded.length >= this.capacity)
      throw new TrustError('Storage');
    const slot = new LiveHookGrant(key);
    this.loaded.push(slot);
    return slot;
  }
  async apply(key: GrantKey, operation: (db: Connection) => Promise<GrantState | null>): Promise<readonly [LiveHookGrant, GrantState | null]> {
    const slot = this.slot(key);
    try {
      return await slot.writer.run(async () => {
        slot.ready = false;
        let state: GrantState | null = null;
        let error: unknown;
        try {
          const db = await this.db.lock();
          try {
            state = await operation(db.raw);
          } finally {
            await db.close();
          }
        } catch (cause) {
          error = cause instanceof TrustError ? cause : new TrustError('Storage');
        }
        const guard = await slot.state.acquire();
        try {
          guard.value.value = state;
        } finally {
          guard.release();
        }
        slot.ready = error === undefined;
        if (error !== undefined)
          throw error;
        return [slot, state] as const;
      });
    } catch (cause) {
      if (cause instanceof MutexPoisonedError)
        throw new TrustError('Storage');
      throw cause;
    }
  }
  async load(key: GrantKey): Promise<LiveHookGrant> {
    const [slot] = await this.apply(key, db => repository.read(db, key));
    return slot.retain();
  }
  async read(key: GrantKey): Promise<GrantState | null> {
    return (await this.apply(key, db => repository.read(db, key)))[1];
  }
  async update(key: GrantKey, expectedRevision: bigint, root: InstructionRootIdentity, configurationRevision: string, granted: boolean): Promise<GrantState> {
    const state = (await this.apply(key, db => repository.update(db, key, expectedRevision, root, configurationRevision, granted)))[1];
    if (state === null)
      throw new TrustError('Storage');
    return state;
  }
  async revoke(key: GrantKey, expectedRevision: bigint): Promise<GrantState> {
    const state = (await this.apply(key, db => repository.revoke(db, key, expectedRevision)))[1];
    if (state === null)
      throw new TrustError('Storage');
    return state;
  }
}
