// Original model/chat_decoder/tests.rs, c54f796. All ten original tests and helpers.
import test from 'node:test';
import assert from 'node:assert/strict';
import {ChatDecoder} from '../../../../src/agent/model/chat-decoder.mts';
import {ModelError, ResponseAssembler} from '@research-assistant/agent-core/model';
import {decodeJsonValue, encodeJsonValue, type JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';

const failure = (code: string) => (error: unknown) => error instanceof ModelError && error.code === code;
const wire = (value: JsonValue): string => new TextDecoder().decode(encodeJsonValue(value));
const decoder = () => ChatDecoder.new('fixture', 2n, 4096n);
function chunk(delta: JsonValue, reason: string | null): string {
  return wire({id:'response-1', model:'actual-model', object:'chat.completion.chunk',
    choices:[{index:0n, delta, finish_reason:reason}]});
}
const tool = (index: bigint, id: string, args: string): JsonValue =>
  ({index, id, type:'function', function:{name:'read', arguments:args}});
function assemble(payloads: readonly string[]) {
  const parser = decoder();
  const assembler = new ResponseAssembler({textBytes:4096n, argumentBytes:4096n, toolCalls:2n});
  for (const data of payloads) for (const event of parser.decode(data)) assembler.push(event);
  return assembler.finish();
}

test('interleaved_tool_chunks_and_trailing_usage_reach_core_without_losing_identity', () => {
  const response = assemble([
    chunk({role:'assistant',content:'检查文稿'}, null),
    chunk({tool_calls:[tool(0n,'call-a','{"path":'),tool(1n,'call-b','{}')]}, null),
    chunk({tool_calls:[{index:0n,id:null,type:null,function:{name:null,arguments:'"a.tex"}'}}]}, 'tool_calls'),
    wire({id:'response-1',model:'actual-model',object:'chat.completion.chunk',choices:[],
      usage:{prompt_tokens:35n,completion_tokens:12n}}), '[DONE]',
  ]);
  assert.equal(response.text, '检查文稿');
  assert.equal(response.actualModel.modelId, 'actual-model');
  assert.equal(response.toolCalls[0]!.callId, 'call-a');
  assert.equal(response.toolCalls[0]!.rawArgumentsJson, '{"path":"a.tex"}');
  assert.equal(response.toolCalls[1]!.callId, 'call-b');
  assert.equal(response.usage.inputTokens, 35n);
  assert.equal(response.usage.outputTokens, 12n);
});

test('empty_continuation_id_preserves_the_established_tool_call', () => {
  const response = assemble([
    chunk({tool_calls:[tool(0n,'call-a','{"path":')]}, null),
    chunk({tool_calls:[{index:0n,id:'',type:'function',function:{arguments:'"a.tex"}'}}]}, 'tool_calls'), '[DONE]',
  ]);
  assert.equal(response.toolCalls.length, 1);
  assert.equal(response.toolCalls[0]!.callId, 'call-a');
  assert.equal(response.toolCalls[0]!.name, 'read');
  assert.equal(response.toolCalls[0]!.rawArgumentsJson, '{"path":"a.tex"}');
});

test('empty_id_cannot_establish_a_tool_call_or_a_new_index', () => {
  let parser = decoder();
  assert.throws(() => parser.decode(chunk({tool_calls:[tool(0n,'','{}')]}, null)), failure('InvalidStream'));
  parser = decoder();
  parser.decode(chunk({tool_calls:[tool(0n,'call-a','')]}, null));
  assert.throws(() => parser.decode(chunk({tool_calls:[tool(1n,'','{}')]}, null)), failure('InvalidStream'));
});

test('missing_finish_or_done_cannot_release_tools', () => {
  const pending = chunk({tool_calls:[tool(0n,'a','{}')]}, null);
  assert.throws(() => assemble([pending,'[DONE]']), failure('IncompleteStream'));
  assert.throws(() => assemble([pending,chunk({},'tool_calls')]), failure('IncompleteStream'));
});

test('completed_calls_keep_invalid_json_and_non_object_strings_for_handler_validation', () => {
  for (const raw of ['', '{', '[1]', 'null', '17', '"text"']) {
    const response = assemble([chunk({tool_calls:[tool(0n,'call',raw)]},'tool_calls'),'[DONE]']);
    assert.equal(response.toolCalls[0]!.rawArgumentsJson, raw);
  }
});

test('truncation_and_filtering_do_not_parse_incomplete_tool_arguments', () => {
  for (const [reason,error] of [['length','Truncated'],['content_filter','Filtered']]) {
    assert.throws(() => assemble([
      chunk({tool_calls:[tool(0n,'a','{"partial')]},reason!), '[DONE]',
    ]), failure(error!));
  }
});

test('invalid_chunks_poison_decoder_and_cannot_be_repaired_by_done', () => {
  const invalid: JsonValue[] = [
    {index:1n,delta:{},finish_reason:'stop'},
    {index:0n,delta:{role:'user'},finish_reason:'stop'},
    {index:0n,delta:{audio:{}},finish_reason:'stop'},
    {index:0n,delta:{function_call:{}},finish_reason:'stop'},
    {index:0n,delta:{},finish_reason:'function_call'},
    {index:0n,delta:{},finish_reason:'tool_calls'},
  ];
  for (const choice of invalid) {
    const parser = decoder();
    const payload = wire({id:'r',model:'m',object:'chat.completion.chunk',choices:[choice]});
    assert.throws(() => parser.decode(payload));
    assert.throws(() => parser.decode('[DONE]'), failure('InvalidStream'));
  }
});

test('response_and_tool_identity_cannot_change_midstream', () => {
  for (const delta of [
    {tool_calls:[tool(0n,'different','{}')]},
    {tool_calls:[tool(1n,'a','{}')]},
    {tool_calls:[{index:0n,function:{name:'write',arguments:'{}'}}]},
  ]) {
    const parser = decoder();
    parser.decode(chunk({tool_calls:[tool(0n,'a','')]},null));
    assert.throws(() => parser.decode(chunk(delta,null)), failure('InvalidStream'));
  }
  for (const field of ['model','id']) {
    const parser = decoder();
    parser.decode(chunk({},null));
    const payload = decodeJsonValue(Buffer.from(chunk({},null))) as Record<string,JsonValue>;
    payload[field] = 'different';
    assert.throws(() => parser.decode(wire(payload)), failure('InvalidStream'));
  }
});

test('budgets_bound_wire_payload_and_tool_index_storage', () => {
  let parser = decoder();
  assert.throws(() => parser.decode('x'.repeat(4097)), failure('BudgetExceeded'));
  parser = ChatDecoder.new('fixture',1n,4096n);
  parser.decode(chunk({tool_calls:[tool(0xffff_ffffn,'a','{}')]},null));
  assert.throws(() => parser.decode(chunk({tool_calls:[tool(0n,'b','{}')]},null)), failure('BudgetExceeded'));
});

test('refusal_is_visible_and_terminal_choice_rejects_late_content', () => {
  const response = assemble([chunk({refusal:'Cannot assist'},'stop'),'[DONE]']);
  assert.equal(response.text,'Cannot assist');
  const parser = decoder();
  parser.decode(chunk({},'stop'));
  assert.throws(() => parser.decode(chunk({content:'late'},null)), failure('InvalidStream'));
});
