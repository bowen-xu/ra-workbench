import {sources} from '../app/core-sources.mts';
import type {Connection} from './connection.mts';
import {migrateWithCatalogFunctions} from './migration-execution.mts';
/** Original cfg(test) migrate uses the exact same Core source selection. */
export async function migrate(connection: Connection): Promise<void> {
  const selected = sources();
  await migrateWithCatalogFunctions(connection, selected.paperAnalysisSource, selected.candidateRecoverySource);
}
