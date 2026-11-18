/** Original projection identity tests call the actual private Core predicate, pending cfg(test) access. */
import assert from 'node:assert/strict';
import test from 'node:test';
import type {CatalogProjectionOutcome} from '@research-assistant/workbench-backend-sdk/catalog';
import {projectionIdsMatch} from '../../../../src/runtime-plugins/literature-trace/service/catalog.mts';
import {success, ids} from './catalog-original-fixture.mts';
test('get_success_requires_the_requested_identity_as_well_as_exactly_one_item', () => {
  const expected = ids(['requested']); assert.equal(projectionIdsMatch(success(['requested']), expected), true);
  for (const returned of [['different'], [], ['requested', 'different']]) assert.equal(projectionIdsMatch(success(returned), expected), false);
});
test('list_success_rejects_missing_extra_reordered_or_deduplicated_capture_targets', () => {
  const expected = ids(['a', 'b', 'a']);
  for (const returned of [[], ['a'], ['a', 'b'], ['a', 'b', 'a', 'c'], ['b', 'a', 'a'], ['a', 'a', 'b'], ['a', 'b', 'c']]) assert.equal(projectionIdsMatch(success(returned), expected), false);
});
test('exact_order_duplicates_empty_results_and_raw_identity_bytes_are_preserved', () => {
  const raw = ['  原始\0 ID  ', 'second', '  原始\0 ID  ']; let outcome = success(raw);
  if (outcome.kind === 'success') {
    // This predicate owns identity binding, not domain field projection/policy.
    outcome = {...outcome, items: outcome.items.map((item, index) => index !== 0 ? item : {...item, readingStatus: 'original-open-domain-value', creators: item.creators.map((creator, creatorIndex) => creatorIndex === 0 ? {...creator, role: 'original-open-role'} : creator)})};
  }
  const before = structuredClone(outcome); assert.equal(projectionIdsMatch(outcome, ids(raw)), true); assert.deepEqual(outcome, before); assert.equal(projectionIdsMatch(success([]), []), true); assert.equal(projectionIdsMatch(success(['extra']), []), false);
});
test('not_found_passes_identity_check_without_becoming_an_empty_success', () => {
  const outcome: CatalogProjectionOutcome = {kind: 'notFound'}; assert.equal(projectionIdsMatch(outcome, []), true); assert.equal(projectionIdsMatch(outcome, ids(['missing'])), true); assert.equal(projectionIdsMatch(outcome, ids(['a', 'missing', 'a'])), true); assert.deepEqual(outcome, {kind: 'notFound'});
});
