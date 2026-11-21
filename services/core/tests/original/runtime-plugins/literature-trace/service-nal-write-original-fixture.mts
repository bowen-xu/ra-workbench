import {fixtureLifetime,ownFixtureDatabase,ownFixtureService} from './save-original-platform-node.mts';
import {closeFixtureDatabase} from '../../database-fixture-owner.mts';
import {sqlInteger} from '../../sqlite-values.mts';
import {copyDto} from "../../serde-value.mts";
import {requiredValue as requireFixtureValue} from "../../serde-value.mts";
import {typedArrayRows as readArrayRows} from '../../sqlite-values.mts';
/** Full original nal_annotation/tests/fixture.rs and nal_mutation/tests/fixture.rs bodies. */
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import type {TestContext} from 'node:test';
import {CatalogOutputSerde, type CatalogOutput} from '@research-assistant/workbench-backend-sdk/catalog';
import type {NalAnnotation, NalAnnotationRequest} from '@research-assistant/workbench-backend-sdk/nal-annotation';
import type {NalMutation} from '@research-assistant/workbench-backend-sdk/nal-mutation';
import type {BootstrapPreparationV1} from '@research-assistant/workbench-backend-sdk/nal-bootstrap';
import {decodeJsonValue, encodeJsonValue, type JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {NoteDocumentSerde} from '../../../../src/notes/model.mts';
import {createPageWithPaperIn, loadDocumentValue, saveDocumentIn} from '../../../../src/notes/index.mts';
import {LiteratureTraceService} from '../../../../src/runtime-plugins/literature-trace/service.mts';
import {stageFor} from '../../../../src/runtime-plugins/native/package.mts';
import {NativeHost} from '../../../../src/runtime-plugins/native/transport.mts';
import {NativeProfile} from '../../../../src/runtime-plugins/native/profile.mts';
import {literatureFixture, TempDir, readManifest, array, exists} from '../native/package-original-fixture.mts';
import {resourceDirectory} from './data-original-fixture.mts';
import {Database, openDatabase, migrate, locked, rows, WAIT} from './service-nal-lifecycle-original-fixture.mts';
import {tasks, type Notify} from './service-reference-original-fixture.mts';
import {timeout} from './service-original-fixture.mts';
import {RESOURCES} from './service-nal-write-original-resources.mts';
export {Database, openDatabase, migrate, locked, rows, WAIT, tasks, timeout, encodeJsonValue, decodeJsonValue, RESOURCES};
export type {Notify};
export const ANNOTATION_PAGE = 'synthetic-existing-note', MUTATION_PAGE = 'synthetic-mutation-core-note';
const TARGET = 'synthetic-existing-statement', ANNOTATION = 'synthetic-existing-annotation', SUBJECT = '{"kind":"concept","id":"synthetic-subject"}', PREDICATE = '{"kind":"concept","id":"synthetic-predicate"}', BODY = 'Synthetic preserved mutation service Core body', ABSENT = 'synthetic-private-absent-annotation';
export function request(): NalAnnotationRequest {return {targetKind: 'statement', targetId: TARGET, title: 'Existing lifecycle note'};}
export function annotation(): NalAnnotation {return {id: ANNOTATION, targetKind: 'statement', targetId: TARGET, notePageId: ANNOTATION_PAGE};}
export function mutation(): NalMutation {return {kind: 'unlink_annotation', id: ABSENT};}
function annotationBootstrap(): BootstrapPreparationV1 {
  return {concepts: [], import: {kind: 'prepared', membership: null, tagged: null, collections: [], linkedPredicate: null, typePredicates: [], relatedFieldProbe: null, subfieldPredicate: null, linkedStatements: [], relationStatements: [], membershipStatements: [], assignmentStatements: []}, repair: {kind: 'prepared', relation: null, rewrites: []}, cleanup: {kind: 'skipped'}, finalProjection: {kind: 'prepared', rawState: {revision: 2n, concepts: [], statements: [{id: TARGET, subjectJson: SUBJECT, predicateJson: PREDICATE, origin: 'human'}], annotations: [annotation()], relationConceptIds: []}, rules: []}, terminal: null};
}
function mutationBootstrap(): BootstrapPreparationV1 {
  return {concepts: [], import: {kind: 'prepared', membership: null, tagged: null, collections: [], linkedPredicate: null, typePredicates: [], relatedFieldProbe: null, subfieldPredicate: null, linkedStatements: [], relationStatements: [], membershipStatements: [], assignmentStatements: []}, repair: {kind: 'prepared', relation: null, rewrites: []}, cleanup: {kind: 'skipped'}, finalProjection: {kind: 'prepared', rawState: {revision: 2n, concepts: [], statements: [], annotations: [], relationConceptIds: []}, rules: []}, terminal: null};
}
async function managed(t: TestContext, script: string, annotationMode: boolean) {
  const lifetime=fixtureLifetime(t);
  const {root: package_, catalog} = await literatureFixture(t, Buffer.from(script)), root = path.join(package_.path, 'writing'), file = path.join(root, 'manifest.json'), manifest = await readManifest(file);
  array(manifest.provides).push({id: annotationMode ? 'literature.nal-annotation' : 'literature.nal-mutation', version: 1n}); await fs.writeFile(file, encodeJsonValue(manifest));
  const prefixes = annotationMode ? ['nal-bootstrap-', 'nal-annotation-'] : ['nal-bootstrap-', 'nal-annotation-', 'nal-mutation-'], resources = (await fs.readdir(resourceDirectory())).filter(name => prefixes.some(prefix => name.startsWith(prefix)) && name.endsWith('.v1.sql')).sort();
  assert.equal(resources.length, annotationMode ? 48 : 57, annotationMode ? '45 startup and three annotation resources' : '45 startup + 3 annotation + 9 mutation resources');
  for (const name of resources) await fs.copyFile(path.join(resourceDirectory(), name), path.join(root, 'data', name));
  const key = requireFixtureValue((await catalog.discover()).packages[0]).packageKey, data = lifetime.use(await TempDir.create()), sql = await openDatabase(path.join(data.path, 'store.sqlite3')); await migrate(sql); await sql.exec('BEGIN');
  try {
    const page = await createPageWithPaperIn(sql, {title: annotationMode ? 'Existing lifecycle note' : 'Synthetic mutation lifecycle note', parentPageId: null, parentBlockPosition: null}, null, annotationMode ? ANNOTATION_PAGE : MUTATION_PAGE);
    if (annotationMode) {assert.equal(page, ANNOTATION_PAGE); await sql.run(RESOURCES.nal_annotation.sql[0], [TARGET, SUBJECT, PREDICATE]); await sql.run(RESOURCES.nal_annotation.sql[1], [ANNOTATION, TARGET, ANNOTATION_PAGE]); await sql.run(RESOURCES.nal_annotation.sql[2]);}
    else {const document = copyDto(await loadDocumentValue(sql, MUTATION_PAGE)); document.blocks[0]!.content = {kind: 'inline', items: [{type: 'text', text: BODY, styles: []}]}; await saveDocumentIn(sql, {document, expectedRevision: 0n, saveReason: 'manual'}); await sql.run(RESOURCES.nal_mutation.sql[0]);}
    await sql.exec('COMMIT');
  } catch (cause) {await sql.exec('ROLLBACK'); throw cause;}
  const db = await ownFixtureDatabase(lifetime,sql, path.join(data.path, 'data-log')), staged = await stageFor(catalog, key, NativeProfile.NoteTraceDecision); assert.ok(staged.inputDirectory);
  const inputDirectory = staged.inputDirectory.path(), executionDirectory = staged.directory.path(), executable = staged.executable, host = lifetime.use(NativeHost.spawnFor(staged, key, NativeProfile.NoteTraceDecision)); await timeout(host.initialize()); const initialIdentity = host.requestIdentity(); assert.ok(initialIdentity);
  const service = ownFixtureService(lifetime,catalog), slot = await service.hostMutex.acquire(); try {service.host = host;} finally {slot.release();}
  return {package_, data, db, service, key, inputDirectory, executionDirectory, executable, initialIdentity};
}
type Managed = Awaited<ReturnType<typeof managed>>;
async function cleaned(f: Managed, executable: boolean): Promise<void> {const slot = await f.service.hostMutex.acquire(); try {assert.equal(f.service.host, null);} finally {slot.release();} assert.equal(f.service.cleanupFailed.value, false); assert.equal(await exists(f.inputDirectory), false); assert.equal(await exists(f.executionDirectory), false); if (executable) assert.equal(await exists(f.executable), false);}
export class AnnotationFixture {
  private constructor(readonly owner: Managed) {}
  get db() {return this.owner.db;} get service() {return this.owner.service;} get key() {return this.owner.key;} get data() {return this.owner.data;} get inputDirectory() {return this.owner.inputDirectory;}
  static invalid(t: TestContext) {return this.create(t, 'invalid');} static wrongThirdOperation(t: TestContext) {return this.create(t, 'wrongThirdOperation');} static existing(t: TestContext) {return this.create(t, 'existing');}
  private static async create(t: TestContext, reply: 'invalid' | 'wrongThirdOperation' | 'existing') {
    const bootstrap = annotationBootstrap(), preparation: CatalogOutput = reply === 'wrongThirdOperation' ? {kind: 'nalBootstrapPlan', outcome: bootstrap} : {kind: 'nalAnnotationPreparation', outcome: {bootstrap, decision: {kind: 'existing', annotation: annotation()}}}, validation: CatalogOutput = {kind: 'nalAnnotationValidation', outcome: {kind: reply === 'invalid' ? 'invalidRequest' : 'valid'}}, probes: CatalogOutput = {kind: 'nalBootstrapProbes', outcome: {concepts: [], termKeys: [], statementCount: 0n, representationRenderVersion: 'concept-identity-v1', semanticNamespace: 'accepted_concepts', semanticSpace: {state: 'skipped'}, earliestUnavailable: null, terminal: null}};
    let script = RESOURCES.nal_annotation.host.replaceAll('__INVALID__', reply === 'invalid' ? 'yes' : 'no');
    for (const [marker, output] of [['__VALIDATION__', validation], ['__PROBES__', probes], ['__PREPARATION__', preparation]] as const) {const encoded = Buffer.from(CatalogOutputSerde.encode(output)).toString(); assert.equal(encoded.includes("'"), false, 'fixed synthetic shell literals'); script = script.replaceAll(marker, encoded);}
    return new AnnotationFixture(await managed(t, script, true));
  }
  snapshot() {return locked(this.db, annotationSnapshot);} assertCleaned() {return cleaned(this.owner, true);}
}
export interface AnnotationSnapshot {flags: readonly unknown[]; notes: readonly (readonly unknown[])[]; annotations: readonly (readonly unknown[])[]; totalChanges: bigint;}
export async function annotationSnapshot(db: import('../../../../src/storage/connection.mts').Connection): Promise<AnnotationSnapshot> {return {flags: (await rows(db, RESOURCES.nal_annotation.sql[3]))[0]!, notes: await queryRows(db, RESOURCES.nal_annotation.sql[4], [ANNOTATION_PAGE]), annotations: await rows(db, RESOURCES.nal_annotation.sql[5]), totalChanges: sqlInteger(db.totalChanges)};}
async function queryRows(db: import('../../../../src/storage/connection.mts').Connection, sql: string, bindings: readonly unknown[]) {const statement = await db.prepare(sql); try {return (await readArrayRows(statement, bindings));} finally {await statement.finalize();}}
export class MutationFixture {
  private constructor(readonly owner: Managed) {}
  get db() {return this.owner.db;} get service() {return this.owner.service;} get key() {return this.owner.key;} get data() {return this.owner.data;} get initialIdentity() {return this.owner.initialIdentity;}
  static new(t: TestContext, wrongSecond: boolean) {return this.withMode(t, wrongSecond, false);} static stoppedBeforeProbe(t: TestContext) {return this.withMode(t, false, true);}
  private static async withMode(t: TestContext, wrongSecond: boolean, stopBeforeProbe: boolean) {
    const bootstrap = mutationBootstrap(), preparation: CatalogOutput = wrongSecond ? {kind: 'nalBootstrapPlan', outcome: bootstrap} : {kind: 'nalMutationPreparation', outcome: {bootstrap, decision: {kind: 'prepared', mutation: {kind: 'unlinkAnnotation', id: ABSENT}}, ruleProjection: []}}, probes: CatalogOutput = {kind: 'nalBootstrapProbes', outcome: {concepts: [], termKeys: [], statementCount: 0n, representationRenderVersion: 'concept-identity-v1', semanticNamespace: 'accepted_concepts', semanticSpace: {state: 'skipped'}, earliestUnavailable: null, terminal: null}};
    let script = RESOURCES.nal_mutation.host.replaceAll('__WRONG__', wrongSecond ? 'yes' : 'no').replaceAll('__STOP_BEFORE_PROBE__', stopBeforeProbe ? 'yes' : 'no');
    for (const [marker, output] of [['__PROBES__', probes], ['__PREPARATION__', preparation]] as const) {const encoded = Buffer.from(CatalogOutputSerde.encode(output)).toString(); assert.equal(encoded.includes("'"), false, 'fixed synthetic shell literal'); script = script.replaceAll(marker, encoded);}
    return new MutationFixture(await managed(t, script, false));
  }
  snapshot() {return locked(this.db, mutationSnapshot);} assertCleaned() {return cleaned(this.owner, false);}
  async coldSnapshot(fenced: boolean) {
    tasks.assertOperationsReleased(this.service); tasks.assertOperationsReleased(this.db); await this.service.shutdown();
    if (fenced) await assert.rejects(this.db.lock()); else await this.db.shutdown(); await closeFixtureDatabase(this.db);
    const sql = await openDatabase(path.join(this.data.path, 'store.sqlite3')); await migrate(sql); await using reopened = await Database.open(sql, path.join(this.data.path, 'data-log')); const state = await locked(reopened, mutationSnapshot); await reopened.shutdown(); await closeFixtureDatabase(reopened); return state;
  }
}
export interface MutationSnapshot {flags: readonly unknown[]; document: JsonValue; counts: readonly (readonly [string, bigint])[];}
export async function mutationSnapshot(db: import('../../../../src/storage/connection.mts').Connection): Promise<MutationSnapshot> {const counts: [string, bigint][] = []; for (const table of ['terms', 'concepts', 'research_object_revisions', 'semantic_representations', 'embedding_records', 'embedding_outbox_jobs', 'nal_statements', 'nal_annotations', 'note_pages', 'note_blocks', 'note_revisions']) {const value = (await rows(db, `select count(*) from ${table}`))[0]![0]; assert.equal(typeof value, 'bigint'); assert.ok(typeof value==='bigint'); counts.push([table, value]);} return {flags: (await rows(db, RESOURCES.nal_mutation.sql[1]))[0]!, document: decodeJsonValue(NoteDocumentSerde.encode(await loadDocumentValue(db, MUTATION_PAGE))), counts};}
export async function saveNote(database: Database, page: string, text: string): Promise<JsonValue> {return locked(database, async db => {await db.exec('BEGIN'); try {const document = copyDto(await loadDocumentValue(db, page)), revision = (await queryRows(db, RESOURCES.nal_annotation.testSql[0], [page]))[0]![0] as bigint; document.blocks[0]!.content = {kind: 'inline', items: [{type: 'text', text, styles: []}]}; await saveDocumentIn(db, {document, expectedRevision: revision, saveReason: 'manual'}); await db.exec('COMMIT');} catch (cause) {await db.exec('ROLLBACK'); throw cause;} return decodeJsonValue(NoteDocumentSerde.encode(await loadDocumentValue(db, page)));});}
