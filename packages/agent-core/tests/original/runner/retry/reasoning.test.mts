// Original tests/runner/retry/reasoning.rs assertion, Workbench c54f796.
import assert from 'node:assert/strict'; import {test} from 'node:test';
import {ModelError, reconstructHistory, type ModelStreamEvent} from '@research-assistant/agent-core/model';
import {TurnRunner} from '@research-assistant/agent-core/runner'; import {ReasoningSummaryIndex} from '@research-assistant/agent-core/protocol';
import {setup, Tools, uuid, begin, answer, limits, NoAdditionalInputForTest, RetryRecorder} from '../fixture.mts';
import {script, response, failure} from './fixture.mts';
test('public_summary_output_uses_local_visible_output_retry_reset_but_empty_parts_do_not', async () => {
  for (const text of ['', 'public你']) {
    const f = setup([]), index = ReasoningSummaryIndex.from((1n << 63n) - 1n), partial: (ModelStreamEvent | ModelError)[] = [begin(), {kind: 'reasoningSummaryStarted', itemId: 'failed-summary'}, {kind: 'reasoningSummaryPartAdded', itemId: 'failed-summary', summaryIndex: index}];
    if (text !== '') partial.push({kind: 'reasoningSummaryDelta', itemId: 'failed-summary', summaryIndex: index, text}); partial.push(new ModelError('Unavailable'));
    const transport = script([failure(new ModelError('Unavailable'), false), failure(new ModelError('Unavailable'), true), {kind: 'stream', events: partial}, response(answer())]), tools = new Tools(f.sink), waits: bigint[] = [];
    await new TurnRunner({...f, transport, tools, limits: {...limits(), model_calls: 4n}}).runWithRetryWait(uuid(2), f.request, new NoAdditionalInputForTest(), new RetryRecorder(waits));
    assert.deepEqual(waits, text === '' ? [250n, 500n, 1000n] : [250n, 500n, 250n]);
    assert.ok([...f.sink.projection.turn(uuid(2))?.items.values() ?? []].some(item => item.kind.type === 'reasoningSummary' && item.interrupted && !item.completed));
    assert.ok(reconstructHistory(f.sink.projection).every(message => !(message.kind === 'canonicalOutput' && message.item.normalized?.type === 'reasoningSummary')));
  }
});
