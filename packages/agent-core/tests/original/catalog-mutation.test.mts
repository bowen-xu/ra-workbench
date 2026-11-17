// Original inline tests from conversation/catalog/mutation.rs at Workbench c54f796.
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {validateCreateBound, validateRename} from '../../src/conversation/catalog/mutation.mts';
import {CatalogError} from '../../src/conversation/catalog.mts';
const operation_id = '00000000-0000-0000-0000-000000000001';
const id = '00000000-0000-0000-0000-000000000002';
const nil = '00000000-0000-0000-0000-000000000000';
function invalidInput(error: unknown): boolean {return error instanceof CatalogError && error.code === 'InvalidInput';}

test('creation_preserves_raw_binding_and_has_a_distinct_operation_identity', () => {
  const command = {operation_id, id, binding: {kind: 'note' as const, resourceId: ' note '}};
  validateCreateBound(command);
  assert.equal(command.binding.resourceId, ' note ');
  for (const resourceId of [' ', 'x'.repeat(257), 'bad\0id']) {
    assert.throws(() => validateCreateBound({...command, binding: {...command.binding, resourceId}}), invalidInput);
  }
  assert.throws(() => validateCreateBound({...command, operation_id: nil}), invalidInput);
});

test('rename_keeps_raw_intent_and_treats_expected_title_as_an_opaque_cas', () => {
  const command = {operation_id, id, expected_title: '旧'.repeat(200) + '\0', title: ' New title '};
  validateRename(command);
  assert.equal(command.title, ' New title ');
  assert.notDeepEqual(command, {...command, title: 'New title'});
  for (const title of [' ', 'x'.repeat(181), 'bad\0title']) {
    assert.throws(() => validateRename({...command, title}), invalidInput);
  }
});
