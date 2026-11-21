import {originalSql} from "../../sqlite-hooks.mts";
/** All six original context_metadata/tests.rs read/order/raw witness cases. */
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {rm, writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {openFixtureConnection} from '../../agent/sqlite-fixture-owner.mts';
import {ContextMetadataResources} from '../../../../src/runtime-plugins/context-metadata.mts';
import {Failure} from '../../../../src/ai/structured-resource-validation/flow.mts';
import {PaperMetadataError} from '../../../../src/agent/paper-metadata.mts';
import {PluginDataError} from '../../../../src/data-interface/plugin-resources.mts';
import {metadataPackage, metadataDatabase, rejected, json, object, failure} from './fixture.mts';
function metadataFailure(value: unknown, kind: PaperMetadataError['kind']): Failure<PaperMetadataError> {assert.ok(value instanceof Failure); assert.ok(value.error instanceof PaperMetadataError); assert.equal(value.error.kind, kind); return value;}
function dataCause(value: Failure<PaperMetadataError>): PluginDataError {assert.equal(value.cause.kind, 'sourceData'); assert.ok(value.cause.kind === 'sourceData'); return value.cause.error;}
test('captures_original_values_order_archived_visibility_without_writes', async () => {
  await using f = await metadataPackage(); const resources = await ContextMetadataResources.load(f.catalog, f.package), db = await metadataDatabase(); try {
    const changes = await db.totalChanges, captured = await resources.capture(db, 'paper'); assert.equal(resources.packageKey(), f.package.packageKey); assert.equal(captured.input.paperId, 'paper');
    assert.deepEqual(captured.input.base, {title:'题录 Ω',itemType:'article',abstract:null,year:2026n,container:null,volume:'',issue:null,pages:null,url:null,language:'zh',bibtexKey:'key'});
    assert.deepEqual(captured.input.creators, [['  机构','author'],['B Given ','editor']]); assert.deepEqual(captured.input.identifiers, [['doi','first'],['doi','second'],['url','url']]); assert.equal(await db.totalChanges, changes); assert.equal(db.inTransaction, false);
    await db.run("update bibliographic_items set archived_at='now'"); assert.deepEqual(await resources.capture(db, 'paper'), captured); await db.run('update bibliographic_items set issued_year=null'); assert.equal(object((await resources.capture(db, 'paper')).input.base).year, null);
    await db.run("update bibliographic_items set trashed_at='now'"); metadataFailure(await rejected(resources.capture(db, 'paper')), 'SourceUnavailable');
  } finally {await db.close();}
});
test('header_missing_sql_and_string_errors_keep_original_stage_and_safe_cause', async () => {
  await using f = await metadataPackage(); const resources = await ContextMetadataResources.load(f.catalog, f.package);
  for (const db of [await openFixtureConnection(':memory:'), await metadataDatabase()]) {try {assert.equal(dataCause(metadataFailure(await rejected(resources.capture(db, 'missing')), 'SourceUnavailable')).resourceId, 'literature.context-metadata.header');} finally {await db.close();}}
  const db = await metadataDatabase(); try {originalSql(db).createScalarFunction('json_object', -1, {}, () => 7n); await db.exec('drop table item_creators; drop table identifiers');
    const cause = dataCause(metadataFailure(await rejected(resources.capture(db, 'paper')), 'SourceUnavailable')); assert.equal(cause.resourceId, 'literature.context-metadata.header'); assert.equal(cause.packageKey, f.package.packageKey); assert.notEqual(cause.safeCause, '');
  } finally {await db.close();}
});
test('json_decode_precedes_both_related_reads_and_has_original_error_class', async () => {
  await using f = await metadataPackage(); const resources = await ContextMetadataResources.load(f.catalog, f.package), db = await metadataDatabase(); try {
    originalSql(db).createScalarFunction('json_object', -1, {}, () => 'not json'); await db.exec('drop table item_creators; drop table identifiers'); const error = metadataFailure(await rejected(resources.capture(db, 'paper')), 'Unavailable'); assert.equal(error.cause.kind, 'original');
  } finally {await db.close();}
});
test('related_row_failure_order_and_private_sql_message_remain_safe', async () => {
  await using f = await metadataPackage(); const resources = await ContextMetadataResources.load(f.catalog, f.package), db = await metadataDatabase(); try {
    await db.run("update creators set family_name=null where id='first'"); await db.exec('drop table identifiers'); assert.equal(dataCause(metadataFailure(await rejected(resources.capture(db, 'paper')), 'Unavailable')).resourceId, 'literature.context-metadata.creators');
    await db.run("update creators set family_name='' where id='first'"); const cause = dataCause(metadataFailure(await rejected(resources.capture(db, 'paper')), 'Unavailable')); assert.equal(cause.resourceId, 'literature.context-metadata.identifiers'); assert.notEqual(cause.sqliteCode, null);
    const wire = json(cause.toJSON()); assert.ok(!wire.includes('select kind')); assert.ok(!wire.includes('no such table'));
  } finally {await db.close();}
  const other = await metadataDatabase(); try {await other.run("update identifiers set display_value=null where id='1'"); assert.equal(dataCause(metadataFailure(await rejected(resources.capture(other, 'paper')), 'Unavailable')).resourceId, 'literature.context-metadata.identifiers');} finally {await other.close();}
});
test('raw_header_witness_invalidates_equal_json_and_related_input_changes', async () => {
  await using f = await metadataPackage(); const resources = await ContextMetadataResources.load(f.catalog, f.package), db = await metadataDatabase(); try {
    let raw = '{"title":"same"}'; originalSql(db).createScalarFunction('json_object', -1, {}, () => raw); const first = await resources.capture(db, 'paper'); raw = '{ "title": "same" }'; const second = await resources.capture(db, 'paper');
    assert.deepEqual(first.input, second.input); assert.notDeepEqual(first, second); await db.run("insert into item_creators values('paper','first','author',1)"); const duplicated = await resources.capture(db, 'paper');
    assert.equal(duplicated.input.creators.length, 3); assert.deepEqual(duplicated.input.creators.slice(0,2), [['  机构','author'],['  机构','author']]); assert.notDeepEqual(duplicated, second); await db.run("update identifiers set display_value='changed' where id='1'"); assert.notDeepEqual(await resources.capture(db, 'paper'), duplicated);
  } finally {await db.close();}
});
test('missing_or_changed_sql_never_becomes_an_empty_metadata_result', async () => {
  {await using f = await metadataPackage(); await rm(join(f.directory, 'data/context-metadata-identifiers.v1.sql')); await failure(ContextMetadataResources.load(f.catalog, f.package), 'runtime_plugin_resource_missing');}
  {await using f = await metadataPackage(); await writeFile(join(f.directory, 'data/context-metadata-header.v1.sql'), "select 'private replacement'"); await failure(ContextMetadataResources.load(f.catalog, f.package), 'runtime_plugin_resource_changed');
    const discovered = (await f.catalog.discover()).packages[0]; assert.ok(discovered); await failure(ContextMetadataResources.load(f.catalog, discovered), 'runtime_plugin_data_digest_mismatch');}
});
