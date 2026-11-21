/** Original core/data_interface/bootstrap.rs::open_pair_observed cfg(test), c54f796. */
import type {LogIoCounters} from '@research-assistant/data-runtime';
import type {SqliteLog} from '@research-assistant/data-runtime/sqlite';
import type {Connection} from '../../../src/storage/connection.mts';
import type {AsyncMutex} from '../../../src/storage/synchronization.mts';
import {openPair} from '../../../src/data-interface/bootstrap.mts';
import {WorkerConnection} from '../../../src/storage/native-sqlite/worker-connection.mts';
import {sqliteLibraryResource} from '../../../src/app/sqlite-library-resource.mts';

export async function openPairObserved(raw: AsyncMutex<Connection>, filename: string, counters: LogIoCounters): Promise<SqliteLog> {
  const libraryPath = sqliteLibraryResource(process.platform, process.env.RESEARCH_ASSISTANT_SQLITE_LIBRARY);
  const guard = await raw.acquire(); let claimed: SqliteLog | undefined;
  try {
    return await openPair(guard.value, filename, log => {claimed = log;}, undefined, {
      connectionFactory: file => WorkerConnection.open(file, {libraryPath, ioCounters: counters.sharedState()}),
    });
  } catch (cause) {
    try {await claimed?.close();} catch (cleanup) {throw new AggregateError([cause, cleanup], 'OBSERVED_LOG_OPEN_CLEANUP_FAILED', {cause});}
    throw cause;
  } finally {guard.release();}
}
