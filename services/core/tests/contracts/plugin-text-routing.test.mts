import {test} from 'node:test';
import assert from 'node:assert/strict';
import type {ContextText, SubmissionRecord} from '@research-assistant/agent-core/submission';
import type {ToolCall} from '@research-assistant/agent-core/model';
import {TextResourceProviders} from '../../src/plugin-data/text-resources.mts';
import {backendWithScope, ensureFileOwnerForCall} from '../../src/agent/text-tools/backends.mts';
import {PluginTextBackend} from '../../src/agent/text-tools/plugin-text-backend.mts';
import {PATCH, READ, type TextTools} from '../../src/agent/text-tools/index.mts';
import type {AppStore} from '../../src/storage/index.mts';

function makeGrant(resource: Record<string, unknown>, contextAccess: 'readOnly' | 'readWrite'): ContextText {
  const resourceId = String(resource.resourceId ?? 'res');
  return {
    sourceId: `resource:${resource.kind}:${resourceId}`,
    kind: resource.kind === 'structuredObject' || resource.kind === 'templateCatalog' ? 'source' : String(resource.kind),
    resourceId,
    revision: 'grant:test',
    anchor: JSON.stringify({content: 'resourceGrant', resource, contextAccess}),
    text: JSON.stringify({label: resourceId}),
  };
}

