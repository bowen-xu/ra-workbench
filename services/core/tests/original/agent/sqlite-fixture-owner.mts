import {after} from 'node:test';
import sqlite3 from '@appthreat/sqlite3';
import type {Connection} from '../../../src/storage/connection.mts';
import {openNoteProjectionRuntime} from '../../../src/notes/catalog/node-runtime.mts';
import {registerProjectionFunctions} from '../../../src/notes/projection-functions.mts';
import {sources} from '../../../src/app/core-sources.mts';

type CloseCallback=(this:FixtureConnection,error:Error|null)=>void;
export interface FixtureConnection extends Connection {close():Promise<void>;close(callback:CloseCallback):FixtureConnection;}

/** Original fixture SQL with the same warmed projection producer as AppStore.
 * Each connection owns its runtime. Close SQL callbacks before releasing Wasm;
 * node:test also drains connections whose original case omits explicit close.
 */
export async function openFixtureConnection(filename = ':memory:', closeOwner?: (connection: Connection) => Promise<void>): Promise<FixtureConnection> {
  const adapter = process.env.RA_CORE_TEST_SQL_ADAPTER ?? 'compatibility';
  if (adapter !== 'compatibility' && adapter !== 'worker') throw new Error('CORE_TEST_SQL_ADAPTER_INVALID');
  const runtime = await openNoteProjectionRuntime();
  let connection: Connection;
  try {
    if (adapter === 'worker') {
      const factory = sources().sqlConnectionFactory;
      if (factory === undefined) throw new Error('CORE_TEST_SQL_FACTORY_MISSING');
      connection = await factory(filename);
    } else connection = await sqlite3.open(filename);
  } catch (cause) {
    try {runtime.close();} catch (cleanup) {throw new AggregateError([cause, cleanup], 'fixture_sql_open_cleanup_failed');}
    throw cause;
  }
  const physicalClose = connection.close.bind(connection);
  let closing: Promise<void> | undefined;
  let runtimeClosed = false;
  const closeOwned = (): Promise<void> => {
    if (closing !== undefined) return closing;
    const operation = (async () => {
      if (connection.open) await physicalClose();
      if (!runtimeClosed) {runtime.close(); runtimeClosed = true;}
    })();
    closing = operation.catch(cause => {closing = undefined; throw cause;});
    return closing;
  };
  // The explicit async SQL port and its fallback share one real close owner.
  // A failed native close retains the projection runtime and permits a retry.
  function close():Promise<void>;
  function close(callback:CloseCallback):FixtureConnection;
  function close(callback?:CloseCallback):Promise<void>|FixtureConnection {
    const pending=closeOwned();
    if(callback===undefined)return pending;
    // Deliver legacy callbacks after the same SQL/runtime close settles. Callback
    // exceptions retain normal Node callback behavior outside the Promise chain.
    void pending.then(()=>queueMicrotask(()=>callback.call(owned,null)),cause=>{
      const error=cause instanceof Error?cause:new Error('fixture_sql_close_failed',{cause});
      queueMicrotask(()=>callback.call(owned,error));
    });
    return owned;
  }
  const owned=Object.assign(connection,{close});
  try {
    // Original fixed RAISE reasons declared by the authored failure fixtures;
    // no database/parameter-derived text is admitted to the public catalog.
    if (adapter === 'worker') {
      if (connection.declareErrorMessages === undefined) throw new Error('CORE_TEST_SQL_DIAGNOSTICS_MISSING');
      await connection.declareErrorMessages(['late link reset failure', 'title rollback', 'synthetic paste failure']);
    }
    connection.configure('integerMode', 'mixed');
    registerProjectionFunctions(connection, runtime);
  } catch (cause) {
    try {await close();} catch (cleanup) {throw new AggregateError([cause, cleanup], 'fixture_sql_registration_cleanup_failed');}
    throw cause;
  }
  after(() => closeOwner === undefined ? close() : closeOwner(owned));
  return owned;
}
