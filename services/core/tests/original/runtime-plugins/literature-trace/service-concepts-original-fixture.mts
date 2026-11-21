import {fixtureLifetime,ownFixtureDatabase,ownFixtureService} from './save-original-platform-node.mts';
import {closeFixtureDatabase} from '../../database-fixture-owner.mts';
import {requiredValue as requireFixtureValue} from "../../serde-value.mts";
import {join as joinFixturePath} from 'node:path';
import {testRepositoryRoot} from '../../../../src/runtime/test-repository.mts';
import {typedArrayRows as readArrayRows} from '../../sqlite-values.mts';
/** Complete original service/concepts/tests/fixture.rs, including canned frame and actual Core SQL/log/Note. */
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import type {TestContext} from 'node:test';
import type {ConceptDraft, ConceptPreparationV1} from '@research-assistant/workbench-backend-sdk/concepts';
import {CAPABILITY_ID} from '@research-assistant/workbench-backend-sdk/concepts';
import {CatalogOutputSerde} from '@research-assistant/workbench-backend-sdk/catalog';
import {encodeJsonValue, decodeJsonValue, type JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {Database} from '../../../../src/data-interface/database.mts';
import type {Connection} from '../../../../src/storage/connection.mts';
import {migrate} from '../../../../src/storage/testing-migrations.mts';
import {createPageWithPaperIn, loadDocumentValue, saveDocumentIn} from '../../../../src/notes/index.mts';
import {NoteDocumentSerde} from '../../../../src/notes/model.mts';
import {stageFor} from '../../../../src/runtime-plugins/native/package.mts';
import {NativeHost} from '../../../../src/runtime-plugins/native/transport.mts';
import {NativeProfile} from '../../../../src/runtime-plugins/native/profile.mts';
import {LiteratureTraceService} from '../../../../src/runtime-plugins/literature-trace/service.mts';
import {openDatabase} from '../../notes/document-save-fixture.mts';
import {literatureFixture, TempDir, readManifest, array, exists} from '../native/package-original-fixture.mts';
import {timeout} from './service-original-fixture.mts';
import {SQL, HOST} from './service-lifecycle-original-resources.mts';
import type {ServiceLifecyclePlatform} from './service-lifecycle-original-contract.mts';
import {platform} from './save-original-platform-node.mts';
const tasks: ServiceLifecyclePlatform = platform, PAGE = 'synthetic-concept-service-core-note';
export interface Snapshot {document: JsonValue; rows: Map<string, string[]>;}
export function draft(): ConceptDraft {return {id: null, preferredTerm: 'Synthetic concept', language: 'en', label: 'Synthetic concept', explanation: 'Synthetic lifecycle explanation', disambiguation: '', domain: '', tradition: '', period: '', expectedRevision: null, changeReason: null};}
export function request() {return {kind: 'save', draft: draft()} as const;}
function preparation(): ConceptPreparationV1 {
  const source = draft(); return {status: 'ready', plan: {kind: 'save', draft: source, details: {label: source.label, explanation: source.explanation, disambiguation: source.disambiguation, domain: source.domain, tradition: source.tradition, period: source.period, changeReason: null},
    term: {text: source.preferredTerm, normalizedText: 'synthetic concept', language: 'en', rejection: null}, rules: {provenanceKind: 'human_original', editorKind: 'human', initialRevision: 1n, termObjectKind: 'term', conceptObjectKind: 'concept', termReason: 'manual_create', conceptReason: 'manual_create', newExpectedRejection: null}}};
}
async function snapshot(db: Connection): Promise<Snapshot> {
  const rows = new Map<string, string[]>(); for (const [index, key] of ['terms', 'concepts', 'links', 'revisions', 'representations', 'records', 'jobs'].entries()) {const statement = await db.prepare(SQL.concepts[index]!); try {rows.set(key, (await readArrayRows(statement, [])).map(row => {assert.equal(typeof row[0], 'string'); return row[0] as string;}));} finally {await statement.finalize();}}
  return {document: decodeJsonValue(NoteDocumentSerde.encode(await loadDocumentValue(db, PAGE))), rows};
}
export class Fixture {
  private constructor(readonly data: TempDir, readonly db: Database, readonly service: LiteratureTraceService, readonly key: string, private readonly inputDirectory: string, private readonly executionDirectory: string) {}
  static async create(t: TestContext): Promise<Fixture> {
    const lifetime=fixtureLifetime(t);
    const output = Buffer.from(CatalogOutputSerde.encode({kind: 'researchConceptPreparation', outcome: preparation()})).toString(); assert.equal(output.includes("'"), false, 'fixed synthetic shell literal');
    const {root: package_, catalog} = await literatureFixture(t, Buffer.from(HOST.replace('__PREPARATION__', output))), root = path.join(package_.path, 'writing'), file = path.join(root, 'manifest.json'), manifest = await readManifest(file); array(manifest.provides).push({id: CAPABILITY_ID, version: 1n}); await fs.writeFile(file, encodeJsonValue(manifest));
    const source = joinFixturePath(testRepositoryRoot(), 'tests/fixtures/native-resources-v1/literature/'); for (const name of await fs.readdir(source)) if (path.extname(name) === '.sql') await fs.copyFile(path.join(source, name), path.join(root, 'data', name));
    const key = requireFixtureValue((await catalog.discover()).packages[0]).packageKey, data = lifetime.use(await TempDir.create()), sql = await openDatabase(path.join(data.path, 'store.sqlite3')); await migrate(sql); await sql.exec('BEGIN DEFERRED');
    try {await createPageWithPaperIn(sql, {title: 'Synthetic concept lifecycle Core Note', parentPageId: null, parentBlockPosition: null}, null, PAGE); const document = await loadDocumentValue(sql, PAGE);
      const changed = {...document, blocks: document.blocks.map((block, index) => index === 0 ? {...block, content: {kind: 'inline', items: [{type: 'text', text: 'Core Note survives cancelled concept caller and host shutdown', styles: []}]}} : block)};
      await saveDocumentIn(sql, {document: changed, expectedRevision: 0n, saveReason: 'manual'}); await sql.exec('COMMIT');} catch (cause) {await sql.exec('ROLLBACK'); throw cause;}
    const db = (await ownFixtureDatabase(lifetime,sql, path.join(data.path, 'data-log'))).share(), staged = await stageFor(catalog, key, NativeProfile.NoteTraceDecision); assert.ok(staged.inputDirectory); const input = staged.inputDirectory.path(), execution = staged.directory.path(), host = lifetime.use(NativeHost.spawnFor(staged, key, NativeProfile.NoteTraceDecision)); await timeout(host.initialize());
    const service = ownFixtureService(lifetime,catalog), slot = await service.hostMutex.acquire(); try {service.host = host;} finally {slot.release();} return new Fixture(data, db, service, key, input, execution);
  }
  async snapshot(): Promise<Snapshot> {const guard = await this.db.lock(); try {return snapshot(guard.raw);} finally {await guard.close();}}
  async assertCleaned(): Promise<void> {const guard = await this.service.hostMutex.acquire(); try {assert.equal(this.service.host, null);} finally {guard.release();} assert.equal(this.service.cleanupFailed.value, false); assert.equal(await exists(this.inputDirectory), false); assert.equal(await exists(this.executionDirectory), false);}
  async coldSnapshot(): Promise<Snapshot> {tasks.assertOperationsReleased(this.service); tasks.assertOperationsReleased(this.db); await this.db.shutdown(); await closeFixtureDatabase(this.db);
    const sql = await openDatabase(path.join(this.data.path, 'store.sqlite3')); await migrate(sql); await using reopened = await Database.open(sql, path.join(this.data.path, 'data-log')); const guard = await reopened.lock(); let state: Snapshot; try {state = await snapshot(guard.raw);} finally {await guard.close();} await reopened.shutdown(); await closeFixtureDatabase(reopened); return state;
  }
}
