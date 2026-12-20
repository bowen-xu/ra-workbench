import {test} from 'node:test';
import assert from 'node:assert/strict';
import type {ToolCall} from '@research-assistant/agent-core/model';
import type {ContextText, SubmissionRecord} from '@research-assistant/agent-core/submission';
import type {AppStore} from '../../src/storage/index.mts';
import {recommend} from '../../src/agent/context-session/recommendation.mts';
import {observeDirectoryMemberOwners} from '../../src/agent/context-session/ownership-questions.mts';
import * as groupScope from '../../src/agent/context-session/group-scope.mts';
import {ResourceTools} from '../../src/agent/context-session/resource-tools.mts';
import type {Resource} from '../../src/agent/context-session/sources.mts';

const ITEM_ID = '00000000-0000-4000-8000-000000000201';
const NOTE_ID = '00000000-0000-4000-8000-000000000202';

function makeStore(questionImpl: (kind: string, question: string, payload: unknown) => Promise<unknown>): AppStore {
  const provider = {
    kind: 'bundle',
    label: {operation: 'label_bundle', capability: 'sample.bundle'},
    memberOwner: {operation: 'check_owner', capability: 'sample.bundle'},
    inventory: {operation: 'list_bundle', capability: 'sample.bundle'},
  };
  const providers = {
    kinds: () => ['bundle', 'bundleFile'],
    provider: (kind: string) => (kind === 'bundle' || kind === 'bundleFile') ? provider : null,
    question: (kind: string, q: string, payload: unknown) => questionImpl(kind, q, payload),
  };
  return {
    workspaceResourceSource: () => null,
    contextSourceProviders: () => providers,
    connection: async () => ({
      raw: {
        get: async () => undefined,
        all: async () => [],
      },
      close: async () => undefined,
    }),
  } as unknown as AppStore;
}

test('recommendation resolves directory groups via memberOwner provider when workspaceResourceSource is null', async () => {
  const store = makeStore(async (_kind, question, payload) => {
    const req = payload as Record<string, unknown>;
    if (question === 'label') {
      return {resource: req.resource, label: 'Sample Bundle'};
    }
    throw new Error(`unexpected question: ${question}`);
  });

  const result = await recommend(store, {
    label: 'Initial Label',
    resource: {
      kind: 'bundle',
      resourceId: ITEM_ID,
      parts: [],
      groupAccess: 'readWrite',
      newMemberAccess: 'readWrite',
    },
  });

  assert.equal(result.label, 'Sample Bundle');
  assert.equal(result.resource.kind, 'bundle');
  assert.equal(result.resource.resourceId, ITEM_ID);
});

test('observeDirectoryMemberOwners + pathAccess fallback enforces memberOwner when workspaceResourceSource is null', async () => {
  const asked: string[] = [];
  const store = makeStore(async (kind, question, payload) => {
    assert.equal(question, 'memberOwner');
    const req = payload as {kind: string; resourceId: string; memberId: string};
    asked.push(req.memberId);
    if (req.memberId === 'boom.txt') {
      throw new Error('provider down');
    }
    return {
      kind,
      resourceId: req.resourceId,
      memberId: req.memberId,
      allowed: req.memberId.endsWith('.txt'),
    };
  });

  const rwScope: Resource = {
    kind: 'bundle',
    resourceId: ITEM_ID,
    parts: [],
    groupAccess: 'readWrite',
    newMemberAccess: 'readWrite',
  };
  const roScope: Resource = {
    kind: 'bundle',
    resourceId: ITEM_ID,
    parts: [],
    groupAccess: 'readOnly',
    newMemberAccess: 'readWrite',
  };

  const ownership = await observeDirectoryMemberOwners(store, rwScope, ['main.txt', 'image.png', 'boom.txt']);
  assert.deepEqual(asked, ['main.txt', 'image.png', 'boom.txt']);

  // Allowed text path succeeds for read & write under readWrite scope.
  assert.equal(await groupScope.pathAccess(rwScope, 'main.txt', true, null, ownership), true);
  assert.equal(await groupScope.pathAccess(rwScope, 'main.txt', false, null, ownership), true);
  // Disallowed extension is denied.
  assert.equal(await groupScope.pathAccess(rwScope, 'image.png', true, null, ownership), false);
  assert.equal(await groupScope.pathAccess(rwScope, 'image.png', false, null, ownership), false);
  // Failing provider is fail-closed in pathAccess and throws in pathAccessWithScope.
  assert.equal(await groupScope.pathAccess(rwScope, 'boom.txt', true, null, ownership), false);
  await assert.rejects(() => groupScope.pathAccessWithScope(rwScope, 'boom.txt', false, null, ownership));
  // readOnly groupAccess blocks writes even when memberOwner allows the path.
  assert.equal(await groupScope.pathAccess(roScope, 'main.txt', true, null, ownership), false);
  assert.equal(await groupScope.pathAccess(roScope, 'main.txt', false, null, ownership), true);
});

