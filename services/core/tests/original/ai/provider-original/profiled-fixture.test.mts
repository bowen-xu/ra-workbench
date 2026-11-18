/** Complete original fixture.rs profile refs/required-fields regression. */
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {profiledOverviewContent} from '../../../../src/ai/provider/fixture.mts';
import type {GenerationRequest} from '../../../../src/ai/provider/model.mts';
import {decodeJsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {json, object} from './fixture.mts';

test('fixture_returns_the_frozen_profile_refs_and_fields', () => {
  const request: GenerationRequest = {modelId: 'fixture-v1', messages: [{role: 'user', content: json({
    profileId: 'reviewed_profile_composition_v1', profileRefs: [{profileId: 'philosophical_conceptual', profileVersion: 1n}], requiredFields: ['research_question', 'argument'],
  })}], maxOutputTokens: 1000, thinkingMode: 'disabled', responseFormat: 'jsonObject', timeoutMs: 5000n};
  const content = profiledOverviewContent(request); assert.notEqual(content, undefined);
  if (content === undefined) assert.fail('profile-aware fixture response');
  const value = object(decodeJsonValue(Buffer.from(content)));
  assert.ok(Array.isArray(value.profileRefs) && Array.isArray(value.fields));
  assert.equal(object(value.profileRefs[0]).profileVersion, 1n); assert.equal(object(value.fields[1]).field, 'argument');
});
