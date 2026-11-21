import {fixtureLifetime,ownFixtureDatabase,ownFixtureService} from './save-original-platform-node.mts';
import {closeFixtureDatabase} from '../../database-fixture-owner.mts';
import {array as jsonArray} from '../../serde-value.mts';
import {ReferenceMetadataFieldSerde} from '@research-assistant/workbench-backend-sdk/reference-records';
import {writeShape} from '@research-assistant/workbench-backend-sdk/serde';
import {copyDto} from "../../serde-value.mts";
import {requiredValue as requireFixtureValue} from "../../serde-value.mts";
import {typedArrayRows as readArrayRows} from '../../sqlite-values.mts';
/** Complete original reference_records/tests/fixture.rs. Protocol replies alone are canned. */
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import type {TestContext} from 'node:test';
import {CatalogOutputSerde, type CatalogOutput} from '@research-assistant/workbench-backend-sdk/catalog';
import {ReferenceRecordDraftSerde, type ReferenceRecordDraft} from '@research-assistant/workbench-backend-sdk/reference-records';
import {RequestSerde} from '@research-assistant/workbench-backend-sdk/literature-trace-protocol';
import {decodeJsonValue, encodeJsonValue, type JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {Database} from '../../../../src/data-interface/database.mts';
import {migrate} from '../../../../src/storage/testing-migrations.mts';
import {openDatabase} from '../../notes/document-save-fixture.mts';
import {loadDocumentValue, saveDocumentIn} from '../../../../src/notes/index.mts';
import {NoteDocumentSerde} from '../../../../src/notes/model.mts';
import {LiteratureTraceService} from '../../../../src/runtime-plugins/literature-trace/service.mts';
import {stageFor} from '../../../../src/runtime-plugins/native/package.mts';
import {NativeHost} from '../../../../src/runtime-plugins/native/transport.mts';
import {NativeProfile} from '../../../../src/runtime-plugins/native/profile.mts';
import {Fixture as CoreFixture, PAGE} from '../general-knowledge-original/duplicate-fixture.mts';
import {literatureFixture, TempDir, readManifest, array, exists} from '../native/package-original-fixture.mts';
import {resourceDirectory} from './data-original-fixture.mts';
import {Gate} from './service-doi-original-gate.mts';
import {tasks as doiTasks, type DoiTasks} from './service-doi-original-fixture.mts';
import {locked, rows} from './service-nal-lifecycle-original-fixture.mts';
import {timeout} from './service-original-fixture.mts';
import {HOST, SQL} from './service-reference-original-resources.mts';
export interface Notify {notifyOne(): void; notified(): Promise<void>;}
export interface ReferenceTasks extends DoiTasks {readonly debugAssertions: boolean; notify(): Notify;}
export const tasks: ReferenceTasks = doiTasks;
export {locked, rows, timeout, encodeJsonValue, decodeJsonValue, ReferenceRecordDraftSerde};
export type Mode = 'held' | 'wrongDraft' | 'wrongKind' | 'rejected' | 'overflow';
const json = (value: JsonValue): string => Buffer.from(encodeJsonValue(value)).toString();
const draftJson = (draft: ReferenceRecordDraft): string => Buffer.from(ReferenceRecordDraftSerde.encode(draft)).toString();
export class Fixture {
  private constructor(readonly data: CoreFixture, readonly service: LiteratureTraceService, readonly key: string, readonly initialIdentity: readonly [string, string], readonly draft: ReferenceRecordDraft, private readonly observations: TempDir, private readonly gate: Gate, private readonly inputs: string, private readonly executable: string, private readonly sqlPath: string, readonly package_: TempDir) {}
  static async create(t: TestContext, mode: Mode): Promise<Fixture> {
    const lifetime=fixtureLifetime(t);
    const data = await CoreFixture.new(t), sqlPath = path.join(data.directory.path, 'duplicates.sqlite3'); await data.read(db => db.exec(SQL.fixture[0]!));
    let draft = ReferenceRecordDraftSerde.decode(encodeJsonValue({citingPaperId: 'survivor', sourceAnchorId: 'reference-service-anchor', rawText: ' Synthetic reference body ', fields: [{name: 'title', value: 'Synthetic cited title', sourceKind: 'human', confirmedByUser: true}], parseState: 'parsed', identityState: 'unverified', semanticState: 'unreviewed', changeReason: ' manual_reference_capture '}));
    if (mode === 'rejected') draft = {...draft, rawText: ' '};
    if (tasks.debugAssertions && mode === 'overflow') {
      const previous = {...structuredClone(draft), rawText: 'Preserved reference before overflow'};
      await data.read(async db => {await db.exec('BEGIN'); try {await db.run(SQL.fixture[1]!, [previous.rawText, json(writeShape({kind:'array',item:ReferenceMetadataFieldSerde.shape},previous.fields)), 9223372036854775807n]); await db.run(SQL.fixture[2]!, [9223372036854775807n, draftJson(previous)]); await db.exec('COMMIT');} catch (cause) {await db.exec('ROLLBACK'); throw cause;}}); draft = {...draft, id: 'reference-overflow-record', expectedRevision: 9223372036854775807n};
    }
    const echoed = mode === 'wrongDraft' ? {...structuredClone(draft), sourceAnchorId: 'wrong-echo'} : structuredClone(draft);
    const output: CatalogOutput = mode === 'wrongKind' ? {kind: 'mergeOperations', items: []} : mode === 'rejected' ? {kind: 'referenceRecordPreparation', outcome: {status: 'rejected', reason: 'invalidFields'}} : {kind: 'referenceRecordPreparation', outcome: {status: 'ready', plan: {fieldsJson: json(writeShape({kind:'array',item:ReferenceMetadataFieldSerde.shape},echoed.fields)), snapshotJson: draftJson(echoed), draft: echoed, rawText: 'Synthetic reference body', usageSummary: '', changeReason: 'manual_reference_capture'}}};
    const observations = lifetime.use(await TempDir.create()), gate = lifetime.use(Gate.create(observations.path, tasks.fifo)), encoded = Buffer.from(CatalogOutputSerde.encode(output)).toString(), directory = observations.path; assert.ok(!encoded.includes("'") && !directory.includes("'"));
    const script = HOST.replaceAll('__OBS__', directory).replaceAll('__OUTPUT__', encoded).replaceAll('__HOLD__', mode === 'held' ? 'yes' : 'no').replaceAll('__STOP__', mode === 'wrongDraft' || mode === 'wrongKind' ? 'yes' : 'no'), {root: package_, catalog} = await literatureFixture(t, Buffer.from(script)), root = path.join(package_.path, 'writing'), file = path.join(root, 'manifest.json'), manifest = await readManifest(file); array(manifest.provides).push({id: 'literature.reference-records', version: 1n}); await fs.writeFile(file, encodeJsonValue(manifest));
    for (const key of ['ids', 'record', 'anchor-belongs', 'matched-exists', 'insert', 'header', 'update', 'revision']) {const name = `reference-records-${key}.v1.sql`; await fs.copyFile(path.join(resourceDirectory(), name), path.join(root, 'data', name));}
    const key = requireFixtureValue((await catalog.discover()).packages[0]).packageKey, staged = await stageFor(catalog, key, NativeProfile.NoteTraceDecision); assert.ok(staged.inputDirectory); const inputs = staged.inputDirectory.path(), executable = staged.directory.path(), host = lifetime.use(NativeHost.spawnFor(staged, key, NativeProfile.NoteTraceDecision)); await timeout(host.initialize()); const initialIdentity = host.requestIdentity(); assert.ok(initialIdentity);
    const service = ownFixtureService(lifetime,catalog), slot = await service.hostMutex.acquire(); try {service.host = host;} finally {slot.release();} return new Fixture(data, service, key, initialIdentity, draft, observations, gate, inputs, executable, sqlPath, package_);
  }
  start() {const service = this.service, db = this.data.db, key = this.key, draft = structuredClone(this.draft); return tasks.spawn(() => service.referenceRecords(db, key, {kind: 'save', draft}));}
  entered() {return timeout(this.gate.entered());}
  release() {this.gate.release();}
  async steps(): Promise<string[]> {return (await fs.readFile(path.join(this.observations.path, 'calls'), 'utf8')).split(/\r?\n/).filter((line, i, lines) => i !== lines.length - 1 || line !== '');}
  async request() {return RequestSerde.decode(await fs.readFile(path.join(this.observations.path, 'request.json')));}
  async cleaned(): Promise<void> {const slot = await this.service.hostMutex.acquire(); try {assert.equal(this.service.host, null);} finally {slot.release();} assert.equal(this.service.cleanupFailed.value, false); assert.ok(!await exists(this.inputs) && !await exists(this.executable));}
  async cold() {tasks.assertOperationsReleased(this.service); tasks.assertOperationsReleased(this.data.db); await this.service.shutdown(); return this.data.reopen();}
  async coldFenced(): Promise<Snapshot> {
    tasks.assertOperationsReleased(this.service); tasks.assertOperationsReleased(this.data.db); await this.service.shutdown();
    // Preserve original fenced Drop: no raw access or successful shutdown through the fenced owner is claimed.
    await closeFixtureDatabase(this.data.db); const sql = await openDatabase(this.sqlPath); await migrate(sql); await using db = await Database.open(sql, path.join(path.dirname(this.sqlPath), 'data-log')); const state = await snapshot(db); await db.shutdown(); await closeFixtureDatabase(db); return state;
  }
}
export async function saveNote(database: Database): Promise<JsonValue> {
  return locked(database, async db => {await db.exec('BEGIN'); try {const query = await db.prepare(SQL.fixture[3]!); let expectedRevision: bigint; try {expectedRevision = (await readArrayRows(query, [PAGE]))[0]![0] as bigint;} finally {await query.finalize();} const document = copyDto(await loadDocumentValue(db, PAGE)); document.blocks[0]!.content = {kind: 'inline', items: [{type: 'text', text: 'Core Note saved while reference preparation waits', styles: []}]}; await saveDocumentIn(db, {document, expectedRevision, saveReason: 'manual'}); await db.exec('COMMIT');} catch (cause) {await db.exec('ROLLBACK'); throw cause;} return decodeJsonValue(NoteDocumentSerde.encode(await loadDocumentValue(db, PAGE)));});
}
export interface Snapshot {records: JsonValue[][]; revisions: JsonValue[][]; anchors: JsonValue[][]; note: JsonValue;}
export function snapshot(database: Database): Promise<Snapshot> {return locked(database, async db => {const read = async (index: number) => (await rows(db, SQL.snapshot[index]!)).map(row => {assert.equal(typeof row[0], 'string'); assert.ok(typeof row[0] === 'string'); return jsonArray(decodeJsonValue(Buffer.from(row[0])));}); return {records: await read(0), revisions: await read(1), anchors: await read(2), note: decodeJsonValue(NoteDocumentSerde.encode(await loadDocumentValue(db, PAGE)))};});}
