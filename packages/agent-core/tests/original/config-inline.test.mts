// Original agent-core/src/config.rs inline tests at c54f796; source transfer only.
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {ConfigError, InstructionConfigPatchSerde, MAX_INSTRUCTION_BYTES, resolveInstructionConfig,
  type ConfigLayer, type ConfigTier, type InstructionConfigPatch} from '../../src/config.mts';
const defaults = (): InstructionConfigPatch => ({max_bytes: null, fallback_filenames: null});
function layer(tier: ConfigTier, id: string, patch: InstructionConfigPatch): ConfigLayer {
  return {origin: {tier, source_id: id, revision: 'v1'}, instructions: patch};
}
const error = (code: ConfigError['code']) => (cause: unknown): boolean => cause instanceof ConfigError && cause.code === code;
test('precedence_preserves_independent_field_origins_and_empty_overrides', () => {
  const user = layer('user', 'user', {max_bytes: 8192n, fallback_filenames: ['TEAM.md']});
  const workspace = layer('workspace', 'project', {...defaults(), fallback_filenames: ['PROJECT.md']});
  let resolved = resolveInstructionConfig([structuredClone(user), structuredClone(workspace)]);
  assert.equal(resolved.max_bytes.value, 8192n);
  assert.deepEqual(resolved.max_bytes.origin, user.origin);
  assert.deepEqual(resolved.fallback_filenames.value, ['PROJECT.md']);
  assert.deepEqual(resolved.fallback_filenames.origin, workspace.origin);
  const turn = layer('turn', 'turn', {max_bytes: 0n, fallback_filenames: []});
  resolved = resolveInstructionConfig([user, workspace, structuredClone(turn)]);
  assert.equal(resolved.max_bytes.value, 0n);
  assert.equal(resolved.fallback_filenames.value.length, 0);
  assert.deepEqual(resolved.max_bytes.origin, turn.origin);
  const initial = resolveInstructionConfig([]);
  assert.equal(initial.max_bytes.value, 32768n);
  assert.equal(initial.max_bytes.origin, null);
});
test('invalid_shadowed_settings_order_and_duplicate_sources_are_rejected', () => {
  const user = layer('user', 'user', defaults());
  let turn = layer('turn', 'turn', defaults());
  assert.throws(() => resolveInstructionConfig([structuredClone(turn), structuredClone(user)]), error('InvalidLayer'));
  assert.throws(() => resolveInstructionConfig([structuredClone(user), structuredClone(user)]), error('InvalidLayer'));
  for (const patch of [{...defaults(), max_bytes: MAX_INSTRUCTION_BYTES + 1n},
    {...defaults(), fallback_filenames: ['../AGENTS.md']}, {...defaults(), fallback_filenames: ['X'.repeat(256)]}]) {
    const bad = layer('user', 'user', patch);
    assert.throws(() => resolveInstructionConfig([bad, structuredClone(turn)]), error('InvalidSetting'));
  }
  turn = {...turn, origin: {...turn.origin, revision: ''}};
  assert.throws(() => resolveInstructionConfig([turn]), error('InvalidLayer'));
});
test('scope_layers_inherit_and_settings_cannot_smuggle_authority', () => {
  const root = layer('directory', '.', {...defaults(), max_bytes: 4000n});
  const child = layer('directory', 'chapter', {...defaults(), max_bytes: 2000n});
  assert.equal(resolveInstructionConfig([root, child]).max_bytes.value, 2000n);
  assert.throws(() => InstructionConfigPatchSerde.decode(Buffer.from('{"granted":true}')));
  assert.throws(() => InstructionConfigPatchSerde.decode(Buffer.from('{"max_bytes":-1}')));
});
