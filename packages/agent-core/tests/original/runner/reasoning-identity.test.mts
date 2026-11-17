// Original tests/runner/reasoning_identity.rs assertion, Workbench c54f796.
import assert from 'node:assert/strict'; import {test} from 'node:test';
import {NativeItemData, ReasoningSummaryIndex} from '@research-assistant/agent-core/protocol';
import {RunError} from '@research-assistant/agent-core/runner';
import type {CompletedModelItem} from '@research-assistant/agent-core/model';
import {setup, runner, Tools, uuid, begin, model} from './fixture.mts';
test('fresh_source_identity_capacity_is_a_model_budget_error_and_counts_unicode_characters', async () => {
  for (const kind of ['summary', 'message', 'opaque']) {
    for (const [id, expected] of [['a'.repeat(257), 'BudgetExceeded'], ['名'.repeat(257), 'BudgetExceeded'], ['名'.repeat(256), null], [' \t', 'InvalidStream']] as const) {
      const item: CompletedModelItem = kind === 'summary' ? {canonicalItemId: null, native: null, normalized: {type: 'reasoningSummary', itemId: id, text: 'fact',
        parts: [{index: ReasoningSummaryIndex.from(0n), startByte: 0n, lenByte: 4n}]}}
        : kind === 'message' ? {canonicalItemId: null, native: null, normalized: {type: 'message', itemId: id, text: 'fact', phase: null}}
        : {canonicalItemId: null, normalized: null, native: {...NativeItemData.new('fixture', model(), 'reasoning', {opaque: 'fixture'}).toWire(), item_id: id}};
      const f = setup([[begin(), {kind: 'outputItemDone', item}, {kind: 'completed', reason: 'stop', endTurn: null}]]), tools = new Tools(f.sink);
      const operation = runner(f, tools).run(uuid(2), f.request);
      if (expected !== null) {
        await assert.rejects(operation, error => error instanceof RunError && error.code === 'Model' && error.modelError?.code === expected);
        const turn = f.sink.projection.turn(uuid(2)); assert.equal(turn?.failure?.[1], 'provider'); assert.ok(![...turn?.items.values() ?? []].some(item => item.accepted));
      } else {
        await operation; const turn = f.sink.projection.turn(uuid(2)); assert.equal(turn?.outcome, 'completed');
        assert.ok([...turn?.items.values() ?? []].some(item => item.accepted && item.completed && item.source?.providerItemId === id));
      }
    }
  }
});
