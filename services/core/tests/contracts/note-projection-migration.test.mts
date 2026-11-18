import assert from 'node:assert/strict';
import {test} from 'node:test';
import sqlite3 from '@appthreat/sqlite3';
import {openNoteProjectionRuntime} from '../../src/notes/catalog/node-runtime.mts';
import {checkReady} from '../../src/notes/catalog/order-keys.mts';
import {projectionRuntimeFor} from '../../src/notes/catalog/text-projection.mts';
import {migrate} from '../../src/storage/testing-migrations.mts';
import {MIGRATIONS} from '../../src/storage/migrations.mts';

test('original migrations reuse the explicit runtime without relabeling archived keys', async () => {
  using runtime = await openNoteProjectionRuntime();
  const sql = await sqlite3.open(':memory:');
  try {
    await migrate(sql, runtime);
    assert.equal(projectionRuntimeFor(sql), runtime);
    const state = await sql.get('select collation_version,time_version from note_catalog_order_state where id=1');
    assert.equal(state?.collation_version, 'icu4x-2.3.1/zh-CN/kn-primary/v1');
    assert.notEqual(state?.collation_version, runtime.collation.collationVersion);
    const query = {category: 'all', view: 'all', limit: null, cursor: null, search: null, sort: null};
    await assert.rejects(checkReady(sql, query, false, runtime.collation.collationVersion), /note_catalog_order_version/u);
    const versions = await sql.all('select * from schema_migrations order by version');
    assert.deepEqual(versions.map(row => row.version), MIGRATIONS.map(migration => migration.version));
    const checksums = await sql.all('select version,sha256 from migration_checksums order by version');
    assert.deepEqual(checksums, MIGRATIONS.map(migration => ({version: migration.version, sha256: migration.sha256})));
    await migrate(sql);
    assert.deepEqual(await sql.all('select * from schema_migrations order by version'), versions);
    assert.deepEqual(await sql.all('select version,sha256 from migration_checksums order by version'), checksums);
    assert.deepEqual(await sql.get('select collation_version,time_version from note_catalog_order_state where id=1'), state);
  } finally {await sql.close();}
});
