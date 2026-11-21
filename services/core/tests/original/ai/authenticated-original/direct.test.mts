/** Original ignored authenticated_smoke.rs direct text/vision/auth cases. */
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {AgentChatGptAuthentication} from '../../../../src/agent/authentication/index.mts';
import {nextRequestId, PROFILE_OWNER, developmentBridge, ReceiptCounter, syntheticRequest, syntheticVisionContent, timeout} from './fixture.mts';
test('authenticated_chatgpt_direct_text_smoke', {skip: 'real model call; requires explicit opt-in, app-owned login, and closed dev application'}, async () => {
  const owner = await PROFILE_OWNER.acquire(); try {await using f = await developmentBridge(); const receipts = new ReceiptCounter();
    try {await timeout(90000, syntheticRequest(f.bridge, receipts, [{kind: 'text', text: 'This is a synthetic connectivity test. Reply with only OK.'}]));} finally {await f.bridge.stop();}
    assert.equal(receipts.count, 1n); assert.equal(nextRequestId(f.bridge), 3n);
  } finally {owner.release();}
});
test('authenticated_chatgpt_direct_vision_smoke', {skip: 'real vision model call; requires explicit opt-in, app-owned login, and closed dev application'}, async () => {
  const owner = await PROFILE_OWNER.acquire(); try {await using f = await developmentBridge(); const receipts = new ReceiptCounter();
    try {await timeout(90000, syntheticRequest(f.bridge, receipts, syntheticVisionContent()));} finally {await f.bridge.stop();}
    assert.equal(receipts.count, 1n); assert.equal(nextRequestId(f.bridge), 3n);
  } finally {owner.release();}
});
test('authenticated_chatgpt_auth_refresh_smoke', {skip: 'real auth refresh; requires explicit opt-in, app-owned login, and closed dev application'}, async () => {
  const owner = await PROFILE_OWNER.acquire(); try {await using f = await developmentBridge(); const auth = new AgentChatGptAuthentication(f.bridge);
    const first = await timeout(30000, auth.acquire()), scope = first.scopeId();
    const second = await timeout(30000, auth.acquire()); assert.equal(second.scopeId(), scope); await f.bridge.stop();
  } finally {owner.release();}
});
