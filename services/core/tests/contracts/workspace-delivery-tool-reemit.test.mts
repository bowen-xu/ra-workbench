import assert from 'node:assert/strict';
import {describe, it} from 'node:test';
import {RuntimeEvents} from '../../src/runtime-events.mts';
import {Confirmation, Scope} from '../../src/agent/workspace-commands.mts';
import {DeliveryTools, RequestSerde, type Request} from '../../src/agent/workspace-delivery-tool.mts';
import {encodeJsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';

const SCOPE = new Scope(
  '11111111-1111-4111-8111-111111111111',
  '22222222-2222-4222-8222-222222222222',
  '33333333-3333-4333-8333-333333333333',
  '44444444-4444-4444-8444-444444444444',
);
const TURN_ID = '55555555-5555-4555-8555-555555555555';
const LEASE_ID = '66666666-6666-4666-8666-666666666666';
const MANIFEST_HASH = 'a'.repeat(64);
const BINDING = new Confirmation(SCOPE, TURN_ID, LEASE_ID, MANIFEST_HASH);

function decodeRequest(payload: unknown): Request {
  return RequestSerde.decode(encodeJsonValue(payload as never));
}

describe('DeliveryTools bounded idempotent re-emission', () => {
  it('recovers when the initial broadcast is dropped and a late listener receives a re-emitted request with the same requestId', async () => {
    const seen: Request[] = [];
    const events = new RuntimeEvents(async (name, payload) => {
      assert.equal(name, 'research-workspace-file-delivery');
      const req = decodeRequest(payload);
      seen.push(req);
      // Drop the first emission (simulating renderer mid-reload / unsubscribed gap).
      if (seen.length === 2) {
        tools.report({request: req, complete: true, message: 'delivered on retry'});
      }
    });
    const tools = DeliveryTools.forEvents(events, [20, 40, 80]);
    const result = await tools.deliver(SCOPE, TURN_ID, BINDING);
    assert.equal(result.complete, true);
    assert.equal(result.message, 'delivered on retry');
    assert.equal(seen.length, 2);
    assert.equal(seen[0]!.requestId, seen[1]!.requestId);

    // Wait beyond the next scheduled interval to verify re-emission stopped after report().
    await new Promise(resolve => setTimeout(resolve, 70));
    assert.equal(seen.length, 2);
  });

  it('never re-emits when the initial broadcast is reported immediately', async () => {
    let emitCount = 0;
    const events = new RuntimeEvents(async (_name, payload) => {
      emitCount += 1;
      const req = decodeRequest(payload);
      queueMicrotask(() => {
        tools.report({request: req, complete: true, message: 'fast path'});
      });
    });
    const tools = DeliveryTools.forEvents(events, [20, 40]);
    const result = await tools.deliver(SCOPE, TURN_ID, BINDING);
    assert.equal(result.complete, true);
    await new Promise(resolve => setTimeout(resolve, 60));
    assert.equal(emitCount, 1);
  });

  it('cancels scheduled re-emissions immediately when aborted', async () => {
    let emitCount = 0;
    const controller = new AbortController();
    const events = new RuntimeEvents(async () => {
      emitCount += 1;
      controller.abort();
    });
    const tools = DeliveryTools.forEvents(events, [20, 40]);
    await assert.rejects(() => tools.deliver(SCOPE, TURN_ID, BINDING, controller.signal), /File delivery result unknown/);
    await new Promise(resolve => setTimeout(resolve, 70));
    assert.equal(emitCount, 1);
  });
});
