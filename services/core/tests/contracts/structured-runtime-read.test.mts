import {test} from 'node:test';
import assert from 'node:assert/strict';
import type {SubmissionRecord} from '@research-assistant/agent-core/submission';
import type {ToolCall} from '@research-assistant/agent-core/model';
import {ContextSourceProviders} from '../../src/agent/context-session/source-providers.mts';
import {ResourceTools} from '../../src/agent/context-session/resource-tools.mts';
import type {AppStore} from '../../src/storage/index.mts';

const CONVERSATION_ID = '00000000-0000-4000-8000-000000000001';
const REQUEST_ID = '00000000-0000-4000-8000-000000000002';
const TURN_ID = '00000000-0000-4000-8000-000000000003';
const DOC_ID = '11111111-1111-4111-8111-111111111111';
const ATT_ID = '22222222-2222-4222-8222-222222222222';
const SOURCE_ID = 'resource:test-doc-attachment';

function makeRecord(): SubmissionRecord {
  return {
    conversation_id: CONVERSATION_ID,
    request_id: REQUEST_ID,
    turn_id: TURN_ID,
    context_snapshot_id: '00000000-0000-4000-8000-000000000004',
    input: {
      remoteCompactionV2: null,
      text: '',
      userInput: [],
      skillInstructions: [],
      model: {providerId: 'synthetic', modelId: 'synthetic', revision: null},
      reasoningEffort: null,
      serviceTier: null,
      context: [{
        sourceId: SOURCE_ID,
        kind: 'document',
        resourceId: DOC_ID,
        revision: 'rev-1',
        anchor: JSON.stringify({
          content: 'resourceGrant',
          resource: {kind: 'document', resourceId: DOC_ID, attachmentId: ATT_ID, pageIndex: null},
          contextAccess: 'readOnly',
        }),
        text: '',
      }],
      instructions: [],
      instructionConfigs: [],
      skills: [],
    },
  };
}

test('runtimeStructuredRead resolves plugin-provided attachment labels before calling structuredView', async () => {
  const seenOps: string[] = [];
  const {providers} = ContextSourceProviders.new([{
    pluginId: 'example-catalog',
    packageKey: 'pkg-example-catalog',
    contextSources: [{
      kind: 'document',
      label: 'label_context_resource',
      labelCapability: 'example.read',
      structuredView: 'read_context_structured_source',
      structuredViewCapability: 'example.structured',
    }],
  }], async ({provider, question}) => {
    seenOps.push(provider.operation ?? '');
    if (provider.operation === 'label_context_resource') {
      const q = question as Record<string, unknown>;
      return {
        resource: q.resource,
        label: 'Example Grounded PDF',
      };
    }
    if (provider.operation === 'read_context_structured_source') {
      const q = question as Record<string, unknown>;
      assert.equal(q.ownerId, DOC_ID);
      assert.equal(q.attachmentId, ATT_ID);
      assert.equal(q.pageIndex, null);
      return {
        snapshotId: 'snap-1',
        value: {
          evidence: [{evidenceItemId: 'ev-1', pageIndex: 0, quoteExact: 'Grounded evidence sentence.'}],
        },
      };
    }
    throw new Error(`unexpected operation: ${provider.operation}`);
  });

  const writtenProofs: unknown[][] = [];
  const db = {
    raw: {
      get: async () => ({active: 1}),
      run: async (_sql: string, params: unknown[]) => {
        writtenProofs.push(params);
      },
    },
    close: async () => undefined,
  };
  const store = {
    contextSourceProviders: () => providers,
    workspaceResourceSource: () => null,
    connection: async () => db,
  } as unknown as AppStore;

  const tools = new ResourceTools(store, makeRecord(), null);
  const call: ToolCall = {
    callId: 'call-struct-1',
    name: 'research_read_source',
    namespace: null,
    arguments: {fileId: ATT_ID, view: 'structured', maxChars: 4000n},
    rawArgumentsJson: JSON.stringify({fileId: ATT_ID, view: 'structured', maxChars: 4000}),
  };

  const out = await tools.runtimeStructuredRead(call);
  assert.ok(out !== null);
  assert.equal(out.is_error, false, `expected success, got: ${out.content}`);
  assert.deepEqual(seenOps, ['label_context_resource', 'read_context_structured_source']);
  assert.equal(writtenProofs.length, 1);
  const parsed = JSON.parse(out.content) as Record<string, unknown>;
  assert.equal(parsed.fileId, ATT_ID);
  assert.ok(String(parsed.text).includes('Grounded evidence sentence.'));
});
