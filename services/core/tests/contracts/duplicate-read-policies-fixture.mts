import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import path from 'node:path';
import type {TestContext} from 'node:test';
import sqlite3 from '@appthreat/sqlite3';
import {RuntimePluginCatalog} from '../../src/runtime-plugins/index.mts';
import {encodeJsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';

export const text = (value: string) => ({kind: 'text', value} as const);
/** Real accepted fixed resources plus synthetic in-memory SQLite for resource boundary checks. */
export async function fixture(t: TestContext) {
  const db = await sqlite3.open(':memory:');
  db.configure('integerMode', 'bigint');
  t.after(async () => {db.authorizer(null); if (db.inTransaction) await db.exec('ROLLBACK'); await db.close();});
  const key = 'c'.repeat(64), manifest = {id: 'source_fixture'}, catalog = new RuntimePluginCatalog(path.resolve('.tmp/unused-duplicate-catalog')), resources: string[] = [];
  Object.assign(catalog, {
    async resource(selected: string, name: string) {
      assert.equal(selected, key);
      resources.push(name);
      if (name === 'manifest.json') return {bytes: encodeJsonValue(manifest)};
      assert.match(name, /^data\/[a-z0-9._-]+\.sql$/u);
      return {bytes: await readFile(path.resolve('tests/fixtures/native-resources-v1/literature', name.slice(5)))};
    },
  });
  return {db, key, catalog, resources};
}
