import {sqlInteger} from '../model-contracts-original/fixture.mts';
import {text} from '../model-contracts-original/fixture.mts';
import {array} from '../model-contracts-original/fixture.mts';
import {must} from '../model-contracts-original/fixture.mts';
import {record} from '../model-contracts-original/fixture.mts';
/** Original inline tests plus the directory provider's transaction contract. */
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import {encodeCanonicalJsonValue, type JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import * as address from '@research-assistant/agent-core/text-patch/address';
import {glob, boundMatches, PAGE_BYTES} from '../../../../src/agent/context-session/resource-tools/discovery.mts';
import {changeIn} from '../../../../src/agent/context-session/workspace.mts';
import {database, id, values, kind} from './fixture.mts';
import {SQL} from './catalog-configuration-original-resources.mts';
test('glob_contract_matches_zero_or_more_nested_directories', () => {
  const nested = glob('sections/**/*.tex'); assert.equal(nested.isMatch('sections/methods.tex'), true); assert.equal(nested.isMatch('sections/parts/METHODS.tex'), true); assert.equal(nested.isMatch('other/methods.tex'), false); assert.equal(glob('sections/*.tex').isMatch('sections/parts/a.tex'), false); assert.equal(glob('?.tex').isMatch('文.tex'), true); for (const invalid of ['../*.tex', '/private/*', '[ab].tex', '{a,b}.tex']) assert.throws(() => glob(invalid));
});
test('content_result_byte_budget_preserves_whole_matches_and_next_offset', () => {
  const matches = Array.from({length: 20}, (_, index) => ({sourceId: `source-${index}`, snippet: '文'.repeat(1000), anchor: 'never sent'})), value = boundMatches({total: 20n, nextOffset: null, matches}, 0n); assert.ok(value !== null && typeof value === 'object' && !Array.isArray(value)); assert.ok(Array.isArray(record(value).matches)); const length = array(record(value).matches).length; assert.ok(length > 0 && length < 20); assert.equal(record(value).nextOffset, BigInt(length)); const bytes = encodeCanonicalJsonValue(value); assert.ok(bytes.length <= PAGE_BYTES); assert.equal(Buffer.from(bytes).toString().includes('anchor'), false); const first = array(must(record(value).matches))[0]; assert.ok(first !== null && typeof first === 'object' && !Array.isArray(first)); assert.equal(typeof record(first).snippet, 'string'); assert.equal(Array.from(text(record(first).snippet)).length, 1000);
});
test('segments_preserve_opaque_ids_and_unicode', () => {assert.equal(address.object('notes', ['a/b #引']), 'source://notes/a%2Fb%20%23%E5%BC%95');});
test('directory_configuration_keeps_identity_and_history_and_checks_stale_changes', async t => {
  const db = await database(t), chat = id(), folder = id(); await db.run(SQL['workspace.rs'][6]!); await db.run(SQL['workspace.rs'][7]!, [folder]); await db.run(SQL['workspace.rs'][8]!, [chat]); const request = (expected: string | null, next: string | null) => ({conversationId: chat, expectedDirectoryId: expected, directoryId: next}), root = 'managed', selected = await changeIn(db, request(null, folder), 3n, root); assert.ok(selected); assert.equal(selected.path, path.join(root, folder, 'source')); await assert.rejects(changeIn(db, request(null, null), 3n, root), kind('Conflict')); await assert.rejects(changeIn(db, request(folder, null), 2n, root), kind('Conflict')); assert.equal(await changeIn(db, request(folder, null), 3n, root), null); const saved=await values(db, SQL['workspace.rs'][9]!, [chat]);assert.deepEqual([saved[0],sqlInteger(saved[1])], ['Preserved', 3n]); await db.run(SQL['workspace.rs'][10]!); await assert.rejects(changeIn(db, request(null, folder), 3n, root), kind('Conflict'));
});

test('directory_result_question_failure_rolls_back_the_binding_swap', async t => {
  const db = await database(t), chat = id(), folder = id();
  await db.run(SQL['workspace.rs'][6]!);
  await db.run(SQL['workspace.rs'][7]!, [folder]);
  await db.run(SQL['workspace.rs'][8]!, [chat]);
  const failure = new Error('synthetic directory result unavailable'), phases: boolean[] = [];
  const request = {conversationId: chat, expectedDirectoryId: null, directoryId: folder};
  await assert.rejects(changeIn(db, request, 3n, 'managed', async () => {
    phases.push(db.inTransaction);
    if (phases.length === 2) {
      // The second question sees the tentative swap; a preflight cannot replace it.
      assert.equal((await db.get(SQL['workspace.rs'][0]!, [chat]))?.id, folder);
      throw failure;
    }
    return {directories: [{id: folder, title: 'Before swap'}]};
  }), cause => cause === failure);
  assert.deepEqual(phases, [false, true]);
  assert.equal(db.inTransaction, false);
  assert.equal(await db.get(SQL['workspace.rs'][0]!, [chat]), undefined);
  const saved = await values(db, SQL['workspace.rs'][9]!, [chat]);
  assert.deepEqual([saved[0], sqlInteger(saved[1])], ['Preserved', 3n]);
});

test('directory_result_question_keeps_the_latest_title_or_null_without_undoing_the_binding', async t => {
  const db = await database(t), chat = id(), folder = id();
  await db.run(SQL['workspace.rs'][6]!);
  await db.run(SQL['workspace.rs'][7]!, [folder]);
  await db.run(SQL['workspace.rs'][8]!, [chat]);
  for (const latest of ['After swap', null]) {
    let calls = 0;
    const result = await changeIn(db, {conversationId: chat, expectedDirectoryId: null, directoryId: folder}, 3n, 'managed', async () => {
      calls++;
      assert.equal(db.inTransaction, calls === 2);
      const title = calls === 1 ? 'Before swap' : latest;
      return {directories: title === null ? [] : [{id: folder, title}]};
    });
    assert.equal(calls, 2);
    if (latest === null) assert.equal(result, null);
    else {
      assert.ok(result !== null);
      assert.deepEqual(Object.values(result), [folder, latest, path.join('managed', folder, 'source')]);
    }
    assert.equal(db.inTransaction, false);
    assert.equal((await db.get(SQL['workspace.rs'][0]!, [chat]))?.id, folder);
    assert.equal(await changeIn(db, {conversationId: chat, expectedDirectoryId: folder, directoryId: null}, 3n, 'managed'), null);
  }
});
