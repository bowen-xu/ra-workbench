/** Original commit/cancellation channel order and two-second boundaries. */
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {CancellationSignal} from '../../../../src/ai/provider/cancellation.mts';
import {channel, timeout} from './fixture.mts';

test('canceled_signal_cannot_claim_a_commit', async () => {
  const signal = new CancellationSignal(); await signal.cancel();
  assert.equal((await signal.commitIfActive(() => assert.fail('must not commit'))).ok, false);
});
test('claimed_commit_finishes_before_cancellation_is_published', async () => {
  const signal = new CancellationSignal(), entered = channel<void>(), release = channel<void>(), canceled = channel<void>();
  // Node has no blocking Rust closure on a separate executor thread. The same
  // actual commit gate must own this entire callback across its channel wait;
  // this is not a fake canceled flag or a replacement cancellation owner.
  const commit = signal.commitIfActive(async () => {
    entered.send(); await timeout(2000, release.promise); assert.equal(signal.isCancelled(), false);
  });
  await timeout(2000, entered.promise);
  const cancel = (async () => {await signal.cancel(); canceled.send();})();
  assert.equal(canceled.tryRecv(), 'Empty');
  release.send(); assert.equal((await commit).ok, true); await cancel;
  assert.equal(signal.isCancelled(), true); await canceled.promise;
});
