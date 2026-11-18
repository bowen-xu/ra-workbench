import {parentPort, workerData} from 'node:worker_threads';
import {flockErrno} from './file-lock.mts';

// The descriptor belongs solely to the parent FileHandle. This worker never
// opens/closes it, and must exit before that owner may close or reuse it.
const input: unknown = workerData;
if (parentPort === null || input === null || typeof input !== 'object'
  || !('fd' in input) || typeof input.fd !== 'number' || !Number.isInteger(input.fd)
  || input.fd < -2147483648 || input.fd > 2147483647
  || !('mode' in input) || (input.mode !== 'exclusive' && input.mode !== 'shared')) {
  throw new Error('Invalid owned file-lock worker input.');
}
parentPort.postMessage({errno: flockErrno(input.fd, input.mode, false)});
parentPort.close();
