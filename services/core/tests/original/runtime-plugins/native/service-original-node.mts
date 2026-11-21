/** Original cfg(test) host hooks, on the same production service and process owner. */
import assert from 'node:assert/strict';
import {NativePreviewService} from '../../../../src/runtime-plugins/native/index.mts';
import type {NativeHost} from '../../../../src/runtime-plugins/native/transport.mts';
import {deadline, waitOwned} from '../../../../src/runtime-plugins/native/owned-task.mts';

export class OriginalNativePreviewService extends NativePreviewService {
  get hostForTest(): NativeHost | null {return this.host;}
  get cleanupFenceForTest() {return this.cleanupFailed;}
  lockHostForTest() {return this.hostMutex.acquire();}
  async installHostForTest(host: NativeHost): Promise<void> {
    const slot = await this.hostMutex.acquire();
    try {assert.equal(this.host, null); this.host = host;} finally {slot.release();}
  }
  async terminateActiveHostForTest(): Promise<string> {
    const slot = await this.hostMutex.acquire();
    try {
      const host = this.host;
      assert.ok(host, 'actual writing host is initialized');
      const instance = host.instanceId;
      assert.equal(host.process.exit(), null); host.process.terminate();
      await deadline(8000, signal => waitOwned((async () => {while (await host.process.nextOutput() !== null) {}})(), signal));
      const exit = host.process.exit(); assert.ok(exit); assert.equal(exit.signal, 9);
      return instance;
    } finally {slot.release();}
  }
}
