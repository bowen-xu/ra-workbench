/** Original core/data_interface/bootstrap.rs::open_pair_observed cfg(test), c54f796. */
import type {LogIoCounters} from '@research-assistant/data-runtime';
import type {SqliteLog} from '@research-assistant/data-runtime/sqlite';
import type {Connection} from '../../../src/storage/connection.mts';
import type {AsyncMutex} from '../../../src/storage/synchronization.mts';
import {openPairImpl} from '../../../src/data-interface/bootstrap.mts';

export function openPairObserved(raw: AsyncMutex<Connection>, filename: string, counters: LogIoCounters): Promise<SqliteLog> {
  return openPairImpl(raw, filename, undefined, counters);
}
