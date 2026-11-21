/** All original structured_generation/prompt/tests.rs helpers and four cases. */
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import type {ContextText, SubmissionInput} from '@research-assistant/agent-core/submission';
import {validate} from '@research-assistant/agent-core/user-input';
import {CandidatePayloadSerde, candidatePayloadKind} from '@research-assistant/workbench-backend-sdk/candidate-contracts';
import {readShape} from '@research-assistant/workbench-backend-sdk/serde';
import type {PaperTaskPrompt} from '@research-assistant/workbench-backend-sdk/analysis-workflow/prompt';
import type {JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import type {ProviderInput} from '../../../../src/ai/generation-contracts.mts';
import {decorateSubmission, promptResource} from '../../../../src/ai/structured-generation-support.mts';
import {providerMessages} from '../../../../src/ai/paper-reading-shared-transport.mts';
import {bindTaskSkill} from '../../../../src/ai/structured-generation.mts';
import {installDefaults} from '../../../../src/agent/skills/bundled.mts';
import {setEnabled} from '../../../../src/agent/config/skills.mts';
import * as documents from '../../../../src/system-documents/index.mts';
import {json} from './fixture.mts';

function grant(id: string, resource: JsonValue, kind: string | null): ContextText {
  return {sourceId: `grant:${id}`, kind: 'paper', resourceId: id, revision: `frozen:${id}`,
    anchor: json({content: 'resourceGrant', resource, sourceUrl: `source://library/paper/${id}`, resourceKind: kind, contextAccess: 'readWrite'}), text: 'Available; body not loaded'};
}
function grants(kind: string): ContextText[] {return [
  grant('paper', {kind: 'paper', resourceId: 'paper', attachmentId: 'pdf-1'}, null),
  grant('target', {kind: 'structuredObject', resourceId: 'target', access: 'readWrite'}, kind),
  grant('template', {kind: 'structuredObject', resourceId: 'template', access: 'readOnly'}, 'readingTemplate')];}
function acceptedPrompt(): PaperTaskPrompt {const text = '将画像以 paper_portrait_v1 JSON 对象写入目标文件。配置 🧪'; return {text, userInput: [{type: 'text', text, textElements: []}]};}
function submission(kind: string): SubmissionInput {
  const prompt = acceptedPrompt(); return {remoteCompactionV2: null, text: prompt.text, userInput: prompt.userInput, context: grants(kind),
    model: {providerId: 'test', modelId: 'test', revision: null}, reasoningEffort: null, serviceTier: null, instructions: [], instructionConfigs: [], skills: [], skillInstructions: []};
}
test('outgoing_provider_user_message_is_the_admitted_task_not_the_legacy_envelope', () => {
  const admitted = submission('structuredReading');
  let input: ProviderInput = {auditText: 'old audit', systemText: 'No tools. Return JSON only.', messages: [{role: 'user', text: '[{"kind":"task_prompt","content":"old"}]',
    images: [{contextItemId: 'old-picture', contextText: 'preloaded excerpt', dataUrl: 'not an image'}]}]};
  input = decorateSubmission(input, admitted, 'Synthetic accepted task policy'); assert.equal(input.auditText, admitted.text);
  const messages = providerMessages(input, false), last = messages.at(-1); assert.equal(last?.kind, 'user'); assert.ok(last?.kind === 'user');
  assert.deepEqual(last.content[0], {kind: 'text', text: admitted.text}); assert.equal(messages.length, 2);
  assert.equal(last.content.length, 1, 'source bodies and figures must be read on demand');
});
test('typed_task_skill_is_versioned_and_cannot_bypass_disabled_policy', async () => {
  const root = await mkdtemp(join(tmpdir(), 'structured-skill-original-')); try {
    await installDefaults(root); const input = await bindTaskSkill(root, 'portrait', submission('portrait'));
    assert.ok(input.text.startsWith('按照 @generate-paper-portrait')); assert.ok(input.text.includes('paper_portrait_v1 JSON 对象'));
    assert.ok(!input.text.includes('quoteExact')); assert.ok(!input.text.includes('Do not invoke any tool'));
    validate(input.userInput, input.text); assert.ok(input.skills.some(skill => skill.explicit && skill.descriptor.name === 'generate-paper-portrait'));
    assert.ok(input.skillInstructions.some(skill => skill.contents.includes('coverage is a string')));
    const skill = input.skillInstructions.find(skill => skill.name === 'generate-paper-portrait'); assert.ok(skill);
    const example = skill.contents.split('```json\n')[1]?.split('\n```')[0]; assert.ok(example);
    const value = CandidatePayloadSerde.decode(Buffer.from(example)); assert.equal(candidatePayloadKind(value), 'paper_portrait_v1');
    await setEnabled(root, '.agents/skills/generate-paper-portrait/SKILL.md', false); await assert.rejects(bindTaskSkill(root, 'portrait', input));
  } finally {await rm(root, {recursive: true, force: true});}
});
test('runtime_prompt_override_is_persisted_for_policy_input', async () => {
  const root = await mkdtemp(join(tmpdir(), 'structured-prompt-original-')); try {
    const before = await documents.read(root, 'structured-task'), content = `${before.content}\nCurrent runtime prompt rule.\n`;
    const saved = await documents.write(root, before.id, before.revision, content, before.baseline); assert.notEqual(saved.content, saved.baseline);
    const task = await documents.read(root, 'structured-task'), contract = await documents.read(root, 'structured-reading-contract');
    assert.equal(task.content, content); assert.ok(task.content.includes('Current runtime prompt rule.')); assert.notEqual(contract.content, '');
  } finally {await rm(root, {recursive: true, force: true});}
});
test('context_classification_passes_owned_resource_facts_to_prompt_policy', () => {
  const sources = grants('portrait'), paper = sources[0], other = sources[1]; assert.ok(paper); assert.ok(other);
  assert.deepEqual(promptResource(paper), {paper: {resourceId: 'paper', attachmentId: 'pdf-1'}});
  assert.equal(promptResource(other), 'other');
  const catalog = grant('catalog', {kind: 'templateCatalog', resourceId: 'catalog', access: 'readOnly'}, 'templateCatalog');
  assert.equal(promptResource(catalog), 'templateCatalog'); assert.equal(promptResource({...paper, anchor: null}), null);
});
