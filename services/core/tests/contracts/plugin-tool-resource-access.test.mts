import {test} from 'node:test';
import assert from 'node:assert/strict';
import type {ToolCall} from '@research-assistant/agent-core/model';
import type {ContextText, SubmissionRecord} from '@research-assistant/agent-core/submission';
import type {PluginDataOperation} from '@research-assistant/workbench-backend-sdk/plugin-data';
import {decodeAgentTools} from '../../src/plugin-data/agent-tools.mts';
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

test('decodeAgentTools enforces fail-closed write authorization for mutating tools', () => {
  const operations: readonly PluginDataOperation[] = [
    {name: 'read_item', capability: 'sample.storage', access: 'read'},
    {name: 'write_item', capability: 'sample.storage', access: 'write'},
  ];
  const failField = (tools: unknown[]): string => {
    try {
      decodeAgentTools({tools}, operations, true, field => {
        throw new Error(field);
      });
      return 'ok';
    } catch (cause) {
      return cause instanceof Error ? cause.message : String(cause);
    }
  };

  // Mutating + riskLevel='safe' with neither resourceAccess.mode='write' nor requiresApproval=true MUST be rejected.
  assert.equal(
    failField([{
      name: 'mutate_unguarded',
      description: 'Mutate without guard.',
      parameters: {type: 'object'},
      operation: 'write_item',
      sideEffect: 'mutating',
      riskLevel: 'safe',
    }]),
    'agent.tools[0].requiresApproval',
  );

  // Mutating + resourceAccess.mode='read' is still NOT write-guarded -> rejected.
  assert.equal(
    failField([{
      name: 'mutate_read_guard',
      description: 'Mutate with only read guard.',
      parameters: {type: 'object'},
      operation: 'write_item',
      sideEffect: 'mutating',
      riskLevel: 'safe',
      resourceAccess: {kind: 'canvas', idArg: 'itemId', mode: 'read'},
    }]),
    'agent.tools[0].requiresApproval',
  );

  // Mutating + resourceAccess.mode='write' passes.
  assert.equal(
    failField([{
      name: 'mutate_guarded',
      description: 'Mutate with object write guard.',
      parameters: {type: 'object'},
      operation: 'write_item',
      sideEffect: 'mutating',
      riskLevel: 'safe',
      resourceAccess: {
        kind: 'canvas',
        idArg: 'itemId',
        mode: 'write',
        whenMissing: 'approval',
        dryRunArg: 'dryRun',
        createdIdResultField: 'itemId',
      },
    }]),
    'ok',
  );

  // Mutating + riskLevel='risky' (implies requiresApproval=true) passes.
  assert.equal(
    failField([{
      name: 'mutate_risky',
      description: 'Mutate with interactive approval.',
      parameters: {type: 'object'},
      operation: 'write_item',
      sideEffect: 'mutating',
      riskLevel: 'risky',
    }]),
    'ok',
  );
});

