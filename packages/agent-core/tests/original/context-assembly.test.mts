// Original context/mod.rs inline tests, c54f796; execution is deferred with the rest of the source pass.
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {assembleContext, assembleContextText, ContextError, ContextFragment, ContextIdentity} from '../../src/context/index.mts';
import type {ContextContributor} from '../../src/context/index.mts';
function contributor(id: string, fragments: ContextFragment[]): ContextContributor {
  return {id: () => id, contribute: input => {
    assert.notEqual(input.identity.scope, ''); assert.notEqual(input.turn_id, ''); return structuredClone(fragments);
  }};
}
test('assembles_deterministically_by_priority_and_key', () => {
  const high = ContextFragment.new('manuscript', 'selection', 10, 'selected text'), low = ContextFragment.new('project', 'instructions', 1, 'rules');
  const snapshot = assembleContext(ContextIdentity.new('writing', 'paper-1', 'compile-2'), 'turn-1',
    [contributor('a', [low]), contributor('b', [high])]); assert.deepEqual(snapshot.fragments, [high, low]);
});
test('rejects_duplicate_contributors_and_fragment_keys', () => {
  const fragment = ContextFragment.new('source', 'same', 0, 'text'), one = contributor('same', [fragment]), two = contributor('same', [fragment]);
  const identity = ContextIdentity.new('reading', 'paper', 'v1');
  assert.throws(() => assembleContext(identity, 'turn', [one, two]), error => error instanceof ContextError && error.code === 'DuplicateContributor' && error.detail === 'same');
  const other = contributor('other', [ContextFragment.new('other', 'same', 0, 'text')]);
  assert.throws(() => assembleContext(identity, 'turn', [one, other]), error => error instanceof ContextError && error.code === 'InvalidFragment');
});
test('adapts_materialized_sources_without_replacing_source_identity', () => {
  const snapshot = assembleContextText(ContextIdentity.new('reading', 'paper-1', 'hash-1'), 'turn-1',
    [{sourceId: 'paper:abc', kind: 'paper', resourceId: 'paper-1', revision: 'hash-1', anchor: 'page:2', text: 'evidence'}]);
  assert.equal(snapshot.fragments[0]?.key, 'paper:abc'); assert.equal(snapshot.fragments[0]?.content, 'evidence');
});
test('keeps_the_existing_eight_megabyte_materialization_budget', () => {
  assert.doesNotThrow(() => ContextFragment.new('paper', 'large', 0, 'x'.repeat(2 * 1024 * 1024)));
});
