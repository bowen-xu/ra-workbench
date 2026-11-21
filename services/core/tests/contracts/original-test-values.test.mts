import assert from 'node:assert/strict';
import {test} from 'node:test';
import {ContextMetadataInputV1Serde} from '@research-assistant/workbench-backend-sdk/context-metadata';
import {SerdeError} from '@research-assistant/workbench-backend-sdk/serde';
import {copyDto, fromJson} from '../original/serde-value.mts';

test('owned original DTO edits preserve tuples and exact integers without changing decoded input', () => {
  const input = fromJson(ContextMetadataInputV1Serde, {
    paperId: 'synthetic', base: {revision: 9007199254740993n},
    creators: [['author', 'Original Ω']], identifiers: [['doi', '10.1000/test']],
  });
  const before = structuredClone(input), owned = copyDto(input);
  const creator = owned.creators[0]; assert.ok(creator);
  creator[1] = 'Edited Ω'; owned.identifiers.push(['isbn', 'synthetic']);
  assert.notEqual(owned, input); assert.notEqual(owned.creators, input.creators);
  assert.deepEqual(input, before); assert.deepEqual(owned.base, {revision: 9007199254740993n});
  assert.deepEqual(owned.creators, [['author', 'Edited Ω']]);
  assert.deepEqual(ContextMetadataInputV1Serde.decode(ContextMetadataInputV1Serde.encode(owned)), owned);
});

test('original from-value decoding retains unknown fields for the actual strict wire decoder', () => {
  const valid = {paperId: 'synthetic', base: null, creators: [], identifiers: []};
  assert.deepEqual(fromJson(ContextMetadataInputV1Serde, valid), valid);
  assert.throws(() => fromJson(ContextMetadataInputV1Serde, {...valid, unknownField: true}), SerdeError);
  assert.throws(() => fromJson(ContextMetadataInputV1Serde, {...valid, creators: [['author']]}), SerdeError);
});
