import {fixtureLifetime,ownFixtureDatabase,ownFixtureService} from './save-original-platform-node.mts';
import {closeFixtureDatabase} from '../../database-fixture-owner.mts';
import {requiredValue as requireFixtureValue} from "../../serde-value.mts";
/** Complete original reading_evidence/tests/fixture.rs over the original Core SQL/log owner. */
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import type {TestContext} from 'node:test';
import {encodeJsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import type {LegacyImportDraft, StartupImportDraft} from '../../../../src/structured-resources.mts';
import {Database} from '../../../../src/data-interface/database.mts';
import {LiteratureTraceService} from '../../../../src/runtime-plugins/literature-trace/service.mts';
import {NativeHost} from '../../../../src/runtime-plugins/native/transport.mts';
import {NativeProfile} from '../../../../src/runtime-plugins/native/profile.mts';
import {stageFor} from '../../../../src/runtime-plugins/native/package.mts';
import {CAPABILITY_ID} from '../../../../src/runtime-plugins/reading-evidence.mts';
import {openDatabase} from '../../notes/document-save-fixture.mts';
import {migrate} from '../../../../src/storage/testing-migrations.mts';
import {literatureFixture, TempDir, readManifest, array, exists} from '../native/package-original-fixture.mts';
import {RuntimePluginCatalog} from '../../../../src/runtime-plugins/index.mts';
import {resourceDirectory} from './data-original-fixture.mts';
import {tasks, locked, rows, WAIT} from './service-nal-lifecycle-original-fixture.mts';
import {timeout} from './service-original-fixture.mts';
import {HOST, SQL} from './service-reading-evidence-original-resources.mts';
export {fs, path, tasks, locked, rows, WAIT, timeout, SQL, RuntimePluginCatalog, LiteratureTraceService, TempDir, exists};
export async function package_(t: TestContext) {
  const {root, catalog} = await literatureFixture(t, Buffer.from(HOST)), directory = path.join(root.path, 'writing'), file = path.join(directory, 'manifest.json'), manifest = await readManifest(file);
  array(manifest.provides).push({id: CAPABILITY_ID, version: 1n}); await fs.writeFile(file, encodeJsonValue(manifest));
  for (const name of ['reading-evidence-snapshot-hash.v1.sql', 'reading-evidence-snapshot-rows.v1.sql']) await fs.copyFile(path.join(resourceDirectory(), name), path.join(directory, 'data', name));
  const key = requireFixtureValue((await catalog.discover()).packages[0]).packageKey; return {root, catalog, key};
}
export class Fixture {
  private constructor(readonly package_: TempDir, private readonly data: TempDir, readonly db: Database, readonly service: LiteratureTraceService, readonly key: string, private readonly input: string | null, private readonly execution: string | null) {}
  static async create(t: TestContext, provider: boolean): Promise<Fixture> {
    const lifetime=fixtureLifetime(t);
    const {root: packageRoot, catalog, key} = await package_(t); if (!provider) await fs.rm(path.join(packageRoot.path, 'writing'), {recursive: true});
    const data = lifetime.use(await TempDir.create()), sql = await openDatabase(path.join(data.path, 'store.sqlite3')); await migrate(sql); await sql.exec(SQL.fixture[0]!);
    const db = await ownFixtureDatabase(lifetime,sql, path.join(data.path, 'data-log')); let input: string | null = null, execution: string | null = null, host: NativeHost | undefined;
    if (provider) {const staged = await stageFor(catalog, key, NativeProfile.NoteTraceDecision); assert.ok(staged.inputDirectory); input = staged.inputDirectory.path(); execution = staged.directory.path(); host = lifetime.use(NativeHost.spawnFor(staged, key, NativeProfile.NoteTraceDecision)); await timeout(host.initialize());}
    const service = ownFixtureService(lifetime,catalog);
    if (host !== undefined) {const slot = await service.hostMutex.acquire(); try {service.host = host;} finally {slot.release();}}
    return new Fixture(packageRoot, data, db, service, key, input, execution);
  }
  static legacy(): LegacyImportDraft {return {requestId: 'synthetic-legacy', catalog: null, paperId: 'paper', presentation: null};}
  static startup(): StartupImportDraft {return {catalog: null, presentations: [], contexts: []};}
  imported() {return locked(this.db, async db => (await rows(db, SQL.fixture[1]!))[0]![0] as bigint);}
  body() {return locked(this.db, async db => (await rows(db, SQL.fixture[2]!))[0]![0] as string);}
  async assertNoCatalogRpc(): Promise<void> {if (this.input !== null) assert.equal(await fs.readFile(path.join(this.input, 'lifecycle.log'), 'utf8'), 'initialize\n');}
  async assertClosed(): Promise<void> {const slot = await this.service.hostMutex.acquire(); try {assert.equal(this.service.host, null);} finally {slot.release();} assert.equal(this.service.cleanupFailed.value, false); for (const file of [this.input, this.execution]) if (file !== null) assert.equal(await exists(file), false, `temporary host owner not cleaned: ${file}`);}
  async coldReopen(): Promise<readonly [bigint, string]> {
    const templates = await locked(this.db, db => templateVersions(db));
    tasks.assertOperationsReleased(this.service); tasks.assertOperationsReleased(this.db); await this.service.shutdown(); await this.db.shutdown(); await closeFixtureDatabase(this.db);
    const sql = await openDatabase(path.join(this.data.path, 'store.sqlite3')); await migrate(sql); await using db = await Database.open(sql, path.join(this.data.path, 'data-log'));
    const value = await locked(db, async raw => {assert.deepEqual(await templateVersions(raw), templates); const count = (await rows(raw, SQL.fixture[1]!))[0]![0] as bigint; return [count, (await rows(raw, SQL.fixture[3]!))[0]![0] as string] as const;}); await db.shutdown(); await closeFixtureDatabase(db); return value;
  }
}
async function templateVersions(db: Parameters<typeof rows>[0]) {return rows(db, SQL.fixture[4]!);}
