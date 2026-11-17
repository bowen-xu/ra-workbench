// Original retained_text_tests.rs assertions, c54f796; execution follows complete source transfer.
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {retainUsers, retainUsersWithByteBudget, Utf8RetainedTextPolicy} from '../../src/context/retained-text.mts';
import type {RetainedTextPolicy} from '../../src/context/retained-text.mts';
import type {ContentPart, ModelMessage} from '../../src/model/types.mts';
import {CompactionFailure} from '../../src/context/compaction-strategy.mts';
import {utf8Length} from '../../src/primitives.mts';
const user = (value: string): ModelMessage => ({kind: 'user', content: [{kind: 'text', text: value}], sourceItemId: null});
const image = (): ContentPart => ({kind: 'image', mediaType: 'image/png', bytes: new Uint8Array([1, 2, 3])});
const texts = (messages: readonly ModelMessage[]): string[] => messages.flatMap(message => message.kind === 'user' ? message.content.flatMap(part => part.kind === 'text' ? [part.text] : []) : []);
function contentBytes(messages: readonly ModelMessage[]): bigint | null {
  let sum = 0n; for (const message of messages) {if (message.kind !== 'user') return null;
    for (const part of message.content) {sum += part.kind === 'text' ? utf8Length(part.text) : BigInt(part.bytes.length); if (sum > (1n << 64n) - 1n) return null;}}
  return sum;
}
test('newest_then_boundary_preserve_head_tail_and_chronology', () => {
  const kept = retainUsers([user('older'), user('HEADmiddleTAIL'), user('last')], new Utf8RetainedTextPolicy(3n));
  assert.deepEqual(texts(kept), ['HEAD…2 tokens truncated…TAIL', 'last']);
});
test('truncates_parts_individually_and_keeps_boundary_attachments', () => {
  const kept = retainUsers([{kind: 'user', content: [image(), {kind: 'text', text: 'first'}, {kind: 'text', text: 'abcdefgh'}, {kind: 'text', text: 'drop'}, image()], sourceItemId: null}], new Utf8RetainedTextPolicy(3n));
  const first = kept[0]; assert.ok(first?.kind === 'user'); assert.equal(first.content.length, 4); assert.equal(first.content[0]?.kind, 'image'); assert.equal(first.content.at(-1)?.kind, 'image');
  assert.deepEqual(texts(kept), ['first', 'ab…1 tokens truncated…gh']);
});
test('attachment_only_costs_one_and_invalid_policy_fails', () => {
  const kept = retainUsers([user('old'), {kind: 'user', content: [image()], sourceItemId: null}], new Utf8RetainedTextPolicy(1n));
  assert.equal(kept.length, 1); assert.deepEqual(texts(kept), []); assert.throws(() => retainUsers([], new Utf8RetainedTextPolicy(0n)));
});
test('unicode_truncation_uses_valid_boundaries', () => {assert.equal(new Utf8RetainedTextPolicy(2n).truncate('开始长长长结束', 2n), '开…4 tokens truncated…束');});
test('supplier_can_replace_accounting_and_truncation', () => {
  const custom: RetainedTextPolicy = {maxTokens: () => 1n, tokens: text => BigInt([...text].length), truncate: () => 'supplier summary'};
  assert.deepEqual(texts(retainUsers([user('abcdef')], custom)), ['supplier summary']);
});
test('byte_guard_truncates_original_newest_text_instead_of_dropping_it', () => {
  const original = 'HEAD' + '中文\n"'.repeat(100) + 'TAIL', users = [user('older'), user(original)];
  const kept = retainUsersWithByteBudget(users, new Utf8RetainedTextPolicy(64000n), 64n, contentBytes); assert.equal(kept.length, 1); assert.ok((contentBytes(kept) ?? 65n) <= 64n);
  const retained = texts(kept)[0]; assert.ok(retained !== undefined && retained.startsWith('HEAD') && retained.endsWith('TAIL'));
  assert.equal(retained.match(/tokens truncated/gu)?.length, 1); assert.deepEqual(texts(users), ['older', original]);
});
test('byte_guard_preserves_boundary_attachments_and_rejects_unfittable_newest', () => {
  const users: ModelMessage[] = [user('old'), {kind: 'user', content: [image(), {kind: 'text', text: 'abcdefgh'.repeat(100)}, image()], sourceItemId: null}];
  const policy = new Utf8RetainedTextPolicy(64000n), kept = retainUsersWithByteBudget(users, policy, 64n, contentBytes), first = kept[0];
  assert.ok(first?.kind === 'user'); assert.equal(kept.length, 1); assert.deepEqual(first.content[0], image()); assert.deepEqual(first.content.at(-1), image()); assert.ok((contentBytes(kept) ?? 65n) <= 64n);
  assert.throws(() => retainUsersWithByteBudget([user('old'), {kind: 'user', content: [image()], sourceItemId: null}], policy, 2n, contentBytes),
    error => error instanceof CompactionFailure && error.code === 'InvalidBudget');
});
test('byte_guard_exact_boundary_and_measurement_failure', () => {
  const policy = new Utf8RetainedTextPolicy(64000n); assert.deepEqual(texts(retainUsersWithByteBudget([user('abcd')], policy, 4n, contentBytes)), ['abcd']);
  assert.throws(() => retainUsersWithByteBudget([user('abcd')], policy, 3n, contentBytes), error => error instanceof CompactionFailure && error.code === 'InvalidBudget');
  assert.throws(() => retainUsersWithByteBudget([], policy, 0n, contentBytes)); assert.throws(() => retainUsersWithByteBudget([user('abcd')], policy, 4n, () => null));
});
test('byte_guard_delegates_supplier_units_and_measures_its_marker', () => {
  const characters: RetainedTextPolicy = {maxTokens: () => 100n, tokens: text => BigInt([...text].length), truncate: (text, tokens) => [...text].slice(0, Number(tokens)).join('') + '[cut]'};
  const kept = retainUsersWithByteBudget([user('中'.repeat(30))], characters, 11n, contentBytes); assert.deepEqual(texts(kept), ['中中[cut]']); assert.equal(contentBytes(kept), 11n);
});
