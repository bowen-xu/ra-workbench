import assert from 'node:assert/strict';
import {test} from 'node:test';
import * as shared from '@research-assistant/node-runtime/file-lock';
import * as originalCoreEntry from '../../src/runtime/file-lock.mts';

test('the original Core path and public Node package share the actual lock and supervisor owners', () => {
  assert.equal(originalCoreEntry.acquireOwnedFileLock, shared.acquireOwnedFileLock);
  assert.equal(originalCoreEntry.lockDescriptor, shared.lockDescriptor);
  assert.equal(originalCoreEntry.lockInWorker, shared.lockInWorker);
  assert.equal(originalCoreEntry.flockErrno, shared.flockErrno);
  assert.equal(originalCoreEntry.drainFileLocks, shared.drainFileLocks);
});
