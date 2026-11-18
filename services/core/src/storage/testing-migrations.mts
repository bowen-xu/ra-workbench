import {sources} from '../app/core-sources.mts';
import type {Connection} from './connection.mts';
import {migrateWithCatalogFunctions} from './migration-execution.mts';
import {registerProjectionFunctions, type ProjectionRuntime} from '../notes/projection-functions.mts';
/** Original cfg(test) migrate uses the exact same Core source selection. */
export async function migrate(connection: Connection, runtime?: ProjectionRuntime): Promise<void> {
  if (runtime !== undefined) registerProjectionFunctions(connection, runtime);
  const selected = sources();
  await migrateWithCatalogFunctions(connection, selected.paperAnalysisSource, selected.candidateRecoverySource);
}
