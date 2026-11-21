import {object as requireJsonObject} from "../../../serde-value.mts";
/** All original revalidation.rs metadata/raw text and authority tests. */
import test from 'node:test';
import assert from 'node:assert/strict';
import {decodeJsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {Fixture, timeout, WAIT} from './fixture.mts';
import {withDb} from './data.mts';
import {SQL} from './non-actual-foundations-resources.mts';
test('each_current_metadata_input_change_during_native_wait_requires_another_projection', async t => {
  for (const [index, before, after] of [[0, 'Metadata Ω', 'Changed title Ω'], [1, 'Given', 'Changed given Ω'], [2, 'https://example.invalid/Ω', 'Changed identifier Ω']] as const) {
    const fixture = await Fixture.create(t), old = await fixture.response(), sql = SQL['revalidation.rs'][index]; await withDb(fixture.store, db => db.run(sql, [after])); const next = await fixture.response(); await withDb(fixture.store, db => db.run(sql, [before])); await fixture.configure([old, next], 0, false); const caller = await fixture.spawn(fixture.metadataRead()), entered = await fixture.entered(0); if (entered) await withDb(fixture.store, db => db.run(sql, [after])); await fixture.release(); const output = await timeout(caller.promise, WAIT); await fixture.service.shutdown(); assert.ok(entered, 'the actual exchange must be held before mutation'); assert.equal(output.is_error, false, output.content); assert.ok(output.content.includes(after)); assert.equal(await fixture.calls(), 2, 'changed capture must not reuse the old projected body'); assert.equal(await fixture.proofs(), 0n);
  }
});
test('mixed_search_rechecks_other_core_text_after_metadata_wait_instead_of_returning_its_old_prefix', async t => {
  const fixture = await Fixture.create(t); await fixture.mixed(true); const response = await fixture.response(); await fixture.configure([response], 0, false); const caller = await fixture.spawn(fixture.search()), entered = await fixture.entered(0); if (entered) await fixture.changeNote('Current changed Note Ω'); await fixture.release(); const output = await timeout(caller.promise, WAIT); await fixture.service.shutdown(); assert.ok(entered); assert.equal(output.is_error, false, output.content); assert.ok(output.content.includes('Current changed Note Ω')); assert.equal(await fixture.calls(), 1, 'unchanged metadata stays valid while the Core prefix is reread'); assert.equal(await fixture.proofs(), 2n);
});
test('conversation_revocation_during_native_wait_prevents_a_successful_metadata_result', async t => {
  const fixture = await Fixture.create(t), response = await fixture.response(); await fixture.configure([response], 0, false); const caller = await fixture.spawn(fixture.metadataRead()), entered = await fixture.entered(0); if (entered) await withDb(fixture.store, db => db.run(SQL['revalidation.rs'][3]!, [fixture.record.conversation_id])); await fixture.release(); const output = await timeout(caller.promise, WAIT); await fixture.service.shutdown(); assert.ok(entered && output.is_error); const value = decodeJsonValue(Buffer.from(output.content)); assert.equal(requireJsonObject(value).error, 'independent conversation unavailable'); assert.equal(output.content.includes('Metadata Ω'), false); assert.equal(await fixture.calls(), 1); assert.equal(await fixture.proofs(), 0n);
});
