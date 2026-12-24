import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DoclingError } from '../../src/docling/error.mts';
import { ContextSessionError } from '../../src/agent/context-session/error.mts';
import { contextOutput, type ResourceTools } from '../../src/agent/context-session/resource-tools.mts';
import { prepareContent } from '../../src/agent/context-session/resource-tools/preparation.mts';

function createMockResourceTools(ensure: () => Promise<unknown>): ResourceTools {
  const entry = {
    label: 'Smooth Regression Analysis',
    resource: {
      kind: 'sourcePdfAttachment',
      resourceId: 'item-1',
      attachmentId: 'att-1',
      access: 'readOnly',
    },
    sourceId: 'src-1',
    fileId: 'file-1',
  };
  const mockStore = {
    connection: async () => ({ raw: {}, close: async () => undefined }),
    contextSourceProviders: () => ({
      kinds: () => ['sourcePdfAttachment'],
      provider: () => ({ descriptor: 'descriptor' }),
      question: async () => ({
        kind: 'sourcePdfAttachment',
        resourceId: 'item-1',
        memberId: 'att-1',
        descriptor: {
          memberId: 'att-1',
          contentSha256: '0123456789abcdef',
          title: 'Smooth Regression Analysis',
        },
      }),
    }),
    doclingPreparation: () => ({ ensure }),
  };
  return {
    store: mockStore,
    labelsFor: async () => new Map(),
    inventoriesFor: async () => new Map(),
    ownershipFor: async () => new Map(),
    selectedEntries: async () => [entry],
  } as unknown as ResourceTools;
}

const readCall = {
  callId: 'call-1',
  name: 'research_read_source',
  namespace: null,
  arguments: { sourceId: 'src-1', view: 'outline' },
  rawArgumentsJson: '{"sourceId":"src-1","view":"outline"}',
};

test('prepareContent preserves real DoclingError code, reason, requestId, and wire compatibility', async () => {
  const cases: Array<{
    readonly name: string;
    readonly thrown: DoclingError;
    readonly expectedCode: string;
    readonly expectedGuidanceSnippet: string;
    readonly expectedRequestId?: string;
  }> = [
    {
      name: 'manual_start_required',
      thrown: new DoclingError('ManualStartRequired'),
      expectedCode: 'manual_start_required',
      expectedGuidanceSnippet: '设置 → 本地服务',
    },
    {
      name: 'disabled',
      thrown: new DoclingError('Disabled'),
      expectedCode: 'disabled',
      expectedGuidanceSnippet: 'disabled',
    },
    {
      name: 'models_unavailable',
      thrown: new DoclingError('Models', 'layout model missing'),
      expectedCode: 'models_unavailable',
      expectedGuidanceSnippet: 'models',
    },
    {
      name: 'response_timeout',
      thrown: new DoclingError('ResponseTimeout', '', {
        timeout: {
          timeoutMs: 30_000n,
          requestId: 'req-timeout-42',
          lastError: 'page worker busy',
          page: 3,
        },
      }),
      expectedCode: 'response_timeout',
      expectedGuidanceSnippet: 'cached locally',
      expectedRequestId: 'req-timeout-42',
    },
  ];

  for (const testCase of cases) {
    const tools = createMockResourceTools(async () => {
      throw testCase.thrown;
    });
    let caught: unknown;
    try {
      await prepareContent.call(tools, readCall);
    } catch (error) {
      caught = error;
    }
    assert.ok(caught instanceof ContextSessionError, `${testCase.name}: expected ContextSessionError`);
    assert.equal(caught.kind, 'SourceParseFailed');
    assert.equal(caught.toWire(), 'sourceParseFailed');
    assert.match(caught.message, new RegExp(`code=${testCase.expectedCode}`));
    assert.ok(caught.message.includes(testCase.thrown.message), `${testCase.name}: message should include real Docling reason`);

    const output = contextOutput({ ok: false, error: caught });
    assert.equal(output.is_error, true);
    const parsed = JSON.parse(output.content) as Record<string, unknown>;
    assert.equal(parsed.code, testCase.expectedCode);
    assert.equal(parsed.cause, testCase.thrown.message);
    assert.equal(parsed.attachmentId, 'att-1');
    if (testCase.expectedRequestId) {
      assert.equal(parsed.requestId, testCase.expectedRequestId);
    }
    assert.ok(
      typeof parsed.guidance === 'string' && parsed.guidance.includes(testCase.expectedGuidanceSnippet),
      `${testCase.name}: guidance should include "${testCase.expectedGuidanceSnippet}", got: ${String(parsed.guidance)}`,
    );
  }
});

test('prepareContent preserves parseRunId and run errorMessage when Docling finishes without JSON content', async () => {
  const tools = createMockResourceTools(async () => ({
    id: 'run-failed-99',
    parseStatus: 'failed',
    errorMessage: 'encrypted PDF cannot be parsed',
    jsonContent: null,
  }));
  let caught: unknown;
  try {
    await prepareContent.call(tools, readCall);
  } catch (error) {
    caught = error;
  }
  assert.ok(caught instanceof ContextSessionError);
  assert.equal(caught.kind, 'SourceParseFailed');
  assert.equal(caught.toWire(), 'sourceParseFailed');

  const output = contextOutput({ ok: false, error: caught });
  const parsed = JSON.parse(output.content) as Record<string, unknown>;
  assert.equal(parsed.code, 'parse_failed');
  assert.equal(parsed.cause, 'encrypted PDF cannot be parsed');
  assert.equal(parsed.parseRunId, 'run-failed-99');
  assert.equal(parsed.attachmentId, 'att-1');
});
