import {fixtureLifetime,ownFixtureDatabase,ownFixtureService} from './save-original-platform-node.mts';
import {closeFixtureDatabase} from '../../database-fixture-owner.mts';
import {copyDto} from "../../serde-value.mts";
import {requiredValue as requireFixtureValue} from "../../serde-value.mts";
/** Complete original reading_units/tests/fixture.rs: one canned preparation; actual Core SQL/log and Note. */
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import type {TestContext} from 'node:test';
import {CAPABILITY_ID, type StructuredReadingUnitDraft, type ReadingUnitPreparationV1} from '@research-assistant/workbench-backend-sdk/reading-units';
import {CatalogOutputSerde} from '@research-assistant/workbench-backend-sdk/catalog';
import {decodeJsonValue, encodeJsonValue, type JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {Database} from '../../../../src/data-interface/database.mts';
import type {Connection} from '../../../../src/storage/connection.mts';
import {migrate} from '../../../../src/storage/testing-migrations.mts';
import {createPageWithPaperIn, loadDocumentValue, saveDocumentIn} from '../../../../src/notes/index.mts';
import {NoteDocumentSerde} from '../../../../src/notes/model.mts';
import {LiteratureTraceService} from '../../../../src/runtime-plugins/literature-trace/service.mts';
import {NativeHost} from '../../../../src/runtime-plugins/native/transport.mts';
import {NativeProfile} from '../../../../src/runtime-plugins/native/profile.mts';
import {stageFor} from '../../../../src/runtime-plugins/native/package.mts';
import {openDatabase} from '../../notes/document-save-fixture.mts';
import {literatureFixture, TempDir, readManifest, array, exists} from '../native/package-original-fixture.mts';
import {resourceDirectory} from './data-original-fixture.mts';
import {tasks, locked, rows, WAIT} from './service-nal-lifecycle-original-fixture.mts';
import {timeout} from './service-original-fixture.mts';
import {HOST, SQL} from './service-reading-unit-original-resources.mts';
export {tasks, locked, WAIT, timeout};
const PAGE = 'synthetic-reading-unit-service-core-note';
export interface Snapshot {document: JsonValue; rows: Map<string, string[]>;}
export function draft(): StructuredReadingUnitDraft {return {id: null, projectId: null, paperId: null, unitKind: 'other', title: 'Title', body: 'Body', epistemicRole: 'working_note', anchorId: null, evidenceStance: null, evidenceRationale: null, expectedRevision: null, changeReason: null};}
export function request() {return {kind: 'save', draft: draft()} as const;}
export function plan(source: StructuredReadingUnitDraft): ReadingUnitPreparationV1 {
  const title = source.title.trim(), body = source.body.trim(), evidenceStance = source.evidenceStance ?? 'context', evidenceRationale = (source.evidenceRationale ?? '').trim();
  const rules = {provenanceKind: 'human_original', objectKind: 'reading_unit', editorKind: 'human', changeReason: source.changeReason ?? 'manual_save', initialRevision: 1n, newExpectedRejection: source.id === null && source.expectedRevision !== null ? 'newExpectedRevision' as const : null};
  return {status: 'ready', plan: {kind: 'save', draft: source, title, body, evidenceStance, evidenceRationale, rules}};
}
function preparation(): ReadingUnitPreparationV1 {return plan(draft());}
async function snapshot(db: Connection): Promise<Snapshot> {
  const tableRows = new Map<string, string[]>(); for (const [index, key] of ['units', 'revisions', 'evidence'].entries()) {const values = await rows(db, SQL[index]!); tableRows.set(key, values.map(row => {assert.equal(typeof row[0], 'string'); return row[0] as string;}));}
  return {document: decodeJsonValue(NoteDocumentSerde.encode(await loadDocumentValue(db, PAGE))), rows: tableRows};
}
export class Fixture {
  private constructor(readonly package_: TempDir, private readonly data: TempDir, readonly db: Database, readonly service: LiteratureTraceService, readonly key: string, private readonly inputDirectory: string, private readonly executionDirectory: string) {}
  static async create(t: TestContext): Promise<Fixture> {
    const lifetime=fixtureLifetime(t);
    const output = Buffer.from(CatalogOutputSerde.encode({kind: 'readingUnitPreparation', outcome: preparation()})).toString(); assert.equal(output.includes("'"), false, 'fixed synthetic shell literal');
    const {root: package_, catalog} = await literatureFixture(t, Buffer.from(HOST.replace('__PREPARATION__', output))), root = path.join(package_.path, 'writing'), file = path.join(root, 'manifest.json'), manifest = await readManifest(file); array(manifest.provides).push({id: CAPABILITY_ID, version: 1n}); await fs.writeFile(file, encodeJsonValue(manifest));
    for (const name of await fs.readdir(resourceDirectory())) if (path.extname(name) === '.sql') await fs.copyFile(path.join(resourceDirectory(), name), path.join(root, 'data', name));
    const key = requireFixtureValue((await catalog.discover()).packages[0]).packageKey, data = lifetime.use(await TempDir.create()), sql = await openDatabase(path.join(data.path, 'store.sqlite3')); await migrate(sql); await sql.exec('BEGIN');
    try {await createPageWithPaperIn(sql, {title: 'Synthetic concept lifecycle Core Note', parentPageId: null, parentBlockPosition: null}, null, PAGE); const document = copyDto(await loadDocumentValue(sql, PAGE)); document.blocks[0]!.content = {kind: 'inline', items: [{type: 'text', text: 'Core Note survives cancelled concept caller and host shutdown', styles: []}]}; await saveDocumentIn(sql, {document, expectedRevision: 0n, saveReason: 'manual'}); await sql.exec('COMMIT');} catch (cause) {await sql.exec('ROLLBACK'); throw cause;}
    const db = await ownFixtureDatabase(lifetime,sql, path.join(data.path, 'data-log')), staged = await stageFor(catalog, key, NativeProfile.NoteTraceDecision); assert.ok(staged.inputDirectory); const input = staged.inputDirectory.path(), execution = staged.directory.path(), host = lifetime.use(NativeHost.spawnFor(staged, key, NativeProfile.NoteTraceDecision)); await timeout(host.initialize());
    const service = ownFixtureService(lifetime,catalog), slot = await service.hostMutex.acquire(); try {service.host = host;} finally {slot.release();} return new Fixture(package_, data, db, service, key, input, execution);
  }
  snapshot() {return locked(this.db, raw => snapshot(raw));}
  async assertCleaned(): Promise<void> {const slot = await this.service.hostMutex.acquire(); try {assert.equal(this.service.host, null);} finally {slot.release();} assert.equal(this.service.cleanupFailed.value, false); assert.equal(await exists(this.inputDirectory), false); assert.equal(await exists(this.executionDirectory), false);}
  async coldSnapshot(): Promise<Snapshot> {tasks.assertOperationsReleased(this.service); tasks.assertOperationsReleased(this.db); await this.service.shutdown(); await this.db.shutdown(); await closeFixtureDatabase(this.db); const sql = await openDatabase(path.join(this.data.path, 'store.sqlite3')); await migrate(sql); await using db = await Database.open(sql, path.join(this.data.path, 'data-log')); const state = await locked(db, raw => snapshot(raw)); await db.shutdown(); await closeFixtureDatabase(db); return state;}
}
