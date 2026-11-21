import {fixtureLifetime,ownFixtureDatabase,ownFixtureService} from './save-original-platform-node.mts';
import {copyDto} from "../../serde-value.mts";
import {requiredValue as requireFixtureValue} from "../../serde-value.mts";
import {typedArrayRows as readArrayRows} from '../../sqlite-values.mts';
/** Complete original doi/tests/fixture.rs; Core SQL/log/Note and owned stdio retain their actual owners. */
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import type {TestContext} from 'node:test';
import {CatalogInputSerde, CatalogOutputSerde, type CatalogInput} from '@research-assistant/workbench-backend-sdk/catalog';
import {CatalogDraftSerde} from '@research-assistant/workbench-backend-sdk/catalog-save';
import {RequestSerde, type Request} from '@research-assistant/workbench-backend-sdk/literature-trace-protocol';
import {type MetadataPreviewV1} from '@research-assistant/workbench-backend-sdk/doi-metadata';
import {encodeJsonValue, decodeJsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {LiteratureTraceService} from '../../../../src/runtime-plugins/literature-trace/service.mts';
import type {DoiStorage} from '../../../../src/runtime-plugins/literature-trace/service/doi.mts';
import {completeDoi, type CompleteDoi} from '../../../../src/runtime-plugins/literature-trace/service/doi/completion.mts';
import {DoiResources} from '../../../../src/runtime-plugins/literature-doi/resources.mts';
import {createJob} from '../../../../src/runtime-plugins/literature-doi/storage.mts';
import {ImportJobsResources} from '../../../../src/runtime-plugins/literature-import-jobs/resources.mts';
import {CatalogResources} from '../../../../src/runtime-plugins/literature-catalog/data.mts';
import {stageFor} from '../../../../src/runtime-plugins/native/package.mts';
import {NativeHost} from '../../../../src/runtime-plugins/native/transport.mts';
import {NativeProfile} from '../../../../src/runtime-plugins/native/profile.mts';
import {loadDocumentValue, saveDocumentIn} from '../../../../src/notes/index.mts';
import {NoteDocumentSerde} from '../../../../src/notes/model.mts';
import type {SourceTask} from './save-original-task-contract.mts';
import type {NalLifecyclePlatform} from './service-nal-lifecycle-original-fixture.mts';
import {platform} from './save-original-platform-node.mts';
import {Fixture as CoreFixture, PAGE} from '../general-knowledge-original/duplicate-fixture.mts';
import {literatureFixture, TempDir, readManifest, array, exists} from '../native/package-original-fixture.mts';
import {resourceDirectory} from './data-original-fixture.mts';
import {timeout} from './service-original-fixture.mts';
import {Gate, type FifoPlatform} from './service-doi-original-gate.mts';
import {HOST, SQL, RESOURCE_NAMES} from './service-doi-original-resources.mts';
export interface DoiTasks extends NalLifecyclePlatform {readonly fifo: FifoPlatform; isFinished<T>(task: SourceTask<T>): boolean;}
export const tasks: DoiTasks = platform;
export const WAIT = 12000;
export const wait = <T,>(pending: Promise<T>): Promise<T> => timeout(pending, WAIT);
export {SQL, CatalogInputSerde, decodeJsonValue, encodeJsonValue, CatalogDraftSerde};
export type {CatalogInput};
export class Fixture {
  private constructor(readonly data: CoreFixture, readonly service: LiteratureTraceService, readonly key: string, readonly instance: string, readonly jobId: string, readonly resultId: string, private readonly storage: DoiStorage, private readonly observations: TempDir, private readonly inputs: string, private readonly executable: string, private readonly gate: Gate, readonly package_: TempDir) {}
  static async create(t: TestContext, wrongEcho: boolean): Promise<Fixture> {
    const lifetime=fixtureLifetime(t);
    const data = await CoreFixture.new(t), observations = lifetime.use(await TempDir.create()), gate = lifetime.use(Gate.create(observations.path, tasks.fifo)), directory = observations.path; assert.equal(directory.includes("'"), false);
    const script = HOST.replaceAll('__OBS__', directory).replaceAll('__STOP__', wrongEcho ? 'yes' : 'no'), {root: package_, catalog} = await literatureFixture(t, Buffer.from(script)), root = path.join(package_.path, 'writing'), file = path.join(root, 'manifest.json'), manifest = await readManifest(file);
    for (const id of ['literature.catalog-read', 'literature.import-jobs', 'literature.doi-preview']) array(manifest.provides).push({id, version: 1n}); await fs.writeFile(file, encodeJsonValue(manifest));
    await copyResources(root); const selected = (await catalog.discover()).packages[0], key = requireFixtureValue(selected).packageKey, storage: DoiStorage = {database: data.db, resources: await DoiResources.load(catalog, requireFixtureValue(selected)), jobs: await ImportJobsResources.load(catalog, requireFixtureValue(selected)), catalog: await CatalogResources.load(catalog, requireFixtureValue(selected))};
    const guard = await data.db.lock(); let jobId: string, resultId: string; try {[jobId, resultId] = await createJob(guard, storage.jobs, 'doi', '10.1000/synthetic', ' Raw DOI input '); await guard.raw.exec(SQL.fixture[0]!);} finally {await guard.close();}
    const stage = await stageFor(catalog, key, NativeProfile.NoteTraceDecision); assert.ok(stage.inputDirectory); const inputs = stage.inputDirectory.path(), executable = stage.directory.path(), host = lifetime.use(NativeHost.spawnFor(stage, key, NativeProfile.NoteTraceDecision)); await wait(host.initialize()); const identity = host.requestIdentity(); assert.ok(identity);
    const instance = identity[0], service = ownFixtureService(lifetime,catalog), slot = await service.hostMutex.acquire(); try {service.host = host;} finally {slot.release();}
    return new Fixture(data, service, key, instance, jobId, resultId, storage, observations, inputs, executable, gate, package_);
  }
  start(): SourceTask<MetadataPreviewV1> {
    const input: CompleteDoi = {storage: this.storage, key: this.key, instance: this.instance, normalized: '10.1000/synthetic', itemId: 'survivor', translation: {draft: CatalogDraftSerde.decode(encodeJsonValue({itemType: 'journalArticle', title: 'Synthetic DOI candidate', doi: '10.1000/synthetic', sourceKind: 'doi.org:csl-json'})), rawPayload: '{"synthetic":true}', sourceKind: 'doi.org:csl-json', warnings: ['Synthetic warning']}, jobId: this.jobId, resultId: this.resultId};
    const service = this.service; return tasks.spawn(() => completeDoi(service, input));
  }
  async entered(index: number): Promise<readonly [Request, CatalogInput]> {
    await wait(this.gate.entered()); const read = (name: string) => fs.readFile(path.join(this.observations.path, name));
    const request = RequestSerde.decode(await read(`request-${index}.json`)); assert.equal(request.packageKey, this.key); assert.equal(request.instanceId, this.instance); const input = CatalogInputSerde.decode(await read(`input-${index}.json`)); return [request, input];
  }
  /** Original canned echo only; this helper is not an implementation of Native projection policy. */
  async release(index: number, input: CatalogInput, wrongEcho: boolean): Promise<MetadataPreviewV1> {
    assert.equal(input.kind, 'doiPreview'); if (input.kind !== 'doiPreview') assert.fail('not DOI'); const candidate = input.input; assert.equal(candidate.kind, 'candidate'); if (candidate.kind !== 'candidate') assert.fail('not Candidate'); const current = candidate.current; assert.ok(current); const title = requireFixtureValue(current.main.rows[0]![2]); assert.equal(requireFixtureValue(title).kind, 'text'); if (title.kind !== 'text') assert.fail('not title'); const sources = current.related!.metadataSources.rows; assert.equal(sources.length, 1);
    const translation = candidate.translation, draft = {...structuredClone(translation.draft), id: candidate.itemId}; const preview: MetadataPreviewV1 = {id: wrongEcho ? 'wrong-candidate-echo' : candidate.id, importJobId: candidate.importJobId, itemId: candidate.itemId, sourceKind: translation.sourceKind, sourceReference: candidate.normalizedDoi, draft, diffs: [{fieldName: 'title', currentValue: title.value, candidateValue: translation.draft.title, userConfirmed: sources[0]![2]?.kind === 'integer' && sources[0]![2].value === 1n}], warnings: [...translation.warnings]};
    await fs.writeFile(path.join(this.observations.path, `reply-${index}.json`), CatalogOutputSerde.encode({kind: 'doiPreview', outcome: {status: 'candidate', preview, rawPayload: translation.rawPayload}})); this.gate.release(); return preview;
  }
  counts() {return this.data.read(async db => {const statement = await db.prepare(SQL.fixture[1]!); try {return (await readArrayRows(statement, []))[0]!;} finally {await statement.finalize();}});}
  async steps(): Promise<string[]> {const text = await fs.readFile(path.join(this.observations.path, 'calls'), 'utf8'); return text.split(/\r?\n/).filter((line, index, lines) => index !== lines.length - 1 || line !== '');}
  saveNote() {const database = this.data.db; return wait(tasks.spawnBlocking(() => database.withGuard(async guard => {const db = guard.raw; await db.exec('BEGIN'); try {const statement = await db.prepare(SQL.fixture[2]!); let expectedRevision: bigint; try {expectedRevision = (await readArrayRows(statement, [PAGE]))[0]![0] as bigint;} finally {await statement.finalize();} const document = copyDto(await loadDocumentValue(db, PAGE)); document.blocks[0]!.content = {kind: 'inline', items: [{type: 'text', text: 'Saved while DOI Candidate waits', styles: []}]}; await saveDocumentIn(db, {document, expectedRevision, saveReason: 'manual'}); await db.exec('COMMIT'); return decodeJsonValue(NoteDocumentSerde.encode(await loadDocumentValue(db, PAGE)));} catch (cause) {await db.exec('ROLLBACK'); throw cause;}})).promise);}
  async assertCleaned(): Promise<void> {const slot = await this.service.hostMutex.acquire(); try {assert.equal(this.service.host, null);} finally {slot.release();} assert.equal(this.service.cleanupFailed.value, false); assert.equal(await exists(this.inputs), false); assert.equal(await exists(this.executable), false);}
  async cold(): Promise<CoreFixture> {tasks.assertOperationsReleased(this.storage.database); tasks.assertOperationsReleased(this.service); await this.service.shutdown(); tasks.assertOperationsReleased(this.data.db); return this.data.reopen();}
}
async function copyResources(directory: string): Promise<void> {for (const name of RESOURCE_NAMES) {const file = `${name}.v1.sql`; await fs.copyFile(path.join(resourceDirectory(), file), path.join(directory, 'data', file));}}
