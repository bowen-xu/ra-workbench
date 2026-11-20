import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdir, writeFile} from 'node:fs/promises';
import path from 'node:path';
import {test} from 'node:test';
import {rows, files, protectedRows} from '../../src/app/literature-catalog-check/attachment-check/readback.mts';
import {jsonField, jsonText} from '../../src/notes/sql-values.mts';
import {array, object, text, integer} from '../../src/app/literature-catalog-check/duplicate-merge-check/values.mts';
import {fixture} from './attachment-pdf-execution-fixture.mts';

test('attachment CLI readback uses actual columns and retains INTEGER, REAL bits, text and null', async t => {
  const f = await fixture(t); f.db.configure('integerMode', 'mixed');
  assert.deepEqual(await rows(f.store, "select 9223372036854775807 as revision,cast(1 as real) as zoom,cast(-2.5 as real) as confidence,'\ufeff原文' as title,null as absent"),
    [{revision: 9223372036854775807n, zoom: '3ff0000000000000', confidence: 'c004000000000000', title: '\ufeff原文', absent: null}]);
  await assert.rejects(rows(f.store, "select x'01' as blob_value"), /unexpected synthetic attachment/u);
  assert.equal(f.db.integerMode, 'mixed');
  const guard = await f.store.connection(); try {assert.deepEqual(await guard.raw.get('select 1 as value'), {value: 1});} finally {await guard.close();}
});

test('attachment CLI verifies original object bytes and rejects changed bytes and malformed size readback', async t => {
  const f = await fixture(t), bytes = Buffer.from('Synthetic\0object bytes'), digest = createHash('sha256').update(bytes).digest('hex');
  const relative = path.join(digest.slice(0, 2), digest), absolute = path.join(f.store.contentDirectory(), relative);
  await mkdir(path.dirname(absolute), {recursive: true}); await writeFile(absolute, bytes);
  await f.db.run('insert into content_objects(sha256,relative_path,byte_size) values(?1,?2,?3)', [digest, relative, BigInt(bytes.length)]);
  assert.deepEqual(await files(f.store), [{sha256: digest, relativePath: relative, byteSize: BigInt(bytes.length), actualSha256: digest}]);
  await writeFile(absolute, Buffer.from('changed bytes'));
  await assert.rejects(files(f.store), /actual object bytes differ/u);
  await f.db.run("update content_objects set byte_size='invalid'"); await assert.rejects(files(f.store), /expected INTEGER/u);
  const guard = await f.store.connection(); try {assert.equal(guard.raw.inTransaction, false);} finally {await guard.close();}
});

test('optional JSON reads retain absence while required acceptance projections reject missing values', () => {
  for (const value of [undefined, null, [], 'text', 1n]) {assert.equal(jsonField(value, 'field'), undefined); assert.equal(jsonText(value, 'field'), undefined);}
  assert.equal(jsonField({field: null}, 'field'), null); assert.equal(jsonText({field: '原文'}, 'field'), '原文');
  assert.deepEqual(array([null, 9007199254740993n]), [null, 9007199254740993n]);
  assert.equal(integer(9007199254740993n), 9007199254740993n); assert.equal(text('原文'), '原文');
  for (const read of [array, object, text, integer]) assert.throws(() => read(undefined), /original .* missing/u);
  assert.throws(() => protectedRows({notePages: []}), /missing protected attachment projection/u);
  const source = {notePages: [{id: 'note'}], noteRevisions: [], noteLinks: [], noteBlocks: []};
  assert.deepEqual(protectedRows(source), source); assert.notEqual(protectedRows(source), source);
  const input = {notePages: [{id: 'note'}], noteRevisions: [], noteLinks: [], noteBlocks: []};
  const copy = protectedRows(input); assert.deepEqual(copy, input); assert.notEqual(copy, input);
  assert.throws(() => protectedRows({}), /missing protected attachment projection/u);
});
