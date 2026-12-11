import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdir, mkdtemp, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test, type TestContext} from 'node:test';
import {RuntimePluginCatalog} from '../../src/runtime-plugins/index.mts';
import {loadPluginData} from '../../src/plugin-data/declaration.mts';
import {
  computePluginSelectionFingerprint,
  migratePluginData,
  persistVerifiedPluginSchemas,
  tryReadVerifiedPluginSchemas,
} from '../../src/plugin-data/migrations.mts';
import {PluginDataService} from '../../src/plugin-data/service.mts';
import {AppStore} from '../../src/storage/app-store.mts';
import {MIGRATIONS} from '../../src/storage/migrations.mts';
import {sources} from '../../src/app/core-sources.mts';
import {openNoteProjectionRuntime} from '../../src/notes/catalog/node-runtime.mts';
import {RuntimeEvents} from '../../src/runtime-events.mts';

function sha(text: string): string {
  return createHash('sha256').update(text).digest('hex');
}

async function writeSampleBundledPlugin(root: string, id: string, version = '1.0.0'): Promise<void> {
  const dir = join(root, id);
  await mkdir(join(dir, 'data'), {recursive: true});
  await mkdir(join(dir, 'backend'), {recursive: true});
  const migrationSql = `CREATE TABLE ${id}__items (id TEXT PRIMARY KEY, body TEXT NOT NULL);\n`;
  const listSql = `SELECT id, body FROM ${id}__items ORDER BY id`;
  const bundleJson = JSON.stringify({formatVersion: 1, statements: {list: listSql}}) + '\n';
  const backendScript = `#!/usr/bin/env node\nprocess.exit(0);\n`;
  await writeFile(join(dir, 'entry.js'), 'export function activate() {}\n');
  await writeFile(join(dir, 'data/0001-init.sql'), migrationSql);
  await writeFile(join(dir, 'data/statements.bundle.json'), bundleJson);
  await writeFile(join(dir, 'backend/main.mjs'), backendScript);
  await writeFile(join(dir, 'manifest.json'), JSON.stringify({
    apiVersion: 1,
    formatVersion: 3,
    id,
    version,
    displayName: id,
    description: 'Verification cache fixture plugin',
    uiRuntime: 'ra-web-v1',
    entry: 'entry.js',
    provides: [{id: `${id}.read`, version: 1}],
    consumes: {required: [], optional: []},
    dependencies: [],
    backend: {entry: 'backend/main.mjs', protocolVersion: 2},
    data: {
      migrations: [{version: 1, path: 'data/0001-init.sql', sha256: sha(migrationSql)}],
      statementsBundle: {path: 'data/statements.bundle.json', sha256: sha(bundleJson)},
      statements: [{id: 'list', access: 'read', sha256: sha(listSql), parameters: [], columns: [{dataType: 'text', nullable: false}, {dataType: 'text', nullable: false}]}],
      operations: [{name: 'list_items', capability: `${id}.read`, access: 'read'}],
    },
  }));
}

function appFor(dir: string) {
  return {
    identifier: 'com.bowenxu.research-assistant.dev',
    version: '0.8.2',
    isDebugBuild: true,
    usesDevelopmentData: true,
    appDataDirectory: () => join(dir, 'data'),
    appConfigurationDirectory: () => join(dir, 'config'),
    runtimeEvents: new RuntimeEvents(() => undefined),
  };
}

test('lazy loadPluginData defers reading statementsBundle and migrations until explicitly needed', async t => {
  const root = await mkdtemp(join(tmpdir(), 'ra-lazy-plugin-data-'));
  t.after(() => rm(root, {recursive: true, force: true}));
  const pkgRoot = join(root, 'plugins');
  await writeSampleBundledPlugin(pkgRoot, 'sample_alpha');
  const catalog = new RuntimePluginCatalog(pkgRoot);
  const discovered = (await catalog.discover()).packages;
  assert.equal(discovered.length, 1);
  const lazy = await loadPluginData(catalog, discovered[0]!, {lazyResources: true});
  assert.ok(lazy !== undefined);
  assert.equal(lazy.statements.size, 0, 'statements must stay unloaded on lazy startup discovery');
  assert.equal(lazy.migrations.length, 0, 'migration SQL bodies must stay unloaded until needed');
  assert.equal(lazy.declaredMigrations?.length, 1);

  const loadedStatements = await lazy.ensureStatements!();
  assert.equal(loadedStatements.size, 1);
  assert.equal(lazy.statements.size, 1);
  assert.ok(lazy.statements.has('list'));

  const loadedMigrations = await lazy.ensureMigrations!();
  assert.equal(loadedMigrations.length, 1);
  assert.equal(lazy.migrations.length, 1);
});