test('ResourceTools counts only resourceGrant items against the 32-item observation cap', async () => {
  let labelQuestions = 0;
  let inventoryQuestions = 0;
  let ownerQuestions = 0;
  const store = makeStore(async (kind, question, payload) => {
    const req = payload as Record<string, unknown>;
    if (question === 'label') {
      labelQuestions += 1;
      return {resource: req.resource, label: 'Sample Bundle'};
    }
    if (question === 'inventory') {
      inventoryQuestions += 1;
      return {kind, resourceId: req.resourceId, members: []};
    }
    if (question === 'memberOwner') {
      ownerQuestions += 1;
      return {kind, resourceId: req.resourceId, memberId: req.memberId, allowed: true};
    }
    throw new Error(`unexpected question: ${question}`);
  });

  // 40 materialized non-grant workspace files + 1 resourceGrant -> must STILL observe!
  const materializedFiles: ContextText[] = Array.from({length: 40}, (_, index) => ({
    sourceId: `bound:file:${index}`,
    kind: 'bundle',
    resourceId: `sec/part_${index}.txt`,
    revision: `sha256:${index}`,
    anchor: JSON.stringify({workspaceId: ITEM_ID}),
    text: `section ${index}`,
  }));
  const bundleGrant: ContextText = {
    sourceId: `resource:bundle:${ITEM_ID}`,
    kind: 'bundle',
    resourceId: ITEM_ID,
    revision: 'grant:1',
    anchor: JSON.stringify({
      content: 'resourceGrant',
      resource: {
        kind: 'bundle',
        resourceId: ITEM_ID,
        parts: [{resource: {kind: 'bundleFile', resourceId: ITEM_ID, path: 'main.txt'}, label: 'main.txt', selected: true, access: 'readOnly'}],
        groupAccess: 'readWrite',
        newMemberAccess: 'readWrite',
      },
      contextAccess: 'readWrite',
    }),
    text: '{"label":"Sample Bundle"}',
  };

  const makeRecord = (context: readonly ContextText[]): SubmissionRecord => ({
    conversation_id: '00000000-0000-4000-8000-000000000010',
    request_id: '00000000-0000-4000-8000-000000000011',
    turn_id: '00000000-0000-4000-8000-000000000012',
    context_snapshot_id: '00000000-0000-4000-8000-000000000013',
    input: {
      remoteCompactionV2: null,
      text: '',
      userInput: [],
      skillInstructions: [],
      model: {providerId: 'synthetic', modelId: 'synthetic', revision: null},
      reasoningEffort: null,
      serviceTier: null,
      context: [...context],
      instructions: [],
      instructionConfigs: [],
      skills: [],
    },
  });

  const tools = new ResourceTools(store, makeRecord([...materializedFiles, bundleGrant]));
  const call = {callId: 'c1', name: 'research_list_sources', namespace: null, arguments: {}, rawArgumentsJson: '{}'} as unknown as ToolCall;

  const labels = await tools.labelsFor(call);
  const inventories = await tools.inventoriesFor();
  const ownership = await tools.ownershipFor();
  assert.ok(labels !== undefined);
  assert.ok(inventories !== undefined);
  assert.ok(ownership !== undefined);
  assert.ok(labelQuestions > 0);
  assert.ok(inventoryQuestions > 0);
  assert.ok(ownerQuestions > 0);

  // 33 actual resourceGrants still hit the 32-grant cap.
  const tooManyGrants: ContextText[] = Array.from({length: 33}, (_, index) => ({
    sourceId: `resource:note:${index}`,
    kind: 'note',
    resourceId: NOTE_ID,
    revision: `grant:${index}`,
    anchor: JSON.stringify({content: 'resourceGrant', resource: {kind: 'note', resourceId: NOTE_ID}, contextAccess: 'readOnly'}),
    text: '{"label":"Note"}',
  }));
  const capped = new ResourceTools(store, makeRecord(tooManyGrants));
  assert.equal(await capped.labelsFor(call), undefined);
  assert.equal(await capped.inventoriesFor(), undefined);
  assert.equal(await capped.ownershipFor(), undefined);
});
