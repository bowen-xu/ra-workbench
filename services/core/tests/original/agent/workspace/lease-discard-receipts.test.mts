// Six original workspace/lease/tests/discard_receipts.rs tests, real journal/receipt files.
import assert from 'node:assert/strict'; import {test} from 'node:test';
import {encodeJsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {journalName, receiptName} from '../../../../src/agent/workspace/discard.mts';
import {Fixture, fs, path, randomUUID, manifest, input, error, exists} from './lease-fixture.mts';
test('completion_survives_reopen_and_fences_same_identity_recreation', async () => {
  await using temp = await Fixture.new(); const m = manifest(), first = await temp.store(); const lease = temp.own(await first.create(structuredClone(m), input())); await lease.close(); await first.discard(m.identity); await first.close();
  const copies = await temp.store(), receipt = temp.join(receiptName(m.identity)); assert.ok((await fs.stat(receipt)).isFile()); const saved = await fs.readFile(receipt); await copies.discard(m.identity); assert.deepEqual(await fs.readFile(receipt), saved);
  await assert.rejects(copies.create(structuredClone(m), input()), error('Conflict')); await assert.rejects(copies.restore(m.identity), error('Incomplete')); const wrong = {...m.identity, turn_id: randomUUID()}; await assert.rejects(copies.discard(wrong), error('Conflict'));
  const next = structuredClone(m); next.identity.lease_id = randomUUID(); const nextLease = temp.own(await copies.create(next, input())); await nextLease.close(); await copies.discard(next.identity);
});
test('completed_receipt_never_authorizes_deleting_replacement_even_with_matching_inode', async () => {
  await using temp = await Fixture.new(); const copies = await temp.store(), m = manifest(), lease = temp.own(await copies.create(structuredClone(m), input())); await lease.close(); await copies.discard(m.identity);
  const folder = temp.join(m.identity.lease_id); await fs.mkdir(folder); await fs.writeFile(path.join(folder, 'keep'), 'replacement'); const metadata = await fs.stat(folder, {bigint: true});
  await fs.writeFile(temp.join(receiptName(m.identity)), encodeJsonValue({identity: m.identity, device: metadata.dev, inode: metadata.ino})); await assert.rejects(copies.discard(m.identity), error('Conflict')); assert.deepEqual(await fs.readFile(path.join(folder, 'keep')), Buffer.from('replacement'));
});
test('interrupted_removal_without_child_reaches_durable_completion', async () => {
  await using temp = await Fixture.new(); const copies = await temp.store(), m = manifest(), lease = temp.own(await copies.create(structuredClone(m), input())); await lease.close(); const folder = temp.join(m.identity.lease_id), metadata = await fs.stat(folder, {bigint: true}), journal = temp.join(journalName(m.identity));
  await fs.writeFile(journal, encodeJsonValue({identity: m.identity, device: metadata.dev, inode: metadata.ino})); await fs.rm(folder, {recursive: true}); await copies.discard(m.identity); assert.equal(await exists(journal), false); await copies.discard(m.identity);
});
test('corrupt_or_oversized_receipt_fails_closed', async () => {
  await using temp = await Fixture.new(); const copies = await temp.store(), m = manifest(), receipt = temp.join(receiptName(m.identity)); await fs.writeFile(receipt, '{}'); await assert.rejects(copies.discard(m.identity), error('Invalid'));
  await fs.writeFile(receipt, Buffer.alloc(8193, 120)); await assert.rejects(copies.discard(m.identity), error('Budget'));
});
test('reviewed_discard_journal_is_published_before_ownership_is_released', async () => {
  await using temp = await Fixture.new(); const copies = await temp.store(), m = manifest(), lease = temp.own(await copies.create(structuredClone(m), input())); assert.equal(await copies.discardState(m.identity), null); await lease.prepareDiscard([]);
  assert.equal(await copies.discardState(m.identity), 'Pending'); await assert.rejects(copies.restore(m.identity), error('Incomplete')); await copies.discard(m.identity); assert.equal(await copies.discardState(m.identity), 'Complete');
});
test('stale_review_never_publishes_a_discard_journal', async () => {
  await using temp = await Fixture.new(); const copies = await temp.store(), m = manifest(), lease = temp.own(await copies.create(structuredClone(m), input())); await fs.writeFile(path.join(await lease.workingDirectory(), 'later.tex'), 'keep'); await assert.rejects(lease.prepareDiscard([]), error('Conflict'));
  assert.equal(await copies.discardState(m.identity), null); const restored = temp.own(await copies.restore(m.identity)); assert.deepEqual(await fs.readFile(path.join(await restored.workingDirectory(), 'later.tex')), Buffer.from('keep'));
});