test('plugin_schema_verification_state caches ready schemas, hits on reopen, and invalidates on DDL, plugin changes, or corruption', async (t: TestContext) => {
  const root = await mkdtemp(join(tmpdir(), 'ra-schema-cache-'));
  t.after(() => rm(root, {recursive: true, force: true}));
  const pkgRoot = join(root, 'plugins');
  await writeSampleBundledPlugin(pkgRoot, 'sample_alpha', '1.0.0');
  const projection = await openNoteProjectionRuntime();
  t.after(() => projection.close());

  const openWith = async () => {
    const catalog = new RuntimePluginCatalog(pkgRoot);
    const service = new PluginDataService(catalog);
    const selected = await catalog.discoverSelection();
    const pluginData = (await Promise.all(selected.listing.packages.map(pkg => service.declaration(pkg.packageKey, pkg, {lazyResources: true}))))
      .filter((item): item is NonNullable<typeof item> => item !== undefined);
    const store = await AppStore.open(appFor(root), {
      ...sources(),
      noteProjectionRuntime: projection,
      pluginData,
      pluginDataSelectionComplete: selected.complete,
      pluginDataSelectionConflicts: [],
    });
    return {store, pluginData};
  };

  const coreVersion = MIGRATIONS.at(-1)!.version;
  // 1. First open: applies Core migration 1 + plugin migration 1, persists verification cache row.
  const first = await openWith();
  try {
    const status = first.store.pluginSchema('sample_alpha');
    assert.equal(status?.kind, 'ready');
    // Statements were never loaded during startup!
    assert.equal(first.pluginData[0]!.statements.size, 0);
    const conn = await first.store.connection();
    try {
      const row = await conn.raw.get('select core_schema_version, sqlite_schema_version, selection_fingerprint, statuses_json from plugin_schema_verification_state where id = 1');
      assert.ok(row !== undefined);
      assert.equal(Number(row.core_schema_version), coreVersion);
      assert.equal(String(row.selection_fingerprint), computePluginSelectionFingerprint(first.pluginData, coreVersion));
      const cached = await tryReadVerifiedPluginSchemas(conn.raw, first.pluginData, {coreSchemaVersion: coreVersion, selectionComplete: true});
      assert.ok(cached !== undefined);
      assert.equal(cached.get('sample_alpha')?.kind, 'ready');
    } finally {await conn.close();}
  } finally {
    await first.store.sharedAgentConnection().close();
    await first.store.releaseDataEnvironment();
  }

  // 2. Cold reopen with unchanged plugins: hits cache without reading migrations or statements.
  const second = await openWith();
  try {
    assert.equal(second.store.pluginSchema('sample_alpha')?.kind, 'ready');
    assert.equal(second.pluginData[0]!.migrations.length, 0, 'warm reopen hitting cache must not read migration SQL files');
    assert.equal(second.pluginData[0]!.statements.size, 0, 'warm reopen must not read statementsBundle');

    // 3. External DDL change increments PRAGMA schema_version and invalidates cache.
    const conn = await second.store.connection();
    try {
      await conn.raw.exec('CREATE TABLE external_ddl_probe (id INTEGER PRIMARY KEY)');
      const afterDdl = await tryReadVerifiedPluginSchemas(conn.raw, second.pluginData, {coreSchemaVersion: coreVersion, selectionComplete: true});
      assert.equal(afterDdl, undefined, 'external DDL must invalidate verification cache via PRAGMA schema_version');

      // Re-verify and re-persist cleanly.
      const recomputed = await migratePluginData(conn.raw, second.pluginData);
      await persistVerifiedPluginSchemas(conn.raw, second.pluginData, recomputed, {coreSchemaVersion: coreVersion, selectionComplete: true});
      const hitAgain = await tryReadVerifiedPluginSchemas(conn.raw, second.pluginData, {coreSchemaVersion: coreVersion, selectionComplete: true});
      assert.ok(hitAgain !== undefined);

      // 4. Corrupt statuses_json safely falls back to cache miss.
      await conn.raw.run("update plugin_schema_verification_state set statuses_json = '{broken' where id = 1");
      const afterCorrupt = await tryReadVerifiedPluginSchemas(conn.raw, second.pluginData, {coreSchemaVersion: coreVersion, selectionComplete: true});
      assert.equal(afterCorrupt, undefined, 'corrupt statuses_json must fall back safely');
    } finally {await conn.close();}
  } finally {
    await second.store.sharedAgentConnection().close();
    await second.store.releaseDataEnvironment();
  }

  // 5. Adding a second plugin invalidates fingerprint and migrates the new plugin cleanly.
  await writeSampleBundledPlugin(pkgRoot, 'sample_beta', '1.0.0');
  const third = await openWith();
  try {
    assert.equal(third.store.pluginSchema('sample_alpha')?.kind, 'ready');
    assert.equal(third.store.pluginSchema('sample_beta')?.kind, 'ready');
    const conn = await third.store.connection();
    try {
      const row = await conn.raw.get('select selection_fingerprint from plugin_schema_verification_state where id = 1');
      assert.equal(String(row?.selection_fingerprint), computePluginSelectionFingerprint(third.pluginData, coreVersion));
    } finally {await conn.close();}
  } finally {
    await third.store.sharedAgentConnection().close();
    await third.store.releaseDataEnvironment();
  }
});
