import {isJsonObject} from '@research-assistant/workbench-backend-sdk/json-wire';
import {defined} from '../model-contracts-original/fixture.mts';
import {record} from '../model-contracts-original/fixture.mts';
import {borrowMutable} from '../model-contracts-original/fixture.mts';
import {must} from '../model-contracts-original/fixture.mts';
// Original child_creation/tests/wire.rs: complete finite creation and recovery diagnostics.
import test from 'node:test';import assert from 'node:assert/strict';
import {CatalogDataFailure} from '@research-assistant/agent-core/conversation';
import {CreationFailure,CreationIntent,Host} from '../../../../src/agent/child-creation.mts';
import {CatalogMutationCommandError} from '../../../../src/agent/catalog-commands.mts';
import {WritingChildError as WritingCommandError} from '../../../../src/agent/writing-child-commands.mts';
import {Error as ReadingCommandError} from '../../../../src/agent/reading-child-commands.mts';
import {Error as NoteCommandError} from '../../../../src/agent/note-child-commands.mts';
import {errorOutput as paperOutput} from './tool-errors.mts';
import {errorOutput as noteOutput} from './tool-errors.mts';
import {command,restoredIntent,unknownToolError} from './fixture.mts';import {parse} from '../responses-continuation-original/fixture.mts';
import type {JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
function failure(host:Host){const value=command(host);return new CreationFailure(CreationIntent.from(value),new CatalogMutationCommandError('Data',new CatalogDataFailure('Unknown',{
  operationId:value.operation_id,epoch:'00000000-0000-0000-0000-00000000002a',sqlFence:'9007199254740993',phase:'commit',sqliteCode:'ConstraintViolation',sqliteExtendedCode:787,safeCause:'sql_commit_outcome_unknown'})));}
function object(value:JsonValue):Record<string,JsonValue>{assert.ok(isJsonObject(value));return value;}
function check(value:JsonValue,host:Host){const wire=object(value);assert.equal(wire.code,'catalogMutation');assert.deepEqual(restoredIntent(wire),command(host));assert.equal(Object.keys(wire).length,3);
  const reason=object(defined(wire.reason));assert.equal(reason.code,'storage');const storage=object(defined(reason.reason));assert.equal(storage.code,'DATA_SQL_COMMIT_UNKNOWN');const detail=object(defined(storage.reason));
  assert.equal(detail.sqlFence,'9007199254740993');assert.equal(detail.sqliteExtendedCode,787n);assert.equal(detail.safeCause,'sql_commit_outcome_unknown');const creation=object(defined(wire.creation));assert.equal(Object.keys(creation).length,3);
  for(const privateKey of ['prompt','body','sql','rawResponse']){assert.ok(!Object.hasOwn(wire,privateKey));assert.ok(!Object.hasOwn(creation,privateKey));assert.ok(!Object.hasOwn(detail,privateKey));}}
test('three_host_error_variants_preserve_complete_creation_and_safe_diagnostic',()=>{
  check(new WritingCommandError('CatalogMutation',failure(Host.Writing)).toJSON(),Host.Writing);check(new ReadingCommandError('CatalogMutation',failure(Host.Paper)).toJSON(),Host.Paper);check(new NoteCommandError('CatalogMutation',failure(Host.Note)).toJSON(),Host.Note);
});
test('paper_and_note_tool_errors_preserve_recovery_intent_instead_of_a_generic_failure',()=>{
  const paper=paperOutput(new ReadingCommandError('CatalogMutation',failure(Host.Paper))),note=noteOutput(new NoteCommandError('CatalogMutation',failure(Host.Note)));
  for(const [value,host]of [[paper,Host.Paper],[note,Host.Note]] as const){assert.ok(value.is_error);check(parse(value.content),host);}
  assert.deepEqual(parse(paperOutput(new ReadingCommandError('ParentNotRunning')).content),{code:'parentNotRunning'});
});
test('unknown_tool_creation_preserves_verified_identity_and_blocks_mismatch',()=>{
  for(const host of [Host.Paper,Host.Note]){const original=command(host),error=failure(host),result=unknownToolError(error,original,'00000000-0000-0000-0000-000000000008','00000000-0000-0000-0000-000000000009','00000000-0000-0000-0000-00000000000a');
    assert.equal(must(result).code,'ToolOutcomeUnknownDiagnostic');const value=must(must(result).diagnostic).toValue();assert.equal(record(must(value)).requestId,original.operation_id);assert.equal(record(must(value)).resultId,original.id);assert.equal(record(must(value)).conversationId,'00000000-0000-0000-0000-000000000008');assert.ok(!Object.hasOwn(record(value),'binding'));
    const mismatch=structuredClone(original);borrowMutable(mismatch.binding).resourceId+='x';assert.equal(must(unknownToolError(error,mismatch,'00000000-0000-0000-0000-000000000008','00000000-0000-0000-0000-000000000009','00000000-0000-0000-0000-00000000000a')).code,'ToolOutcomeUnknown');}
});
