// Original model/responses_metadata.rs inline cache-key test, c54f796.
import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {ResponsesRequestMetadata} from '../../../../src/agent/model/responses-metadata.mts';
import type {JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
test('cache_key_survives_turn_and_window_changes_but_not_a_new_conversation',()=>{
  const parent=randomUUID(),child=randomUUID();
  const previous:Record<string,JsonValue>={},next:Record<string,JsonValue>={},fork:Record<string,JsonValue>={};
  ResponsesRequestMetadata.new(parent,randomUUID(),0n).applyBody(previous);
  ResponsesRequestMetadata.new(parent,randomUUID(),2n).applyBody(next);
  ResponsesRequestMetadata.new(child,randomUUID(),2n).applyBody(fork);
  assert.equal(previous.prompt_cache_key,next.prompt_cache_key);
  assert.notDeepEqual(previous.client_metadata,next.client_metadata);
  assert.equal(fork.prompt_cache_key,child);
  assert.notEqual(next.prompt_cache_key,fork.prompt_cache_key);
});
