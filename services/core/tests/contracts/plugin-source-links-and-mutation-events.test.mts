import {test} from 'node:test';
import assert from 'node:assert/strict';
import type {ToolCall} from '@research-assistant/agent-core/model';
import type {ContextText, SubmissionRecord} from '@research-assistant/agent-core/submission';
import {addressFor} from '../../src/agent/context-session/resource-tools/source-link.mts';
import {PluginTools, type PluginToolPackage} from '../../src/agent/plugin-tools.mts';
import type {AppStore} from '../../src/storage/index.mts';

function makeGrant(resource: Record<string, unknown>, contextAccess: 'readOnly' | 'readWrite'): ContextText {
  const resourceId = String(resource.resourceId ?? 'res');
  return {
    sourceId: `resource:${resource.kind}:${resourceId}`,
    kind: String(resource.kind),
    resourceId,
    revision: 'grant:test',
    anchor: JSON.stringify({content: 'resourceGrant', resource, contextAccess}),
    text: JSON.stringify({label: resourceId}),
  };
}

function makeRecord(context: readonly ContextText[]): SubmissionRecord {
  return {
    conversation_id: '00000000-0000-4000-8000-000000000020',
    request_id: '00000000-0000-4000-8000-000000000021',
    turn_id: '00000000-0000-4000-8000-000000000022',
    context_snapshot_id: '00000000-0000-4000-8000-000000000023',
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
  };
}

function makeCall(callId: string, name: string, args: Record<string, unknown>): ToolCall {
  return {
    callId,
    name,
    namespace: null,
    arguments: args,
    rawArgumentsJson: JSON.stringify(args),
  } as unknown as ToolCall;
}

test('addressFor maps plugin managed resources to source://assets/<kind>/<id> instead of source://library/<id>', () => {
  const managed = {kind: 'canvas', resourceId: 'item-9932885866b4', access: 'readWrite' as const};

  assert.equal(addressFor(managed, null), 'source://assets/canvas/item-9932885866b4');
  assert.equal(
    addressFor(managed, JSON.stringify({sourceUrl: 'source://assets/canvas/item-9932885866b4'})),
    'source://assets/canvas/item-9932885866b4',
  );
  // Existing built-in namespaces remain untouched.
  assert.equal(
    addressFor({kind: 'note', resourceId: 'note-1'}, null),
    'source://notes/note-1',
  );
  assert.equal(
    addressFor({kind: 'workspaceFile', resourceId: 'proj-1', path: 'sections/intro.tex'}, null),
    'source://writings/proj-1/sections/intro.tex',
  );
  assert.equal(
    addressFor({kind: 'source', resourceId: 'src-1', attachmentId: null, pageIndex: null}, null),
    'source://library/src-1',
  );
});

test('PluginTools notifies AppStore on committed mutating tool calls and skips readonly or dryRun calls', async () => {
  const events: Array<{pluginId: string; operation: string; resourceKind?: string; resourceId?: string}> = [];
  const fakeStore = {
    agentTmpDirectory: () => undefined,
    notifyPluginDataChanged: (pluginId: string, operation: string, resourceKind?: string, resourceId?: string) => {
      events.push({
        pluginId,
        operation,
        ...(resourceKind !== undefined ? {resourceKind} : {}),
        ...(resourceId !== undefined ? {resourceId} : {}),
      });
    },
  } as unknown as AppStore;

  const pkg: PluginToolPackage = {
    pluginId: 'sample_canvas',
    packageKey: 'a'.repeat(64),
    agentTools: [
      {
        name: 'inspect_item',
        description: 'Read an item.',
        capability: 'sample_canvas.storage',
        operation: 'inspect_item',
        sideEffect: 'readonly',
        concurrency: 'parallel',
        parameters: {type: 'object'},
        resourceAccess: {kind: 'canvas', idArg: 'itemId', mode: 'read', whenMissing: 'deny'},
      },
      {
        name: 'save_item',
        description: 'Create or update an item.',
        capability: 'sample_canvas.storage',
        operation: 'save_item',
        sideEffect: 'mutating',
        concurrency: 'serial',
        requiresResultReceipt: true,
        parameters: {type: 'object'},
        resourceAccess: {
          kind: 'canvas',
          idArg: 'itemId',
          mode: 'write',
          whenMissing: 'approval',
          dryRunArg: 'dryRun',
          createdIdResultField: 'itemId',
        },
      },
    ],
  };

  const tools = PluginTools.new(
    pkg,
    async call => {
      if (call.operation === 'save_item') {
        const payload = call.payload as {itemId?: string};
        return {itemId: payload.itemId ?? 'canvas-created-1', title: 'Created Canvas'};
      }
      return {ok: true};
    },
    undefined,
    {
      store: fakeStore,
      conversationId: '00000000-0000-4000-8000-000000000020',
      submissionRequestId: '00000000-0000-4000-8000-000000000021',
      submissionRecord: makeRecord([makeGrant({kind: 'canvas', resourceId: 'canvas-existing'}, 'readWrite')]),
      grantedTools: new Set(['sample_canvas__save_item']),
    },
  )!;

  // 1. Readonly call emits no mutation event.
  const readRes = await tools.authorizeAndExecute(makeCall('c-read', 'sample_canvas__inspect_item', {itemId: 'canvas-existing'}));
  assert.equal(readRes.is_error, false);
  assert.equal(events.length, 0);

  // 2. dryRun mutating call emits no mutation event.
  const dryRes = await tools.authorizeAndExecute(makeCall('c-dry', 'sample_canvas__save_item', {dryRun: true}));
  assert.equal(dryRes.is_error, false);
  assert.equal(events.length, 0);

  // 3. Committed creation emits event with createdIdResultField.
  const createRes = await tools.authorizeAndExecute(makeCall('c-create', 'sample_canvas__save_item', {}));
  assert.equal(createRes.is_error, false);
  assert.deepEqual(events, [{
    pluginId: 'sample_canvas',
    operation: 'save_item',
    resourceKind: 'canvas',
    resourceId: 'canvas-created-1',
  }]);

  // 4. Committed update emits event with idArg.
  const updateRes = await tools.authorizeAndExecute(makeCall('c-update', 'sample_canvas__save_item', {itemId: 'canvas-existing'}));
  assert.equal(updateRes.is_error, false);
  assert.equal(events.length, 2);
  assert.deepEqual(events[1], {
    pluginId: 'sample_canvas',
    operation: 'save_item',
    resourceKind: 'canvas',
    resourceId: 'canvas-existing',
  });
});
