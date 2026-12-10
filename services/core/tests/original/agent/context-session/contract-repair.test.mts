import {describe, expect, it} from 'vitest';
import {encodeJsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {addressFor} from '../../../../src/agent/context-session/resource-tools/source-link.mts';

// Original context_session/tests.rs:213, c54f79601cc6bd5fb778b939535a4ef95dd32d70.
// Keep both original rejection assertions; this is not the remaining SQL/lifecycle suite.
it('source_deserialization_rejects_client_content_or_arbitrary_paths', async () => {
  const {ResourceSerde} = await import('../../../../src/agent/context-session/sources/contracts.mts');
  expect(() => ResourceSerde.decode(encodeJsonValue({kind: 'paper', resourceId: 'x', text: 'injected'}))).toThrow();
  expect(() => ResourceSerde.decode(encodeJsonValue({kind: 'unknown', resourceId: 'x'}))).toThrow();
});

describe('repair_source_link_uses_authorized_identity_and_typed_anchor', () => {
  it('formats the current authorized attachment instead of an anchor path', () => {
    expect(addressFor({kind: 'paper', resourceId: 'paper', attachmentId: 'file', pageIndex: null}, '{"sourceUrl":"file:///private/example"}'))
      .toBe('source://library/paper/file');
  });
  it('retains the original source address for historical sources', () => {
    expect(addressFor(null, '{"sourceUrl":"source://notes/550e8400-e29b-41d4-a716-446655440000"}'))
      .toBe('source://notes/550e8400-e29b-41d4-a716-446655440000');
  });
  it('returns no address for scalar, null, array, malformed or non-source historical anchors', () => {
    for (const anchor of [null, 'null', 'true', '123', '[]', '"string"', '{', '{"sourceUrl":"file:///private/example"}']) {
      expect(addressFor(null, anchor)).toBeNull();
    }
  });
  it('retains the original structured object URL string and requires its field type', () => {
    const selected = {kind: 'structuredObject', resourceId: 'object', access: 'readOnly'} as const;
    expect(addressFor(selected, '{"sourceUrl":"source://library/paper/object"}')).toBe('source://library/paper/object');
    expect(addressFor(selected, '{"sourceUrl":123}')).toBeNull();
  });
});

import type {ContextText, SubmissionRecord} from '@research-assistant/agent-core/submission';
import {decodeJsonValue, type JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {ResourceSerde, type Resource} from '../../../../src/agent/context-session/sources/contracts.mts';
import {selectedWorkspacePaths, workspacePaths, workspaceScope} from '../../../../src/agent/context-session/permissions.mts';

function record(context: readonly ContextText[]): SubmissionRecord {
  return {conversation_id: 'conversation', request_id: 'request', turn_id: 'turn', context_snapshot_id: 'snapshot', input: {
    text: 'fixture', userInput: [], skillInstructions: [], model: {providerId: 'fixture', modelId: 'fixture', revision: null},
    reasoningEffort: null, serviceTier: null, remoteCompactionV2: null, context, instructions: [], instructionConfigs: [], skills: []
  }};
}
function source(id: string, anchor: JsonValue): ContextText {
  return Object.freeze({sourceId: id, kind: 'manuscript', resourceId: id, revision: 'revision', text: 'frozen text', anchor: Buffer.from(encodeJsonValue(anchor)).toString()});
}
it('repair_recursive_resource_contract_retains_original_null_defaults_and_child_access', () => {
  const selected: Resource = {kind: 'manuscript', resourceId: 'project', newMemberAccess: null, groupAccess: null,
    parts: [{resource: {kind: 'paperGroup', resourceId: 'paper', parts: [], newMemberAccess: 'readOnly', groupAccess: null}, label: 'paper', selected: true, access: 'readOnly'}]};
  const encoded = ResourceSerde.encode(selected);
  expect(ResourceSerde.decode(encoded)).toEqual(selected);
  expect(decodeJsonValue(encoded)).toEqual({kind: 'manuscript', resourceId: 'project', parts: [{resource: {kind: 'paperGroup', resourceId: 'paper', parts: [], newMemberAccess: 'readOnly'}, label: 'paper', selected: true, access: 'readOnly'}]});
});
it('repair_owned_grants_preserve_primary_scope_readonly_ceiling_and_supplemental_exclusion', () => {
  const scope: Resource = {kind: 'manuscript', resourceId: 'project', parts: [], newMemberAccess: 'readWrite', groupAccess: null};
  const owner = {kind: 'manuscript', resourceId: 'project'};
  const frozen = record(Object.freeze([
    source('project', {manuscriptId: 'project', contextOwner: owner, contextScope: decodeJsonValue(ResourceSerde.encode(scope)), resource: {kind: 'manuscript'}}),
    source('writable.tex', {contextOwner: owner, contextAccess: 'readWrite'}),
    source('readonly.tex', {contextOwner: owner, contextAccess: 'readOnly'}),
    source('supplement.tex', {contextOwner: {kind: 'manuscript', resourceId: 'other'}, supplementalContext: true, contextAccess: 'readWrite'})
  ]));
  expect(workspaceScope(frozen)).toEqual(scope);
  expect(workspacePaths(frozen)).toEqual(new Set(['writable.tex']));
  expect(selectedWorkspacePaths(frozen)).toEqual(new Set(['writable.tex', 'readonly.tex']));
  expect(frozen.input.context[1]?.text).toBe('frozen text');
});
it('repair_non_object_anchors_do_not_create_writing_authority', () => {
  const frozen = record([source('primitive', 1n), source('array', []), source('string', 'text'), source('null', null)]);
  expect(workspaceScope(frozen)).toBeNull();
  expect(workspacePaths(frozen)).toBeNull();
  expect(selectedWorkspacePaths(frozen)).toBeNull();
});

import {Error as ContextError, ContextSessionError} from '../../../../src/agent/context-session/error.mts';
it('repair_public_facades_preserve_unique_codec_and_error_identity', async () => {
  const sources = await import('../../../../src/agent/context-session/sources.mts');
  const facade = await import('../../../../src/agent/context-session/index.mts');
  expect(sources.ResourceSerde).toBe(ResourceSerde);
  expect(facade.sources.ResourceSerde).toBe(ResourceSerde);
  expect(facade.Error).toBe(ContextError);
  expect(ContextSessionError).toBe(ContextError);
});
