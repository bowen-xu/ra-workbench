import {sources} from '../app/core-sources.mts';
import type {Connection} from './connection.mts';
import {migrateWithCatalogFunctions} from './migration-execution.mts';
import {registerProjectionFunctions, type ProjectionRuntime} from '../notes/projection-functions.mts';
import {openNoteProjectionRuntime} from '../notes/catalog/node-runtime.mts';
import {projectionRuntimeFor} from '../notes/catalog/text-projection.mts';
/** Original cfg(test) migrate uses the exact same Core source selection. */
export async function migrate(connection: Connection, runtime?: ProjectionRuntime): Promise<void> {
  let owned: Awaited<ReturnType<typeof openNoteProjectionRuntime>> | undefined;
  if (runtime === undefined) {
    try {runtime = projectionRuntimeFor(connection);} catch {owned = await openNoteProjectionRuntime(); runtime = owned;}
    if (owned !== undefined) {
      const close = connection.close.bind(connection); let released = false;
      connection.close = async () => {await close(); if (!released && !connection.open) {released = true; owned?.close();}};
    }
  }
  registerProjectionFunctions(connection, runtime);
  const selected = sources();
  await migrateWithCatalogFunctions(connection, selected.paperAnalysisSource, selected.candidateRecoverySource, runtime);
}
