import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {test} from 'node:test';
import {CatalogError} from '@research-assistant/agent-core/conversation';
import {SubmissionError} from '@research-assistant/agent-core/submission';
import {encodeJsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {InstructionReadError} from '../../src/agent/instructions.mts';
import {WorkspaceStorageError, WorkspaceSubmissionError} from '../../src/agent/workspace-submission.mts';
import {PrepareError, command as frozenCommand} from '../../src/agent/repository/input-queue/preview-prepare.mts';
import {materializationError} from '../../src/data-interface/sql-immediate/preview-prepare/materialization-error.mts';
import {identity} from '../../src/data-interface/sql-immediate/preview-prepare.mts';
import {workspaceAgentError} from '../../src/data-interface/sql-immediate/preview-cancel.mts';
import {SqlImmediateFailure, SqlMutationError, diagnostic} from '../../src/data-interface/sql-immediate/types.mts';
import {prepare, operation} from './queue-workspace-boundaries-fixture.mts';
const fence = {epoch: '10000000-0000-4000-8000-000000000010', position: 9007199254740993n};
const wrap = (source: WorkspaceSubmissionError) => new PrepareError('Materialization', source);
const convert = (source: WorkspaceSubmissionError) => materializationError(prepare, fence, wrap(source));
function check(error: SqlImmediateFailure, kind: string, phase: string, reason: string) {
  assert.equal(error.kind, kind); assert.equal(error.diagnostic()?.phase, phase); assert.equal(error.diagnostic()?.safeCause, reason);
  assert.equal(error.diagnostic()?.operationId, operation); assert.equal(error.diagnostic()?.epoch, fence.epoch); assert.equal(error.diagnostic()?.sqlFence, fence.position.toString());
}
for (const [context, kind, reason] of [
  ['conflict', 'Conflict', 'workspace_context_changed'], ['invalidInput', 'Invalid', 'workspace_context_invalid'],
  ['budget', 'Invalid', 'workspace_context_budget_exceeded'], ['unavailable', 'Unavailable', 'workspace_context_source_unavailable'],
] as const) test(`preparation retains original context ${context}`, () => check(convert(new WorkspaceSubmissionError('Context', context)), kind, 'queue-prepare-context', reason));
for (const [instruction, kind, reason] of [
  ['Unauthorized', 'Conflict', 'unauthorized'], ['InvalidScope', 'Invalid', 'scope_invalid'], ['Budget', 'Invalid', 'budget_exceeded'],
  ['Encoding', 'Invalid', 'encoding_invalid'], ['UnsupportedPlatform', 'Unavailable', 'platform_unsupported'], ['Unavailable', 'Unavailable', 'unavailable'],
] as const) test(`preparation retains original instruction ${instruction}`, () => check(convert(new WorkspaceSubmissionError('Instructions', new InstructionReadError(instruction))), kind, 'queue-prepare-instructions', 'workspace_instructions_' + reason));
for (const [input, kind, reason] of [
  ['Conflict', 'Conflict', 'changed'], ['InvalidInput', 'Invalid', 'invalid'], ['Corrupt', 'Corrupt', 'corrupt'],
  ['NotFound', 'Unavailable', 'unavailable'], ['Unavailable', 'Unavailable', 'unavailable'],
] as const) test(`preparation retains original submission ${input}`, () => check(convert(new WorkspaceSubmissionError('Input', new SubmissionError(input))), kind, 'queue-prepare-input', 'workspace_input_' + reason));

test('preparation unwraps the original SQL failure from its owned writing wrapper', () => {
  const original = new SqlImmediateFailure('RecoveryRequired', diagnostic(operation, fence, 'original', 'unconfirmed'));
  assert.equal(convert(new WorkspaceSubmissionError('Storage', new WorkspaceStorageError(original))), original);
});
test('preparation retains mutation, grants, unbound, SQL and model classifications', () => {
  check(materializationError(prepare, fence, new PrepareError('Mutation', new SqlMutationError('Domain', new CatalogError('Corrupt')))), 'Corrupt', 'queue-prepare', 'queue_prepare_state_corrupt');
  check(materializationError(prepare, fence, new PrepareError('Grants')), 'Unavailable', 'queue-prepare-grants', 'workspace_grants_unavailable');
  const unbound = convert(new WorkspaceSubmissionError('Unbound')); assert.equal(unbound.kind, 'Domain'); assert.ok(unbound.reason instanceof CatalogError); assert.equal(unbound.reason.code, 'NotFound');
  const sql = convert(new WorkspaceSubmissionError('Sql', {code: 'SQLITE_CONSTRAINT', errno: 2067, message: 'PRIVATE_SYNTHETIC_SQL'}));
  check(sql, 'Unavailable', 'queue-prepare-materialize', 'sql_registration_failed'); assert.equal(sql.diagnostic()?.sqliteExtendedCode, 2067); assert.equal(JSON.stringify(sql).includes('PRIVATE_SYNTHETIC_SQL'), false);
  check(convert(new WorkspaceSubmissionError('Model', new Error('synthetic model'))), 'Unavailable', 'queue-prepare-model', 'workspace_model_preparation_unavailable');
  for (const kind of ['Native', 'Unavailable'] as const) check(convert(new WorkspaceSubmissionError(kind)), 'Unavailable', 'queue-prepare-materialize', 'workspace_preparation_unavailable');
});
test('preparation retains unexpected value and invalid nested-payload identity', () => {
  for (const value of [undefined, null, Symbol('unwind'), new Error('unwind'), {kind: 'Grants'}]) assert.throws(() => materializationError(prepare, fence, value), cause => cause === value);
  const value = Symbol('nested unwind'); assert.throws(() => materializationError(prepare, fence, new PrepareError('Materialization', value)), cause => cause === value);
  for (const kind of ['Context', 'Instructions', 'Input', 'Storage'] as const) assert.throws(() => convert(new WorkspaceSubmissionError(kind, value)), cause => cause === value);
  assert.throws(() => convert(new WorkspaceSubmissionError('Context', 'Conflict')), cause => cause === 'Conflict');
});
test('cancellation maps actual nested submission errors and preserves unknown values', () => {
  for (const [code, expected] of [['Conflict', 'Conflict'], ['Corrupt', 'Corrupt'], ['InvalidInput', 'InvalidInput'], ['NotFound', 'Unavailable'], ['Unavailable', 'Unavailable']] as const) {
    const error = workspaceAgentError(new WorkspaceSubmissionError('Input', new SubmissionError(code))); assert.equal(error.kind, 'Domain'); assert.ok(error.original instanceof CatalogError); assert.equal(error.original.code, expected);
  }
  const unbound = workspaceAgentError(new WorkspaceSubmissionError('Unbound')); assert.ok(unbound.original instanceof CatalogError); assert.equal(unbound.original.code, 'Conflict');
  for (const value of [null, Symbol('unwind'), new Error('unwind'), {kind: 'Unbound'}]) assert.throws(() => workspaceAgentError(value), cause => cause === value);
  const value = {code: 'Corrupt'}; assert.throws(() => workspaceAgentError(new WorkspaceSubmissionError('Input', value)), cause => cause === value);
});
test('preparation command identity preserves frozen bytes, known invalid input and getter unwind', () => {
  assert.deepEqual(identity(prepare).fingerprint, createHash('sha256').update('agent.queue.preview.prepare:1:' + frozenCommand(prepare)).digest());
  assert.throws(() => identity({...prepare, requestJson: null}), cause => cause instanceof SqlImmediateFailure && cause.kind === 'Domain' && cause.reason instanceof CatalogError && cause.reason.code === 'InvalidInput');
  const original = Symbol('command unwind'); assert.throws(() => identity({...prepare, get conversationId(): string {throw original;}}), cause => cause === original);
  assert.equal(Buffer.from(encodeJsonValue(fence.position)).toString(), '9007199254740993');
});
