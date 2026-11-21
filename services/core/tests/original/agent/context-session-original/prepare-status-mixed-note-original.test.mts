import {decodeFixtureJson} from './fixture.mts';
import {array} from '../model-contracts-original/fixture.mts';
import {record as originalRecord} from '../model-contracts-original/fixture.mts';
import {must} from '../model-contracts-original/fixture.mts';
/** Complete original mixed.rs Core Note, read journal and Native manuscript tool case. */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';

import {restore} from '../../../../src/agent/context-session/index.mts';
import {grants} from '../../../../src/agent/context-session/resource-grants.mts';
import {withDb, id, scalar} from './fixture.mts';
import {binding, prepare, request, result, note, call, requiresWriting, writingTestFixture, writingTestRequest} from './prepare-status-original-fixture.mts';
import {executor} from './prepare-status-mixed-original-fixture.mts';
import {SQL} from './prepare-status-original-resources.mts';
test('actual_package_mixed_reads_keep_core_note_proofs_and_current_authorization', requiresWriting, async t => {
  const f = await writingTestFixture(t, false), native = await binding(), conversation = writingTestRequest(f, id()).conversationId, page = await withDb(f.store, note); f.store = f.store.withoutStaticWritingContextSources().withNativeWritingContext(native.clone()); const input = request(conversation, f.manuscript); input.resources.unshift({kind: 'note', resourceId: page}); const prepared = await prepare(f.store, f.models, structuredClone(input), null), record = await restore(f.store, {conversationId: conversation, requestId: input.requestId}); assert.equal(record.turn_id, result(prepared).turnId); let tools:Awaited<ReturnType<typeof executor>>|null = await executor(f.store.clone(), structuredClone(record)), proofCount = () => withDb(f.store, db => scalar(db, SQL['prepare_status/runtime_tests/mixed.rs'][0]!, [conversation, input.requestId])), search = call('research_search_sources', 'mixed-search', {query: 'Frozen'}), output = await tools.authorizeAndExecute(structuredClone(search)); assert.equal(output.is_error, false, output.content); const value = decodeFixtureJson(output.content), matched = new Set(array(originalRecord(must(value)).matches).flatMap(item => typeof originalRecord(must(item)).sourceId === 'string' ? [originalRecord(must(item)).sourceId] : [])); assert.equal(matched.size, 2, output.content); assert.equal(await proofCount(), 1n);
  const noteSource = record.input.context.find(source => source.resourceId === page); assert.ok(noteSource); const file = (await withDb(f.store, db => grants(db, [{kind: 'manuscriptFile', resourceId: f.manuscript, path: 'main.tex'}], null)))[0]!; for (const source of [noteSource.sourceId, file.sourceId]) {const read = await tools.authorizeAndExecute(call('research_read_source', source, {sourceId: source})); assert.equal(read.is_error, false, read.content); assert.ok(read.content.includes('Frozen'));} assert.equal(await proofCount(), 1n);
  const noteFile = await tools.authorizeAndExecute(call('research_read_file', 'core-note-file', {path: `source://notes/${page}`})); assert.equal(noteFile.is_error, false, noteFile.content); assert.ok(noteFile.content.includes('Frozen Core note')); assert.equal(await proofCount(), 1n); const repeated = await tools.authorizeAndExecute(structuredClone(search)); assert.equal(repeated.is_error, false, repeated.content); assert.equal(await proofCount(), 1n); await withDb(f.store, db => db.run(SQL['prepare_status/runtime_tests/mixed.rs'][1]!, [page])); const denied = await tools.authorizeAndExecute(search); assert.equal(denied.is_error, true); assert.equal(denied.content.includes('Frozen Core note'), false); await withDb(f.store, db => assert.equal(db.inTransaction, false)); assert.equal(await fs.readFile(path.join(f.store.manuscriptDirectory(), f.manuscript, 'source/main.tex'), 'utf8'), 'Frozen manuscript'); tools=null; await native.service.shutdown(); await f.store.sharedAgentConnection().shutdown();
});
