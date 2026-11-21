import {fixtureLifetime,ownFixtureDatabase,ownFixtureService} from './save-original-platform-node.mts';
import {requiredValue as requireFixtureValue} from "../../serde-value.mts";
import {typedArrayRows as readArrayRows} from '../../sqlite-values.mts';
/** Complete original nal_bootstrap/tests/fixture.rs and nal_query/tests/fixture.rs.
 * Only the original finite canned Native replies are synthetic; SQL/log/Core retain their owners. */
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import type {TestContext} from 'node:test';
import {CatalogOutputSerde, type CatalogOutput} from '@research-assistant/workbench-backend-sdk/catalog';
import {CAPABILITY_ID as BOOTSTRAP_CAPABILITY, type BootstrapPreparationV1, type BootstrapProbePreparationV1} from '@research-assistant/workbench-backend-sdk/nal-bootstrap';
import {ContentSerde, savePlanEncode, storedRowDecode, type Content, type StoredRow} from '@research-assistant/workbench-backend-sdk/nal-query';
import {encodeJsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {Database} from '../../../../src/data-interface/database.mts';
import type {Connection} from '../../../../src/storage/connection.mts';
import {withSqlGuard} from '../../sqlite-guard.mts';
import {migrate} from '../../../../src/storage/testing-migrations.mts';
import {LiteratureTraceService} from '../../../../src/runtime-plugins/literature-trace/service.mts';
import {NativeHost} from '../../../../src/runtime-plugins/native/transport.mts';
import {NativeProfile} from '../../../../src/runtime-plugins/native/profile.mts';
import {stageFor} from '../../../../src/runtime-plugins/native/package.mts';
import {openDatabase} from '../../notes/document-save-fixture.mts';
import {literatureFixture, TempDir, readManifest, array, exists} from '../native/package-original-fixture.mts';
import {resourceDirectory} from './data-original-fixture.mts';
import {timeout} from './service-original-fixture.mts';
import {BOOTSTRAP_HOST, QUERY_HOST, SQL} from './service-nal-lifecycle-original-resources.mts';
import type {ServiceLifecyclePlatform} from './service-lifecycle-original-contract.mts';
import {platform} from './save-original-platform-node.mts';

/** Original Future polling, actual owned-operation release and mpsc only; no Core action or outcome is implemented by this bridge. */
export interface NalLifecyclePlatform extends ServiceLifecyclePlatform {
  pollPending<T>(pending: Promise<T>): Promise<boolean>;
}
export const tasks: NalLifecyclePlatform = platform;
export {Database, openDatabase, migrate, storedRowDecode, SQL};
export type {Connection};
export const WAIT = 8000;
export async function rows(db: Connection, sql: string): Promise<readonly (readonly unknown[])[]> {
  const statement = await db.prepare(sql);
  try {return (await readArrayRows(statement, []));} finally {await statement.finalize();}
}
export function locked<T>(db: Database, action: (raw: Connection) => T | Promise<T>): Promise<T> {
  return withSqlGuard(() => db.lock(), action);
}
export async function flags(db: Connection): Promise<readonly [bigint, bigint, bigint]> {
  const row = (await rows(db, SQL.bootstrap[1]!))[0]!;
  assert.equal(row.length, 3); return row as readonly [bigint, bigint, bigint];
}
export async function domainCounts(db: Connection): Promise<readonly bigint[]> {
  const result: bigint[] = [];
  for (const table of ['terms', 'concepts', 'research_object_revisions', 'semantic_representations', 'embedding_spaces', 'embedding_index_generations', 'embedding_records', 'embedding_outbox_jobs', 'nal_statements', 'nal_annotations', 'nal_relation_rules']) {
    const value = (await rows(db, `select count(*) from ${table}`))[0]![0]; assert.equal(typeof value, 'bigint'); assert.ok(typeof value === 'bigint'); result.push(value);
  }
  return result;
}
export async function storedRow(db: Connection): Promise<StoredRow> {
  const row = (await rows(db, SQL.query[0]!))[0]!;
  assert.equal(typeof row[0], 'bigint'); assert.equal(typeof row[1], 'string');
  assert.ok(row[2] === null || typeof row[2] === 'string');
  assert.ok(typeof row[0] === 'bigint' && typeof row[1] === 'string');
  return {revision: row[0], definitionsJson: row[1], cacheJson: row[2], legacyImported: row[3] !== 0n};
}
async function managed(t: TestContext, script: string, capability: string, resources: readonly string[], bootstrap: boolean) {
  const lifetime=fixtureLifetime(t);
  const {root: package_, catalog} = await literatureFixture(t, Buffer.from(script)), root = path.join(package_.path, 'writing'), file = path.join(root, 'manifest.json'), manifest = await readManifest(file);
  array(manifest.provides).push({id: capability, version: 1n}); await fs.writeFile(file, encodeJsonValue(manifest));
  for (const name of resources) await fs.copyFile(path.join(resourceDirectory(), name), path.join(root, 'data', name));
  const key = requireFixtureValue((await catalog.discover()).packages[0]).packageKey, data = lifetime.use(await TempDir.create()), sql = await openDatabase(path.join(data.path, 'store.sqlite3')); await migrate(sql);
  // Original fixture starts at revision 0; migration 0171's product default remains untouched.
  if (bootstrap) await sql.run(SQL.bootstrap[0]!);
  const db = await ownFixtureDatabase(lifetime,sql, path.join(data.path, 'data-log')), staged = await stageFor(catalog, key, NativeProfile.NoteTraceDecision); assert.ok(staged.inputDirectory);
  const inputDirectory = staged.inputDirectory.path(), executionDirectory = staged.directory.path(), executable = staged.executable, host = lifetime.use(NativeHost.spawnFor(staged, key, NativeProfile.NoteTraceDecision)); await timeout(host.initialize());
  const service = ownFixtureService(lifetime,catalog), slot = await service.hostMutex.acquire(); try {service.host = host;} finally {slot.release();}
  return {package_, data, db, service, key, inputDirectory, executionDirectory, executable};
}
type Managed = Awaited<ReturnType<typeof managed>>;
async function assertCleaned(f: Managed): Promise<void> {
  const slot = await f.service.hostMutex.acquire(); try {assert.equal(f.service.host, null);} finally {slot.release();}
  assert.equal(f.service.cleanupFailed.value, false);
  assert.equal(await exists(f.inputDirectory), false); assert.equal(await exists(f.executionDirectory), false); assert.equal(await exists(f.executable), false);
}
export class BootstrapFixture {
  private constructor(readonly owner: Managed) {}
  get db() {return this.owner.db;} get service() {return this.owner.service;} get key() {return this.owner.key;} get data() {return this.owner.data;}
  static twoPhases(t: TestContext) {return this.create(t, 'probes');}
  static wrongFirstOperation(t: TestContext) {return this.create(t, 'wrongOperation');}
  static impossibleCount(t: TestContext) {return this.create(t, 'impossibleCount');}
  private static async create(t: TestContext, first: 'probes' | 'wrongOperation' | 'impossibleCount'): Promise<BootstrapFixture> {
    const outcome: BootstrapPreparationV1 = {concepts: [], import: {kind: 'prepared', membership: null, tagged: null, collections: [], linkedPredicate: null, typePredicates: [], relatedFieldProbe: null, subfieldPredicate: null, linkedStatements: [], relationStatements: [], membershipStatements: [], assignmentStatements: []}, repair: {kind: 'prepared', relation: null, rewrites: []}, cleanup: {kind: 'skipped'}, finalProjection: {kind: 'prepared', rawState: {revision: 2n, concepts: [], statements: [], annotations: [], relationConceptIds: []}, rules: []}, terminal: null};
    const probe: BootstrapProbePreparationV1 = {concepts: [], termKeys: [], statementCount: first === 'impossibleCount' ? 18446744073709551615n : 0n, representationRenderVersion: 'concept-identity-v1', semanticNamespace: 'accepted_concepts', semanticSpace: {state: 'skipped'}, earliestUnavailable: null, terminal: null};
    const plan = Buffer.from(CatalogOutputSerde.encode({kind: 'nalBootstrapPlan', outcome})).toString(), probes = first === 'wrongOperation' ? plan : Buffer.from(CatalogOutputSerde.encode({kind: 'nalBootstrapProbes', outcome: probe})).toString();
    assert.ok(!probes.includes("'") && !plan.includes("'"), 'fixed synthetic shell literals');
    const resources = (await fs.readdir(resourceDirectory())).filter(name => name.startsWith('nal-bootstrap-') && name.endsWith('.v1.sql')).sort(); assert.equal(resources.length, 45, 'fixed bootstrap package resource footprint');
    return new BootstrapFixture(await managed(t, BOOTSTRAP_HOST.replace('__PROBES__', probes).replace('__PLAN__', plan), BOOTSTRAP_CAPABILITY, resources, true));
  }
  snapshot() {return locked(this.db, async db => [await flags(db), await domainCounts(db), db.totalChanges] as const);}
  assertCleaned() {return assertCleaned(this.owner);}
}
export function content(): Content {
  return ContentSerde.decode(encodeJsonValue({definitions: [{id: 'synthetic-query', name: 'Committed query', conditions: [{subject: {kind: 'variable', name: 'x'}, predicate: {kind: 'concept', id: 'synthetic-domain'}}], outputVariables: ['x']}], cache: {version: 0n, opaque: [false, null]}, legacyImported: true}));
}
export class QueryFixture {
  private constructor(readonly owner: Managed, readonly content: Content) {}
  get db() {return this.owner.db;} get service() {return this.owner.service;} get key() {return this.owner.key;} get data() {return this.owner.data;}
  static prepareSave(t: TestContext) {const value = content(); return this.create(t, {kind: 'nalQuerySavePlan', outcome: {status: 'planned', plan: savePlanEncode(value)}}, 'prepareNalQuerySave', value);}
  static wrongRead(t: TestContext) {return this.create(t, {kind: 'nalQueries', outcome: {status: 'success', row: {revision: 99n, definitionsJson: ' [] ', cacheJson: 'null', legacyImported: true}}}, 'readNalQueries', content());}
  private static async create(t: TestContext, reply: CatalogOutput, operation: string, value: Content): Promise<QueryFixture> {
    const output = Buffer.from(CatalogOutputSerde.encode(reply)).toString(); assert.equal(output.includes("'"), false, 'one synthetic shell literal');
    const owner = await managed(t, QUERY_HOST.replace('__OUTPUT__', output).replace('__OPERATION__', operation), 'literature.nal-query-collections', ['nal-query-read.v1.sql', 'nal-query-save.v1.sql'], false); return new QueryFixture(owner, value);
  }
  snapshot() {return locked(this.db, async db => [await storedRow(db), db.totalChanges] as const);}
  assertCleaned() {return assertCleaned(this.owner);}
}
