/** Original retrieval manager cases. */
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {CancellationSignal} from '../../../../src/ai/provider/cancellation.mts';
import {ConceptRetrievalManager} from '../../../../src/runtime-plugins/literature-retrieval/manager.mts';
function register(manager: ConceptRetrievalManager, id: string): CancellationSignal {
  const method: unknown = Reflect.get(manager, 'register'); assert.ok(typeof method === 'function');
  const signal: unknown = Reflect.apply(method, manager, [id]); assert.ok(signal instanceof CancellationSignal); return signal;
}
test('cancellation_is_scoped_to_the_registered_preview', async () => {
  const manager = new ConceptRetrievalManager(), first = register(manager, 'preview-1'), second = register(manager, 'preview-2'); assert.equal(await manager.cancel('preview-1'), true); assert.equal(first.isCancelled(), true); assert.equal(second.isCancelled(), false); manager.release('preview-1'); assert.equal(await manager.cancel('missing'), false);
});
test('owned_registration_releases_on_return_and_unwind_without_releasing_other_slots', async () => {
  const manager = new ConceptRetrievalManager(); using other = manager.registerOwned('other'); const registration = manager.registerOwned('request'); assert.throws(() => manager.registerOwned('request')); registration[Symbol.dispose](); assert.equal(await manager.cancel('request'), false);
  assert.throws(() => {using registration = manager.registerOwned('request'); throw new Error('synthetic preview panic');}); assert.equal(await manager.cancel('request'), false); assert.equal(await manager.cancel('other'), true); assert.equal(other.signal().isCancelled(), true);
});