test('PluginTools enforces context read/readWrite authorization, dryRun, and approval-gated creation', async () => {
  const pkg: PluginToolPackage = {
    pluginId: 'sample-canvas',
    packageKey: 'a'.repeat(64),
    agentTools: [
      {
        name: 'inspect_item',
        description: 'Inspect one canvas.',
        parameters: {type: 'object'},
        operation: 'read_item',
        capability: 'sample.storage',
        sideEffect: 'readonly',
        resourceAccess: {kind: 'canvas', idArg: 'itemId', mode: 'read', whenMissing: 'deny'},
      },
      {
        name: 'update_item',
        description: 'Create or update one canvas.',
        parameters: {type: 'object'},
        operation: 'write_item',
        capability: 'sample.storage',
        sideEffect: 'mutating',
        riskLevel: 'safe',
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

  let runnerCalls = 0;
  let approvalRequests = 0;
  let nextDecision: 'allow_once' | 'deny' = 'deny';

  const mockStore = {
    pluginToolApprovals: () => ({
      ask: async () => {
        approvalRequests += 1;
        return nextDecision;
      },
    }),
    notifyAgentPluginToolsApprovalChanged: () => undefined,
    connection: async () => ({
      raw: {
        get: async () => undefined,
        run: async () => ({changes: 1}),
      },
      close: async () => undefined,
    }),
    workspaceResourceSource: () => null,
  } as unknown as AppStore;

  const runner = async (call: {operation: string; payload: unknown}) => {
    runnerCalls += 1;
    const args = call.payload as Record<string, unknown>;
    if (call.operation === 'read_item') {
      return {itemId: String(args.itemId ?? ''), ok: true};
    }
    return {itemId: typeof args.itemId === 'string' ? args.itemId : 'canvas-new-1', title: 'New Canvas', ok: true};
  };

  // Context contains: canvas-ro (readOnly), canvas-rw (readWrite). canvas-unlisted is NOT in context.
  const record = makeRecord([
    makeGrant({kind: 'canvas', resourceId: 'canvas-ro', access: 'readOnly'}, 'readOnly'),
    makeGrant({kind: 'canvas', resourceId: 'canvas-rw', access: 'readWrite'}, 'readWrite'),
  ]);

  const tools = PluginTools.new(pkg, runner, undefined, {
    store: mockStore,
    conversationId: record.conversation_id,
    submissionRequestId: record.request_id,
    submissionRecord: record,
  })!;

  // 1. Unlisted object: both read and write MUST be denied without hitting runner.
  const unreadOut = await tools.authorizeAndExecute(makeCall('c1', 'sample-canvas__inspect_item', {itemId: 'canvas-unlisted'}));
  assert.equal(unreadOut.is_error, true);
  assert.match(unreadOut.content, /resource_context_unauthorized/u);

  const unwriteOut = await tools.authorizeAndExecute(makeCall('c2', 'sample-canvas__update_item', {itemId: 'canvas-unlisted'}));
  assert.equal(unwriteOut.is_error, true);
  assert.match(unwriteOut.content, /resource_write_unauthorized/u);
  assert.equal(runnerCalls, 0);

  // 2. readOnly object: read allowed, write MUST be denied without hitting runner.
  const roRead = await tools.authorizeAndExecute(makeCall('c3', 'sample-canvas__inspect_item', {itemId: 'canvas-ro'}));
  assert.equal(roRead.is_error, false);
  assert.equal(runnerCalls, 1);

  const roWrite = await tools.authorizeAndExecute(makeCall('c4', 'sample-canvas__update_item', {itemId: 'canvas-ro'}));
  assert.equal(roWrite.is_error, true);
  assert.match(roWrite.content, /resource_write_readonly/u);
  assert.equal(runnerCalls, 1);

  // 3. readWrite object: write allowed!
  const rwWrite = await tools.authorizeAndExecute(makeCall('c5', 'sample-canvas__update_item', {itemId: 'canvas-rw'}));
  assert.equal(rwWrite.is_error, false);
  assert.equal(runnerCalls, 2);

  // 4. dryRun without target ID: allowed without approval.
  const dryOut = await tools.authorizeAndExecute(makeCall('c6', 'sample-canvas__update_item', {dryRun: true}));
  assert.equal(dryOut.is_error, false);
  assert.equal(approvalRequests, 0);
  assert.equal(runnerCalls, 3);

  // 5. Missing target ID on read tool: denied (resource_target_required).
  const missingRead = await tools.authorizeAndExecute(makeCall('c7', 'sample-canvas__inspect_item', {}));
  assert.equal(missingRead.is_error, true);
  assert.match(missingRead.content, /resource_target_required/u);

  // 6. Creation without target ID triggers approval; denied -> no runner call.
  nextDecision = 'deny';
  const createDenied = await tools.authorizeAndExecute(makeCall('c8', 'sample-canvas__update_item', {}));
  assert.equal(createDenied.is_error, true);
  assert.match(createDenied.content, /tool_approval_denied/u);
  assert.equal(approvalRequests, 1);
  assert.equal(runnerCalls, 3);

  // 7. Creation approved -> creates canvas-new-1 and grants same-turn read & write automatically!
  nextDecision = 'allow_once';
  const createAllowed = await tools.authorizeAndExecute(makeCall('c9', 'sample-canvas__update_item', {}));
  assert.equal(createAllowed.is_error, false);
  assert.equal(approvalRequests, 2);
  assert.equal(runnerCalls, 4);

  const followUpRead = await tools.authorizeAndExecute(makeCall('c10', 'sample-canvas__inspect_item', {itemId: 'canvas-new-1'}));
  assert.equal(followUpRead.is_error, false);
  const followUpWrite = await tools.authorizeAndExecute(makeCall('c11', 'sample-canvas__update_item', {itemId: 'canvas-new-1'}));
  assert.equal(followUpWrite.is_error, false);
  assert.equal(runnerCalls, 6);
});

test('resolveContextResourceAccess aggregates contextOwner for fixed groups and allows implicit bound workspaces fail-closed', async () => {
  const {resolveContextResourceAccess} = await import('../../src/agent/context-resource-access.mts');
  const targetId = '00000000-0000-4000-8000-000000000101';
  const otherId = '00000000-0000-4000-8000-000000000102';

  // 1. Fixed group in independent session: expanded bundleFile grants carry contextOwner.
  const fixedReadOnlyIndependent = makeRecord([{
    sourceId: 'resource:file:1',
    kind: 'bundle',
    resourceId: 'main.txt',
    revision: 'grant:1',
    anchor: JSON.stringify({
      content: 'resourceGrant',
      resource: {kind: 'bundleFile', resourceId: targetId, path: 'main.txt'},
      contextAccess: 'readOnly',
      contextOwner: {kind: 'bundle', resourceId: targetId},
    }),
    text: '{"label":"main.txt"}',
  }]);
  assert.equal(resolveContextResourceAccess(fixedReadOnlyIndependent, {kind: 'bundle', resourceId: targetId}), 'readOnly');
  assert.equal(resolveContextResourceAccess(fixedReadOnlyIndependent, {kind: 'bundle', resourceId: otherId}), 'none');

  // 2. Fixed group in bound session: materialized files (selected === null) carry contextOwner + workspaceId.
  //    Must NOT escalate readOnly to readWrite via implicit-bound fallback!
  const fixedReadOnlyBound = makeRecord([{
    sourceId: 'bound:file:1',
    kind: 'bundle',
    resourceId: 'main.txt',
    revision: 'sha256:aaa',
    anchor: JSON.stringify({
      workspaceId: targetId,
      contextAccess: 'readOnly',
      contextOwner: {kind: 'bundle', resourceId: targetId},
      supplementalContext: false,
    }),
    text: 'file content',
  }]);
  assert.equal(resolveContextResourceAccess(fixedReadOnlyBound, {kind: 'bundle', resourceId: targetId}), 'readOnly');

  // 3. Fixed group with mixed readOnly + readWrite members aggregates to readWrite.
  const fixedMixedBound = makeRecord([
    {
      sourceId: 'bound:file:1',
      kind: 'bundle',
      resourceId: 'refs.txt',
      revision: 'sha256:aaa',
      anchor: JSON.stringify({
        workspaceId: targetId,
        contextAccess: 'readOnly',
        contextOwner: {kind: 'bundle', resourceId: targetId},
        supplementalContext: false,
      }),
      text: 'readonly content',
    },
    {
      sourceId: 'bound:file:2',
      kind: 'bundle',
      resourceId: 'main.txt',
      revision: 'sha256:bbb',
      anchor: JSON.stringify({
        workspaceId: targetId,
        contextAccess: 'readWrite',
        contextOwner: {kind: 'bundle', resourceId: targetId},
        supplementalContext: false,
      }),
      text: 'editable content',
    },
  ]);
  assert.equal(resolveContextResourceAccess(fixedMixedBound, {kind: 'bundle', resourceId: targetId}), 'readWrite');
  assert.equal(resolveContextResourceAccess(fixedMixedBound, {kind: 'bundle', resourceId: otherId}), 'none');

  // 4. Legacy/implicit bound workspace session (resources: [], materialized workspace files without contextOwner).
  const implicitBound = makeRecord([{
    sourceId: 'bound:file:1',
    kind: 'bundle',
    resourceId: 'main.txt',
    revision: 'sha256:ccc',
    anchor: JSON.stringify({workspaceId: targetId, diskSha256: 'ccc'}),
    text: 'bound content',
  }]);
  assert.equal(resolveContextResourceAccess(implicitBound, {kind: 'bundle', resourceId: targetId}), 'readWrite');
  assert.equal(resolveContextResourceAccess(implicitBound, {kind: 'bundle', resourceId: otherId}), 'none');

  // 5. Supplemental-only file or empty context stays strictly 'none' (fail-closed).
  const supplementalOnly = makeRecord([{
    sourceId: 'bound:file:supp',
    kind: 'bundle',
    resourceId: 'extra.txt',
    revision: 'sha256:ddd',
    anchor: JSON.stringify({workspaceId: targetId, supplementalContext: true}),
    text: 'supplemental content',
  }]);
  assert.equal(resolveContextResourceAccess(supplementalOnly, {kind: 'bundle', resourceId: targetId}), 'none');
  assert.equal(resolveContextResourceAccess(makeRecord([]), {kind: 'bundle', resourceId: targetId}), 'none');
});
