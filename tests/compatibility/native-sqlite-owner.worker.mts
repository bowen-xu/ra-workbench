import {parentPort, workerData} from 'node:worker_threads';
import {NativeConnection} from '../../services/core/src/storage/native-sqlite/connection.mts';

const input: unknown = workerData;
if (parentPort === null || typeof input !== 'object' || input === null || !('libraryPath' in input) || typeof input.libraryPath !== 'string' || !('buffer' in input) || !(input.buffer instanceof SharedArrayBuffer) || input.buffer.byteLength !== 12) throw new Error('SQLITE_OWNER_FIXTURE_INVALID');
const words = new Int32Array(input.buffer), db = await NativeConnection.open(':memory:', {libraryPath: input.libraryPath});
try {
  await db.exec('create table reading_states(zoom real); insert into reading_states values(3.0)');
  db.authorizer(context => {
    if (context.code === 20 && context.argument1 === 'reading_states' && Atomics.compareExchange(words, 0, 0, 1) === 0) {
      Atomics.notify(words, 0);
      if (Atomics.wait(words, 1, 0, 15000) === 'timed-out') {Atomics.store(words, 2, 1); return 'deny';}
    }
    return 'allow';
  });
  // Admission happens before yielding to the callback: close must join this
  // accepted operation, finalize its cursor and then release callback slots.
  const read = db.get('select zoom from reading_states'), closing = db.close();
  const row = await read; await closing;
  parentPort.postMessage({row, closed: !db.open});
} finally {await db.close(); parentPort.close();}