function makeRecord(context: readonly ContextText[] = []): SubmissionRecord {
  return {
    conversation_id: '00000000-0000-4000-8000-000000000001',
    request_id: '00000000-0000-4000-8000-000000000002',
    turn_id: '00000000-0000-4000-8000-000000000003',
    context_snapshot_id: '00000000-0000-4000-8000-000000000004',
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

function makeCall(callId: string, name: string, args: Record<string, string>): ToolCall {
  return {
    callId,
    name,
    namespace: null,
    arguments: args,
    rawArgumentsJson: JSON.stringify(args),
  };
}

function makeTools() {
  const {providers} = TextResourceProviders.new([{
    pluginId: 'example-plugin',
    packageKey: 'pkg-example',
    textResources: [{
      id: 'example-doc',
      pathPrefixes: ['source://writings/ex-'],
      inspectOperation: 'inspect_doc',
      inspectCapability: 'example.storage',
      writeOperation: 'write_doc',
      writeCapability: 'example.storage',
    }],
  }], async () => null);
  let workspaceCalls = 0;
  const db = {raw: {get: async () => undefined}, close: async () => undefined};
  const store = {
    textResources: () => providers,
    connection: async () => db,
  } as unknown as AppStore;
  const self = {
    store,
    record: makeRecord(),
    fileWorkspace: {
      workspace: async () => {
        workspaceCalls += 1;
        return {} as never;
      },
    },
    cancellation: new AbortController().signal,
  } as unknown as TextTools;
  return {self, getWorkspaceCalls: () => workspaceCalls};
}

test('plugin textResources under source://writings/ bypass file-workspace preparation and route to PluginTextBackend', async () => {
  const {self, getWorkspaceCalls} = makeTools();
  await ensureFileOwnerForCall(self, makeCall('call-read', READ, {path: 'source://writings/ex-1/doc.json'}));
  assert.equal(getWorkspaceCalls(), 0);

  await ensureFileOwnerForCall(self, makeCall('call-patch', PATCH, {
    patch: '*** Begin Patch\n*** Update File: source://writings/ex-1/doc.json\n@@\n-old\n+new\n*** End Patch',
  }));
  assert.equal(getWorkspaceCalls(), 0);

  const resolved = await backendWithScope(self, 'source://writings/ex-1/doc.json', null);
  assert.ok(resolved instanceof PluginTextBackend);
  assert.equal(resolved.provider.pluginId, 'example-plugin');
});

test('regular source://writings/ paths without a matching textResources provider still prepare file workspace', async () => {
  const {self, getWorkspaceCalls} = makeTools();
  await ensureFileOwnerForCall(self, makeCall('call-file', READ, {path: 'source://writings/project-1/doc.md'}));
  assert.equal(getWorkspaceCalls(), 1);
});

test('PluginTextBackend.commit forwards top-level requestId to TextResourceProviders.write and notifies structured resource changes', async () => {
  const seenCalls: Array<{operation: string; requestId?: string | undefined; payload: unknown}> = [];
  const notifications: Array<{resourceId: string; ownerId: string | null}> = [];
  const {providers} = TextResourceProviders.new([{
    pluginId: 'example-plugin',
    packageKey: 'pkg-example',
    textResources: [{
      id: 'example-doc',
      pathPrefixes: ['source://writings/ex-'],
      inspectOperation: 'inspect_doc',
      inspectCapability: 'example.storage',
      writeOperation: 'write_doc',
      writeCapability: 'example.storage',
    }],
  }], async call => {
    seenCalls.push({operation: call.operation, requestId: call.requestId, payload: call.payload});
    if (call.operation === 'inspect_doc') {
      return {
        kind: 'object',
        id: 'proj-1',
        ownerId: 'proj-1',
        resourceType: 'exampleDoc',
        title: 'Example Doc',
        sourceUri: 'source://writings/ex-1/doc.json',
      };
    }
    if (call.operation === 'write_doc') {
      return {
        status: 'applied',
        resourceId: 'doc:proj-1',
        ownerId: 'proj-1',
        name: 'Example Doc',
        changeId: 'chg-1',
        feedback: {status: 'applied'},
      };
    }
    throw new Error(`unexpected op: ${call.operation}`);
  });
  const db = {
    raw: {
      get: async () => undefined,
      run: async () => ({changes: 1}),
    },
    close: async () => undefined,
  };
  const store = {
    textResources: () => providers,
    connection: async () => db,
    notifyStructuredResourceChanged: async (resourceId: string, ownerId: string | null) => {
      notifications.push({resourceId, ownerId});
    },
  } as unknown as AppStore;

  const authorizedRecord = makeRecord([
    makeGrant({kind: 'learningProject', resourceId: 'proj-1', access: 'readWrite'}, 'readWrite'),
  ]);
  const backend = new PluginTextBackend(store, authorizedRecord, providers!.first()!);
  const results = await backend.commit('req-1:call-1:file:0', [{
    path: 'source://writings/ex-1/doc.json',
    destination: null,
    edits: [],
    before: {
      path: 'source://writings/ex-1/doc.json',
      name: 'Example Doc',
      text: '{"a":1}\n',
      version: 'learning:1::0',
    },
    after: '{"a":2}\n',
  }]);
  assert.equal(results.length, 1);
  assert.equal(results[0]?.status, 'applied');
  const writeCall = seenCalls.find(c => c.operation === 'write_doc');
  assert.ok(writeCall);
  assert.equal(typeof writeCall.requestId, 'string');
  assert.ok(writeCall.requestId!.length > 0 && writeCall.requestId!.length <= 128);
  assert.deepEqual(notifications, [{resourceId: 'doc:proj-1', ownerId: 'proj-1'}]);
});

test('PluginTextBackend denies read/write when target is missing from context and denies write when readOnly', async () => {
  let writeCalls = 0;
  const {providers} = TextResourceProviders.new([{
    pluginId: 'example-plugin',
    packageKey: 'pkg-example',
    textResources: [{
      id: 'example-doc',
      pathPrefixes: ['source://writings/ex-'],
      inspectOperation: 'inspect_doc',
      inspectCapability: 'example.storage',
      writeOperation: 'write_doc',
      writeCapability: 'example.storage',
    }],
  }], async call => {
    if (call.operation === 'inspect_doc') {
      const req = (call.payload as {request: {action: string}}).request;
      if (req.action === 'resolve') {
        return {
          kind: 'object',
          id: 'proj-1',
          ownerId: 'proj-1',
          resourceType: 'exampleDoc',
          title: 'Example Doc',
          sourceUri: 'source://writings/ex-1/doc.json',
        };
      }
      return {
        name: 'Example Doc',
        text: '{"a":1}\n',
        version: 'learning:1::0',
      };
    }
    writeCalls += 1;
    return {status: 'applied', resourceId: 'proj-1', ownerId: 'proj-1', name: 'Example Doc'};
  });
  const db = {raw: {get: async () => undefined, run: async () => ({changes: 1})}, close: async () => undefined};
  const store = {
    textResources: () => providers,
    connection: async () => db,
    notifyStructuredResourceChanged: async () => undefined,
  } as unknown as AppStore;
  const change = {
    path: 'source://writings/ex-1/doc.json',
    destination: null,
    edits: [],
    before: {path: 'source://writings/ex-1/doc.json', name: 'Example Doc', text: '{"a":1}\n', version: 'learning:1::0'},
    after: '{"a":2}\n',
  };

  // 1. Absent from context -> read & preflight & commit all denied, zero writes.
  const emptyBackend = new PluginTextBackend(store, makeRecord([]), providers!.first()!);
  await assert.rejects(() => emptyBackend.read(change.path, false, false), /尚未加入当前会话上下文/u);
  await assert.rejects(() => emptyBackend.preflight([change]), /尚未加入当前会话上下文/u);
  const emptyResults = await emptyBackend.commit('req-empty', [change]);
  assert.equal(emptyResults[0]?.status, 'failed');
  assert.match(emptyResults[0]?.message ?? '', /尚未加入当前会话上下文/u);
  assert.equal(writeCalls, 0);

  // 2. readOnly in context -> read succeeds, preflight & commit denied, zero writes.
  const readonlyBackend = new PluginTextBackend(store, makeRecord([
    makeGrant({kind: 'learningProject', resourceId: 'proj-1', access: 'readOnly'}, 'readOnly'),
  ]), providers!.first()!);
  const snap = await readonlyBackend.read(change.path, false, false);
  assert.equal(snap.text, '{"a":1}\n');
  await assert.rejects(() => readonlyBackend.preflight([change]), /仅为「只读」权限/u);
  const readonlyResults = await readonlyBackend.commit('req-readonly', [change]);
  assert.equal(readonlyResults[0]?.status, 'failed');
  assert.match(readonlyResults[0]?.message ?? '', /仅为「只读」权限/u);
  assert.equal(writeCalls, 0);
});
