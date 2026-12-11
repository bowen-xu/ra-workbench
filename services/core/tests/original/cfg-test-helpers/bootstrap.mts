/** Original core/data_interface/bootstrap.rs::open_pair_observed cfg(test), c54f796. */
import type {LogIoCounters} from '@research-assistant/data-runtime';
import type {RaftLog} from '@research-assistant/data-runtime/raft';
import type {Connection} from '../../../src/storage/connection.mts';
import type {AsyncMutex} from '../../../src/storage/synchronization.mts';
import {openPair} from '../../../src/data-interface/bootstrap.mts';

export async function openPairObserved(raw: AsyncMutex<Connection>, directory: string, counters: LogIoCounters): Promise<RaftLog> {
  const guard = await raw.acquire(); let claimed: RaftLog | undefined;
  try {
    return await openPair(guard.value, directory, log => {claimed = log;}, undefined, {ioCounters: counters});
  } catch (cause) {
    try {await claimed?.close();} catch (cleanup) {throw new AggregateError([cause, cleanup], 'OBSERVED_LOG_OPEN_CLEANUP_FAILED', {cause});}
    throw cause;
  } finally {guard.release();}
}
