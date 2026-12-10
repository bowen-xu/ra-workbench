import assert from 'node:assert/strict';
import {test} from 'node:test';
import {defineSerde, SerdeError} from '@research-assistant/workbench-backend-sdk/serde';
import {copyDto, fromJson} from '../original/serde-value.mts';

interface SampleDto {
  readonly resourceId: string;
  readonly base: {readonly revision: bigint} | null;
  readonly roles: readonly (readonly [string, string])[];
  readonly tags: readonly (readonly [string, string])[];
}
const PairShape = {kind: 'tuple', items: [{kind: 'string'}, {kind: 'string'}]} as const;
const SampleDtoSerde = defineSerde<SampleDto>({
  kind: 'struct',
  denyUnknown: true,
  fields: {
    resourceId: {shape: {kind: 'string'}},
    base: {shape: {kind: 'option', item: {kind: 'struct', denyUnknown: true, fields: {revision: {shape: {kind: 'i64'}}}}}},
    roles: {shape: {kind: 'array', item: PairShape}},
    tags: {shape: {kind: 'array', item: PairShape}},
  },
});

test('owned original DTO edits preserve tuples and exact integers without changing decoded input', () => {
  const input = fromJson(SampleDtoSerde, {
    resourceId: 'synthetic', base: {revision: 9007199254740993n},
    roles: [['author', 'Original Ω']], tags: [['id', '10.1000/test']],
  });
  const before = structuredClone(input), owned = copyDto(input);
  const role = owned.roles[0]; assert.ok(role);
  role[1] = 'Edited Ω'; owned.tags.push(['alt', 'synthetic']);
  assert.notEqual(owned, input); assert.notEqual(owned.roles, input.roles);
  assert.deepEqual(input, before); assert.deepEqual(owned.base, {revision: 9007199254740993n});
  assert.deepEqual(owned.roles, [['author', 'Edited Ω']]);
  assert.deepEqual(SampleDtoSerde.decode(SampleDtoSerde.encode(owned)), owned);
});

test('original from-value decoding retains unknown fields for the actual strict wire decoder', () => {
  const valid = {resourceId: 'synthetic', base: null, roles: [], tags: []};
  assert.deepEqual(fromJson(SampleDtoSerde, valid), valid);
  assert.throws(() => fromJson(SampleDtoSerde, {...valid, unknownField: true}), SerdeError);
  assert.throws(() => fromJson(SampleDtoSerde, {...valid, roles: [['author']]}), SerdeError);
});
