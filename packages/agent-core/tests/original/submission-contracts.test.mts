// Complete original tests/submission.rs at c54f796. Original validation and wire assertions.
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {decodeJsonValue, encodeJsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {SubmissionError, SubmissionInputSerde, validateSubmissionInput, validateSubmissionInputWithImageReferences,
  type SubmissionImageReference, type SubmissionInput} from '../../src/submission.mts';
import {assembleInstructions} from '../../src/instructions.mts';
import {array, object, type Owned} from './contracts-original-fixture.mts';

function input(): Owned<SubmissionInput> {
  return {remoteCompactionV2: null, skillInstructions: [], userInput: [], instructions: [], instructionConfigs: [], skills: [],
    text: 'question', model: {providerId: 'fixture', modelId: 'test', revision: null}, reasoningEffort: null, serviceTier: null, context: []};
}
const invalidInput = (cause: unknown): boolean => cause instanceof SubmissionError && cause.code === 'InvalidInput';
const json = (value: SubmissionInput) => decodeJsonValue(SubmissionInputSerde.encode(value));
const roundTrip = (value: SubmissionInput) => SubmissionInputSerde.decode(SubmissionInputSerde.encode(value));

test('remote_compaction_choice_preserves_legacy_encoding_and_provider_scope', () => {
  const old = input(), oldJson = json(old);
  assert.equal(Object.hasOwn(object(oldJson), 'remoteCompactionV2'), false);
  assert.deepEqual(SubmissionInputSerde.decode(encodeJsonValue(oldJson)), old);
  const next = old; next.remoteCompactionV2 = false;
  assert.throws(() => validateSubmissionInput(next), invalidInput);
  next.model.providerId = 'openai'; validateSubmissionInput(next);
  const encoded = json(next); assert.equal(object(encoded).remoteCompactionV2, false);
  assert.deepEqual(SubmissionInputSerde.decode(encodeJsonValue(encoded)), next);
});

test('context_materials_have_no_arbitrary_item_count_cap_but_still_require_unique_sources', () => {
  const draft = input();
  draft.context = Array.from({length: 1024}, (_, index) => ({sourceId: `source-${index}`, kind: 'note', resourceId: 'item', revision: 'version', anchor: null, text: 'evidence'}));
  validateSubmissionInput(draft);
  const first = draft.context[0], last = draft.context[1023]; assert.ok(first !== undefined && last !== undefined);
  last.sourceId = first.sourceId;
  assert.throws(() => validateSubmissionInput(draft), invalidInput);
});

test('structured_anchors_have_their_own_bound_and_count_toward_the_submission_budget', () => {
  const draft = input();
  draft.context = [{sourceId: 'source', kind: 'note', resourceId: 'item', revision: 'grant', anchor: 'a'.repeat(2048), text: 'directory'}];
  validateSubmissionInput(draft);
  const context = draft.context[0]; assert.ok(context !== undefined);
  context.anchor = 'a'.repeat(65537); assert.throws(() => validateSubmissionInput(draft));
  context.anchor = 'a'.repeat(65536); context.text = 'body'.repeat(2_097_152); assert.throws(() => validateSubmissionInput(draft));
  context.sourceId = 's'.repeat(1025); assert.throws(() => validateSubmissionInput(draft));
});

test('empty_text_requires_a_valid_frozen_image_manifest_without_changing_legacy_shape', () => {
  const draft = input(); draft.text = ''; assert.throws(() => validateSubmissionInput(draft));
  const reference: SubmissionImageReference = {source_id: 'source-one', content_sha256: 'a'.repeat(64), media_type: 'image/png', byte_size: 20n, ordinal: 0};
  validateSubmissionInputWithImageReferences(draft, [reference]);
  const encoded = object(json(draft)); assert.equal(encoded.text, ''); assert.equal(Object.hasOwn(encoded, 'images'), false);
  for (const invalid of [{...reference, ordinal: 1}, {...reference, byte_size: 0n}, {...reference, content_sha256: 'A'.repeat(64)}, {...reference, media_type: 'audio/wav'}]) {
    assert.throws(() => validateSubmissionInputWithImageReferences(draft, [invalid]));
  }
  const duplicate = {...reference, ordinal: 1, source_id: 'second'};
  assert.throws(() => validateSubmissionInputWithImageReferences(draft, [reference, duplicate]));
});

test('input_bounds_and_unknown_fields_fail_without_truncation', () => {
  let draft = input(); validateSubmissionInput(draft);
  draft.text = ' '; assert.throws(() => validateSubmissionInput(draft), invalidInput);
  draft.text = 'a'.repeat(1_048_577); validateSubmissionInput(draft);
  const longSourceId = 'context:' + JSON.stringify({kind: 'paperGroup', resourceId: 'paper-1', parts: Array.from({length: 40}, (_, index) => ({kind: 'source', resourceId: 'paper-1', attachmentId: `attachment-${index}-${'x'.repeat(40)}`}))});
  draft = input(); draft.text = '@LongPaperGroup analyze';
  draft.userInput = [{type: 'text', text: draft.text, textElements: [{startUtf16: 0n, endUtf16: 15n, itemIndex: 1n}]}, {type: 'mention', name: 'LongPaperGroup', target: {kind: 'file', sourceId: longSourceId, resourceId: 'paper-1', sourceUrl: null, revision: ''}}];
  validateSubmissionInput(draft);
  const forged = {...object(json(input())), images: ['image.png']};
  assert.throws(() => SubmissionInputSerde.decode(encodeJsonValue(forged)));
  draft = input(); draft.model.modelId = 'x'.repeat(257);
  assert.throws(() => validateSubmissionInput(draft), invalidInput);
});

test('source_versions_and_total_materialization_budget_are_required', () => {
  const draft = input(); draft.context.push({sourceId: 'S1', kind: 'note', resourceId: 'note-1', revision: 'v4', anchor: null, text: 'note'});
  const encoded = Buffer.from(SubmissionInputSerde.encode(draft)).toString('utf8');
  assert.deepEqual(SubmissionInputSerde.decode(Buffer.from(encoded)), draft);
  const context = draft.context[0]; assert.ok(context !== undefined);
  context.revision = ''; assert.throws(() => validateSubmissionInput(draft), invalidInput);
  context.revision = 'v4'; context.text = 'a'.repeat(8_388_609);
  assert.throws(() => validateSubmissionInput(draft), invalidInput);
});

test('frozen_instructions_round_trip_without_changing_legacy_records', () => {
  const draft = input(), legacy = json(draft);
  assert.equal(Object.hasOwn(object(legacy), 'instructions'), false);
  assert.deepEqual(SubmissionInputSerde.decode(encodeJsonValue(legacy)), draft);
  draft.instructions = assembleInstructions([{environment_id: 'item', scope_id: '.', source_id: 'AGENTS.md', revision: 'sha256:fixture', text: 'Use local style.'}], 1024n);
  validateSubmissionInput(draft);
  const encoded = object(json(draft)), instructions = array(encoded.instructions); const first = instructions[0]; assert.ok(first !== undefined);
  assert.equal(object(first).disposition, 'included');
  assert.deepEqual(SubmissionInputSerde.decode(encodeJsonValue(encoded)), draft);
  const invalid = {...encoded, instructions: [{...object(first), grant: true}, ...instructions.slice(1)]};
  assert.throws(() => SubmissionInputSerde.decode(encodeJsonValue(invalid)));
  const fragment = draft.instructions[0]; assert.ok(fragment !== undefined); draft.instructions.push(structuredClone(fragment));
  assert.throws(() => validateSubmissionInput(draft), invalidInput); draft.instructions.pop();
  fragment.originalBytes = 0n; assert.throws(() => validateSubmissionInput(draft), invalidInput);
  fragment.originalBytes = 1_048_577n; fragment.text = 'a'.repeat(1_048_577);
  assert.throws(() => validateSubmissionInput(draft), invalidInput);
});

test('frozen_config_is_round_tripped_validated_and_omitted_for_legacy_inputs', () => {
  const submission = input(); assert.equal(Buffer.from(SubmissionInputSerde.encode(submission)).toString('utf8').includes('instructionConfigs'), false);
  submission.instructionConfigs.push({environment_id: 'workspace:fixture', layers: [{origin: {tier: 'workspace', source_id: 'agent.toml', revision: 'hash1'}, instructions: {max_bytes: 0n, fallback_filenames: null}}]});
  validateSubmissionInput(submission);
  const encoded = Buffer.from(SubmissionInputSerde.encode(submission)).toString('utf8'); assert.deepEqual(SubmissionInputSerde.decode(Buffer.from(encoded)), submission);
  const original = structuredClone(submission), config = submission.instructionConfigs[0]; assert.ok(config !== undefined); const layer = config.layers[0]; assert.ok(layer !== undefined);
  layer.origin.revision = 'hash2'; assert.notDeepEqual(submission, original);
  submission.instructionConfigs.push(structuredClone(config)); assert.throws(() => validateSubmissionInput(submission), invalidInput);
});

test('skills_preserve_frozen_identity_and_invocation_without_native_paths', () => {
  const draft = input(); assert.equal(Object.hasOwn(object(json(draft)), 'skills'), false);
  draft.skills.push({descriptor: {identity: {environment_id: 'item', source_id: 'review/SKILL.md', revision: 'version-1'}, name: 'Review', description: 'Review the workspace', allow_implicit_invocation: false}, explicit: true});
  validateSubmissionInput(draft);
  const encoded = object(json(draft)); assert.deepEqual(SubmissionInputSerde.decode(encodeJsonValue(encoded)), draft);
  const skills = array(encoded.skills), firstJson = skills[0]; assert.ok(firstJson !== undefined);
  const invalid = {...encoded, skills: [{...object(firstJson), root: '/tmp/forged'}, ...skills.slice(1)]};
  assert.throws(() => SubmissionInputSerde.decode(encodeJsonValue(invalid)));
  const first = draft.skills[0]; assert.ok(first !== undefined); draft.skills.push(structuredClone(first));
  const second = draft.skills[1]; assert.ok(second !== undefined); second.descriptor.identity.revision = 'version-2';
  assert.throws(() => validateSubmissionInput(draft), invalidInput);
});

test('service_tier_is_frozen_without_reencoding_legacy_submissions', () => {
  const legacy = input(), encoded = object(json(legacy)); assert.equal(Object.hasOwn(encoded, 'serviceTier'), false);
  assert.deepEqual(SubmissionInputSerde.decode(encodeJsonValue(encoded)), legacy);
  const fast = legacy; fast.model.providerId = 'openai'; fast.serviceTier = 'fast'; validateSubmissionInput(fast);
  const fastJson = object(json(fast)); assert.equal(fastJson.serviceTier, 'fast'); assert.deepEqual(roundTrip(fast), fast);
  fast.serviceTier = 'flex'; assert.throws(() => validateSubmissionInput(fast), invalidInput);
  fast.serviceTier = 'fast'; fast.model.providerId = 'deepseek'; assert.throws(() => validateSubmissionInput(fast), invalidInput);
});
