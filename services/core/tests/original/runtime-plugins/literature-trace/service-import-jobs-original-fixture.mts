import {requiredValue as requireFixtureValue} from "../../serde-value.mts";
/** Complete original import_jobs/tests/fixture.rs, fixed finite contract data and original resources. */
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {setTimeout as sleep} from 'node:timers/promises';
import type {TestContext} from 'node:test';
import {CatalogDraftSerde, CAPABILITY_ID as SAVE, type CatalogDraft} from '@research-assistant/workbench-backend-sdk/catalog-save';
import {CatalogOutputSerde, CAPABILITY_ID as READ} from '@research-assistant/workbench-backend-sdk/catalog';
import {CAPABILITY_ID as IMPORT_JOBS} from '@research-assistant/workbench-backend-sdk/import-jobs';
import {encodeJsonValue, decodeJsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {LiteratureTraceService} from '../../../../src/runtime-plugins/literature-trace/service.mts';
import {NativeHost} from '../../../../src/runtime-plugins/native/transport.mts';
import {NativeProfile} from '../../../../src/runtime-plugins/native/profile.mts';
import {stageFor} from '../../../../src/runtime-plugins/native/package.mts';
import {Fixture as CoreFixture, PAGE} from '../general-knowledge-original/duplicate-fixture.mts';
import {literatureFixture, TempDir, readManifest, array, exists} from '../native/package-original-fixture.mts';
import {resourceDirectory} from './data-original-fixture.mts';
import {tasks as lifecycleTasks, type NalLifecyclePlatform, WAIT} from './service-nal-lifecycle-original-fixture.mts';
import {timeout} from './service-original-fixture.mts';
import {HOST, PREPARE, EXIT_PROJECT, SHUTDOWN, CANCEL_PREPARE} from './service-import-jobs-original-resources.mts';
export interface ImportTasks extends NalLifecyclePlatform {isElapsed(cause: unknown): boolean;}
export const tasks: ImportTasks = lifecycleTasks;
export {PAGE, sleep, exists, timeout, WAIT, encodeJsonValue, decodeJsonValue};
export const SAVED_ID = 'service-import-job-item';
export class Fixture {
  private constructor(readonly data: CoreFixture, readonly service: LiteratureTraceService, readonly key: string, readonly directory: string, readonly executable: string, readonly draft: CatalogDraft, readonly package_: TempDir) {}
  static async create(t: TestContext, bibtex: boolean): Promise<Fixture> {
    const draft = CatalogDraftSerde.decode(encodeJsonValue({id: SAVED_ID, itemType: 'document', title: ' Synthetic imported title ', creators: [{familyName: 'Synthetic', givenName: 'Author'}], tags: ['synthetic'], sourceKind: 'original-raw-source'}));
    // Original fixed canned response; preserve only the original draft as raw-input JSON.
    const output = bibtex ? CatalogOutputSerde.decode(encodeJsonValue({kind: 'bibtexPreparation', outcome: {status: 'ready', plan: {
      entries: [{inputLabel: ' Synthetic imported title ', rawInput: Buffer.from(CatalogDraftSerde.encode(draft)).toString(), save: {kind: 'planned', plan: {
        item: {id: SAVED_ID, itemType: 'document', title: 'Synthetic imported title', abstractText: '', issuedYear: null, containerTitle: '', conferenceName: '', proceedingsTitle: '', place: '', volume: '', issue: '', pages: '', url: '', language: '', bibtexKey: '', rawBibtex: null}, creators: [{familyName: 'Synthetic', givenName: 'Author', literalName: '', role: 'author'}], doi: null, tags: ['synthetic'],
        provenance: {fields: ['itemType', 'title', 'abstractText', 'issuedYear', 'containerTitle', 'conferenceName', 'proceedingsTitle', 'place', 'volume', 'issue', 'pages', 'doi', 'url', 'language', 'bibtexKey', 'creators', 'tags'], sourceKind: 'bibtex', confirmedByUser: false}, duplicates: {normalizedTitle: 'synthetic imported title', doiReason: 'doi', doiConfidence: 1.0, titleReason: 'normalized_title_year', titleConfidence: 0.72}
      }}}], rules: {sourceKind: 'bibtex', importedState: 'imported', failedState: 'failed', finishStates: {noFailed: 'completed', noImported: 'failed', mixed: 'completed_with_errors'}, notFoundMessage: '找不到文献或附件', emptyTitleMessage: '标题不能为空', unsupportedTypePrefix: '不支持的文献类型：', databaseErrorPrefix: '文献数据库操作失败：'}
    }}})) : CatalogOutputSerde.decode(encodeJsonValue({kind: 'importJobsProjection', outcome: {status: 'notFound', message: '找不到文献或附件'}}));
    const encoded = Buffer.from(CatalogOutputSerde.encode(output)).toString(); assert.equal(encoded.includes("'"), false, 'fixed synthetic shell literal'); const script = HOST.replace('__OUTPUT__', encoded).replace('__PREPARE__', bibtex ? PREPARE : CANCEL_PREPARE).replace('__FINISH__', bibtex ? EXIT_PROJECT : SHUTDOWN);
    const {root: package_, catalog} = await literatureFixture(t, Buffer.from(script)), root = path.join(package_.path, 'writing'), file = path.join(root, 'manifest.json'), manifest = await readManifest(file); for (const id of [IMPORT_JOBS, READ, SAVE]) array(manifest.provides).push({id, version: 1n}); await fs.writeFile(file, encodeJsonValue(manifest));
    for (const [prefix, names] of [['import-jobs', ['header', 'results', 'create-header', 'insert-pending', 'counts', 'finish', 'result', 'list-ids', 'cancel']], ['catalog', ['list-active-ids', 'search-fts-ids', 'search-year-ids', 'item-main', 'item-creators', 'item-tags', 'item-attachments', 'item-project-ids', 'item-metadata-sources']], ['catalog-save', ['item-upsert', 'creators-delete', 'creator-insert', 'item-creator-insert', 'doi-delete', 'doi-insert', 'tags-delete', 'tag-insert', 'item-tag-insert', 'provenance-upsert', 'search-delete', 'search-insert', 'duplicate-doi-ids', 'duplicate-title-ids', 'duplicate-insert']]] as const) for (const name of names) {const file = `${prefix}-${name}.v1.sql`; await fs.copyFile(path.join(resourceDirectory(), file), path.join(root, 'data', file));}
    const key = requireFixtureValue((await catalog.discover()).packages[0]).packageKey, staged = await stageFor(catalog, key, NativeProfile.SourceTrace); assert.ok(staged.inputDirectory); const directory = staged.inputDirectory.path(), executable = staged.directory.path(), host = NativeHost.spawnFor(staged, key, NativeProfile.SourceTrace); await timeout(host.initialize());
    const service = new LiteratureTraceService(catalog), slot = await service.hostMutex.acquire(); try {service.host = host;} finally {slot.release();} return new Fixture(await CoreFixture.new(t), service, key, directory, executable, draft, package_);
  }
  prepareSeen() {return timeout((async () => {while (!await exists(path.join(this.directory, 'prepare-seen'))) await sleep(10);})());}
  releasePrepare() {return fs.writeFile(path.join(this.directory, 'release-prepare'), new Uint8Array());}
}
