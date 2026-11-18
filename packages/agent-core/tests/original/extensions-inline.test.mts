// Original agent-core/src/extensions.rs inline tests at c54f796; source only.
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {ExtensionError, ExtensionRegistry, type ExtensionDescriptor} from '../../src/extensions.mts';
function descriptor(revision: string): ExtensionDescriptor {
  return {environment_id: 'project', server_id: 'literature', revision,
    tools: [{name: 'search', description: 'search sources', input_schema: {type: 'object'}}]};
}
const error = (code: ExtensionError['code']) => (cause: unknown): boolean => cause instanceof ExtensionError && cause.code === code;
test('requires_turn_approval_and_exact_revision', () => {
  const registry = new ExtensionRegistry(); registry.register(descriptor('r1'));
  const approved = new Set<string>();
  assert.throws(() => registry.authorize('literature', 'r1', 'literature__search', approved), error('Unauthorized'));
  approved.add('literature');
  assert.throws(() => registry.authorize('literature', 'old', 'literature__search', approved), error('Stale'));
  registry.authorize('literature', 'r1', 'literature__search', approved);
});
test('rejects_duplicate_names_and_invalid_schema', () => {
  const registry = new ExtensionRegistry(); registry.register(descriptor('r1'));
  assert.throws(() => registry.register(descriptor('r2')), error('Duplicate'));
  const original = descriptor('r3');
  const invalid: ExtensionDescriptor = {...original, server_id: 'other', tools: original.tools.map((tool, index) => index === 0 ? {...tool, input_schema: null} : tool)};
  assert.throws(() => registry.register(invalid), error('Invalid'));
});
