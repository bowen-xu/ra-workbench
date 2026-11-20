import {after} from 'node:test';
import sqlite3 from '@appthreat/sqlite3';
import type {Connection} from '../../../src/storage/connection.mts';
import {openNoteProjectionRuntime} from '../../../src/notes/catalog/node-runtime.mts';
import {registerProjectionFunctions} from '../../../src/notes/projection-functions.mts';
import {sources} from '../../../src/app/core-sources.mts';

/** Original fixture SQL with the same warmed projection producer as AppStore.
 * Each connection owns its runtime. Close SQL callbacks before releasing Wasm;
 * node:test also drains connections whose original case omits explicit close.
 */
export async function openFixtureConnection(filename = ':memory:'): Promise<Connection> {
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
  const close = async (): Promise<void> => {
    // Preserve the native Promise/callback API; failed close retains its runtime.
    if (connection.open) await connection.close();
    runtime.close();
  };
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
  after(close);
  return connection;
}
