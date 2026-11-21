import {copyDto} from '../../serde-value.mts';
/** Complete original data/tests.rs fixture and all11 immutable-grant cases. */
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdir, writeFile, symlink} from 'node:fs/promises';
import {join} from 'node:path';
import type {DataResourceGrant} from '@research-assistant/workbench-backend-sdk/data';
import {AcceptedDataResource} from '../../../../src/runtime-plugins/data.mts';
import type {RuntimePluginPackage} from '../../../../src/runtime-plugins/index.mts';
import {json, object} from '../../ai/provider-original/fixture.mts';
import {TempDir, RuntimePluginCatalog, RuntimePluginError, manifest, failure} from './fixture.mts';
const OWNER = 'writing_projects', RESOURCE = 'sql/registered.sql', SQL = Buffer.from('select private_synthetic_value from synthetic_table where id=?1');
class Fixture implements AsyncDisposable {
  private constructor(readonly root: TempDir, readonly directory: string, readonly catalog: RuntimePluginCatalog, readonly package_: RuntimePluginPackage) {}
  static async new(bytes: Uint8Array): Promise<Fixture> {
    const root = await TempDir.new(), directory = join(root.path, 'writing'); await mkdir(join(directory, 'sql'), {recursive: true}); await writeFile(join(directory, 'index.js'), 'export {};'); await writeFile(join(directory, RESOURCE), bytes);
    await manifest(directory, {id: OWNER, entry: 'index.js', styles: []}); const catalog = new RuntimePluginCatalog(root.path), package_ = (await catalog.discover()).packages[0]; assert.ok(package_); return new Fixture(root, directory, catalog, package_);
  }
  load(grant: DataResourceGrant) {return AcceptedDataResource.load(this.catalog, this.package_, OWNER, RESOURCE, grant);}
  async [Symbol.asyncDispose](): Promise<void> {await this.root[Symbol.asyncDispose]();}
}
function grant(bytes: Uint8Array): DataResourceGrant {return {id: 'writing.registered', version: 1, sha256: createHash('sha256').update(bytes).digest('hex'), access: 'read', parameters: [{dataType: 'text', nullable: false}], columns: [{dataType: 'integer', nullable: false}]};}
function assertError(error: RuntimePluginError, code: string, key: string, resource: string): void {
  assert.equal(error.code, code); assert.equal(error.packageKey, key); assert.equal(error.resourcePath, resource); const wire = json(error.toJSON());
  assert.ok(!wire.includes('private_synthetic_value')); assert.ok(!wire.includes('synthetic_table')); assert.ok(!error.toString().includes('select '));
}
test('accepts_fixed_package_bytes_and_retains_an_immutable_clone', async () => {
  await using f = await Fixture.new(SQL); const expected = grant(SQL), accepted = await f.load(structuredClone(expected)), cloned = accepted.clone(); await writeFile(join(f.directory, RESOURCE), 'changed');
  assert.deepEqual(accepted.grant(), expected); assert.deepEqual(cloned.grant(), expected); assert.deepEqual(Buffer.from(accepted.sql()), SQL); assert.deepEqual(Buffer.from(cloned.sql()), SQL);
  assert.equal(accepted.ownerId(), OWNER); assert.equal(accepted.packageKey(), f.package_.packageKey); assertError(await failure(f.load(expected)), 'runtime_plugin_resource_changed', f.package_.packageKey, RESOURCE);
});
test('rejects_invalid_core_grants_before_reading_the_catalog', async () => {
  await using f = await Fixture.new(SQL); const catalog = new RuntimePluginCatalog(null);
  for (const invalid of [{...grant(SQL), version: 0}, {...grant(SQL), id: 'invalid/resource'}, {...grant(SQL), sha256: 'not-a-hash'}, {...grant(SQL), columns: []}]) assertError(await failure(AcceptedDataResource.load(catalog, f.package_, OWNER, RESOURCE, invalid)), 'runtime_plugin_data_grant_invalid', f.package_.packageKey, RESOURCE);
});
test('rejects_a_foreign_owner_even_when_the_digest_matches', async () => {
  await using f = await Fixture.new(SQL); assertError(await failure(AcceptedDataResource.load(f.catalog, f.package_, 'literature_library', RESOURCE, grant(SQL))), 'runtime_plugin_data_owner_mismatch', f.package_.packageKey, RESOURCE);
});
test('rejects_a_forged_package_manifest_and_a_changed_manifest_file', async () => {
  await using f = await Fixture.new(SQL); const forged = copyDto(f.package_); forged.manifest = {...object(forged.manifest), version: 'forged-version'};
  assertError(await failure(AcceptedDataResource.load(f.catalog, forged, OWNER, RESOURCE, grant(SQL))), 'runtime_plugin_data_manifest_mismatch', f.package_.packageKey, RESOURCE);
  await writeFile(join(f.directory, 'manifest.json'), '{changed}'); assertError(await failure(f.load(grant(SQL))), 'runtime_plugin_resource_changed', f.package_.packageKey, 'manifest.json');
});
test('rejects_a_package_not_discovered_by_the_supplied_catalog', async () => {
  await using f = await Fixture.new(SQL); await using foreign = await Fixture.new(Buffer.from('select a_different_value'));
  assertError(await failure(AcceptedDataResource.load(foreign.catalog, f.package_, OWNER, RESOURCE, grant(SQL))), 'runtime_plugin_package_unknown', f.package_.packageKey, 'manifest.json');
});
test('identical_discovered_content_keeps_the_catalogs_existing_root_independence', async () => {
  await using first = await Fixture.new(SQL); await using second = await Fixture.new(SQL); assert.equal(first.package_.packageKey, second.package_.packageKey);
  assert.deepEqual(Buffer.from((await AcceptedDataResource.load(second.catalog, first.package_, OWNER, RESOURCE, grant(SQL))).sql()), SQL);
});
test('rejects_a_grant_for_other_bytes_without_exposing_the_sql', async () => {
  await using f = await Fixture.new(SQL); assertError(await failure(f.load({...grant(SQL), sha256: '0'.repeat(64)})), 'runtime_plugin_data_digest_mismatch', f.package_.packageKey, RESOURCE);
});
test('resource_paths_retain_the_catalogs_canonical_relative_path_policy', async () => {
  await using f = await Fixture.new(SQL); for (const path of ['../registered.sql','/registered.sql','sql//registered.sql']) assertError(await failure(AcceptedDataResource.load(f.catalog, f.package_, OWNER, path, grant(SQL))), 'runtime_plugin_path_invalid', f.package_.packageKey, path);
});
test('rejects_non_utf8_empty_whitespace_and_nul_even_with_matching_grants', async () => {
  for (const bytes of [Buffer.alloc(0), Buffer.from(' \r\n\t'), Buffer.from('select \0 secret'), Buffer.from([0xff])]) {await using f = await Fixture.new(bytes); assertError(await failure(f.load(grant(bytes))), 'runtime_plugin_data_sql_invalid', f.package_.packageKey, RESOURCE);}
});
test('accepts_text_without_parsing_or_executing_sql', async () => {
  const bytes = Buffer.from('not valid sql syntax, accepted as the granted resource bytes'); await using f = await Fixture.new(bytes); assert.deepEqual(Buffer.from((await f.load(grant(bytes))).sql()), bytes);
});
test('a_resource_symlink_cannot_replace_the_discovered_regular_file', {skip: process.platform === 'win32'}, async () => {
  await using f = await Fixture.new(SQL); await using outside = await TempDir.new(); const path = join(outside.path, 'external.sql'); await writeFile(path, SQL);
  const {rm} = await import('node:fs/promises'); await rm(join(f.directory, RESOURCE)); await symlink(path, join(f.directory, RESOURCE)); assertError(await failure(f.load(grant(SQL))), 'runtime_plugin_resource_unsupported', f.package_.packageKey, RESOURCE);
});
