/** A kind of submission a package provides, as Core's tests stand in for the package that
 * provides it (plan 5.18, fourth step). Core's checks cannot run that package, so this
 * stand-in declares the kind the way the package does, with a preamble of its own, and
 * answers its scope check the way the package's operation does: the resource is one the
 * package has, and with a conversation it is still usable. Core's own transaction checks
 * the binding. The operations themselves are exercised with the package, in the package's
 * own repository. The test-only store constructor installs it, as it installs the test
 * sources. */
import {PluginDeclaredError} from '../../src/plugin-data/errors.mts';
import {SessionKindProviders, type SessionBindingTarget, type SessionKindRunner, type SessionScopeCheck} from '../../src/agent/session-kinds.mts';
import type {Connection} from '../../src/storage/connection.mts';
import type {AppStore} from '../../src/storage/index.mts';
import type {ConfirmedWorkspace} from '../../src/agent/repository/execution-workspaces.mts';
import type {Bound} from '../../src/agent/workspace-scope.mts';

/** The kind the package declares, as a conversation binding stores it. */
export const KIND = 'manuscript';
const PACKAGE = 'c'.repeat(64), CHECK = 'confirm_scope';

/** The scope of a session as the package confirms it: the resource is one the package has,
 * and a conversation's session needs it to be usable. */
async function confirm(db: Connection, check: SessionScopeCheck | SessionBindingTarget): Promise<void> {
  let row;
  try {row = await db.get('select status from manuscripts where id=?1', [check.resourceId]);} catch {throw 'unavailable';}
  if (row === undefined) throw 'unbound';
  if (check.conversationId !== null && row.status !== 'active') throw 'unbound';
}

/** The kind provided to a store by `run`, the way the application composes it. */
export function kindsWith(run: SessionKindRunner): SessionKindProviders {
  return SessionKindProviders.new([{pluginId: 'sample-host', packageKey: PACKAGE,
    submissionKinds: [{kind: KIND, instructions: 'Synthetic assistant of a kind a package provides.\n\n', check: {operation: CHECK, capability: 'scope.sessions'}}]}], run).providers!;
}

/** The kind with this stand-in as its provider, over any read of a connection: a store's, or
 * the connection of a catalog a fixture composes without a store. */
export function kindsReading(read: <T>(operation: (db: Connection) => Promise<T>) => Promise<T>): SessionKindProviders {
  return kindsWith(async call => {
    if (call.operation !== CHECK) throw new Error('not asked');
    return read(async db => {
      try {await confirm(db, call.payload as unknown as SessionScopeCheck | SessionBindingTarget);} catch (code) {throw new PluginDeclaredError(String(code), 'the scope is not confirmed', {});}
      return null;
    });
  });
}

/** The kind with this stand-in as its provider, for one store. The operation has the transaction a package's operation has. */
export function scopeKinds(store: AppStore): SessionKindProviders {
  return kindsReading(operation => store.connection().then(async guard => {
    try {const db = guard.raw; await db.exec('BEGIN DEFERRED'); try {return await operation(db);} finally {await db.exec('ROLLBACK').catch(() => undefined);}} finally {await guard.close();}
  }));
}

/** A store whose kind is provided by the stand-in. */
export const withScope = (store: AppStore): AppStore => store.withSessionKinds(scopeKinds(store));

/** The scope a test supplies directly where it holds the connection itself and so cannot ask before a transaction: the resource, or a binding or a receipt naming it. Core's transaction checks its own records, and that the scope names the binding's resource. */
export const confirmedScope = (of: string | Bound): ConfirmedWorkspace => ({resource: typeof of === 'string' ? of : of.manuscript_id});
