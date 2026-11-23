import {Database} from '../../../../src/data-interface/database.mts';
import {AppStore} from '../../../../src/storage/app-store.mts';
import {AgentSessionService} from '../../../../src/agent/service.mts';
import {SqliteSubmissionStore} from '../../../../src/agent/repository/submissions.mts';
import type {Transport} from './fixture.mts';
import type {OriginalArcBinding, OriginalOwnerReference, WeakDatabaseOwner} from './original-arc-contract.mts';

type DatabaseState = {open: boolean};

/**
 * Deterministic Node owner for the original Arc/Weak assertions.
 *
 * JavaScript garbage collection cannot express the Rust test's exact
 * `upgrade() == None` point. The migrated owners therefore use an explicit
 * close barrier: every physical database is closed once, and its weak view is
 * invalidated only after that close settles. This keeps the assertion tied to
 * the real SQL/log owner instead of a GC timing heuristic or an `isClosed`
 * fixture flag.
 */
export class OriginalArcNode implements OriginalArcBinding {
  private readonly states = new WeakMap<Database, DatabaseState>();

  weakDatabaseOwner(database: Database): WeakDatabaseOwner {
    let state = this.states.get(database);
    if (state === undefined) {
      state = {open: true};
      this.states.set(database, state);
    }
    return {upgrade: () => state?.open === true ? database : null};
  }

  async releaseOriginalReferences(owners: readonly OriginalOwnerReference[]): Promise<void> {
    const databases = new Set<Database>();
    for (const owner of owners) {
      if (owner instanceof AgentSessionService) {
        await owner.shutdown();
      } else if (owner instanceof Database) {
        databases.add(owner);
      } else if (owner instanceof AppStore) {
        databases.add(owner.sharedAgentConnection());
      } else if (owner instanceof SqliteSubmissionStore) {
        databases.add(owner.connection);
      } else if (isAsyncDisposable(owner)) {
        await owner[Symbol.asyncDispose]();
      } else {
        throw new TypeError('ORIGINAL_ARC_OWNER_UNSUPPORTED');
      }
    }
    for (const database of databases) {
      await database.close();
      const state = this.states.get(database);
      if (state !== undefined) state.open = false;
    }
  }
}

function isAsyncDisposable(value: unknown): value is AsyncDisposable {
  return typeof value === 'object' && value !== null
    && Symbol.asyncDispose in value
    && typeof (value as {[Symbol.asyncDispose]?: unknown})[Symbol.asyncDispose] === 'function';
}

export type {Transport};
