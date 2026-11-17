// Original inline tests from protocol/reasoning.rs at Workbench c54f796. Execution follows the whole-source pass.
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {encodeJsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {ReasoningSummaryIndexSerde} from '../../src/protocol/reasoning.wire.mts';
import {ReasoningSummaryDraft, ReasoningSummaryIndex, validateSummaryParts} from '../../src/protocol/reasoning.mts';

test('indexes_are_lossless_canonical_i64_strings_without_an_array_allocation', () => {
  for (const value of [-(1n << 63n), -1n, 0n, 9_007_199_254_740_993n, (1n << 63n) - 1n]) {
    const index = ReasoningSummaryIndex.from(value);
    assert.equal(new TextDecoder().decode(ReasoningSummaryIndexSerde.encode(index)), `"${value}"`);
    assert.equal(ReasoningSummaryIndexSerde.decode(encodeJsonValue(value.toString())), index);
  }
  for (const invalid of ['+1', '01', '-0', '1.0', '9223372036854775808', '']) {
    assert.throws(() => ReasoningSummaryIndexSerde.decode(encodeJsonValue(invalid)));
  }
});

test('interleaved_parts_group_in_first_appearance_order_and_metadata_matches_key_json', () => {
  const draft = new ReasoningSummaryDraft();
  const a = ReasoningSummaryIndex.from(-(1n << 63n)), b = ReasoningSummaryIndex.from((1n << 63n) - 1n);
  draft.addPart(a); draft.addPart(a);
  draft.append(a, 'A你'); draft.append(b, 'B🦀'); draft.append(a, 'A2');
  const [text, parts] = draft.snapshot();
  assert.equal(text, 'A你A2B🦀');
  assert.ok(validateSummaryParts(text, parts));
  assert.equal(draft.metadataBytes(), BigInt(encodeJsonValue([a, b]).length));
  assert.equal(draft.textBytes(), BigInt(new TextEncoder().encode(text).length));
  assert.equal([...draft.parts()].length, 2);
});
