import {requiredValue as requireFixtureValue} from "../../serde-value.mts";
/** Complete original service/save/tests/fixture.rs constructor, host and prepare gate. */
import assert from 'node:assert/strict';
import type {TestContext} from 'node:test';
import fs from 'node:fs/promises';
import path from 'node:path';
import {setTimeout as sleep} from 'node:timers/promises';
import {CatalogSaveOutcomeSerde, CatalogDraftSerde, type CatalogDraft} from '@research-assistant/workbench-backend-sdk/catalog-save';
import {CatalogOutputSerde} from '@research-assistant/workbench-backend-sdk/catalog';
import {encodeJsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {Database} from '../../../../src/data-interface/database.mts';
import {migrate} from '../../../../src/storage/testing-migrations.mts';
import {stageFor} from '../../../../src/runtime-plugins/native/package.mts';
import {NativeHost} from '../../../../src/runtime-plugins/native/transport.mts';
import {NativeProfile} from '../../../../src/runtime-plugins/native/profile.mts';
import {LiteratureTraceService} from '../../../../src/runtime-plugins/literature-trace/service.mts';
import {literatureFixture, TempDir, readManifest, array, exists} from '../native/package-original-fixture.mts';
import {openFixtureConnection} from '../../agent/sqlite-fixture-owner.mts';
import {resourceDirectory} from './data-original-fixture.mts';
import {timeout} from './service-original-fixture.mts';
import {save_HOST} from './foundations-original-resources.mts';

export class Fixture {
  private constructor(readonly package_: TempDir, readonly data: TempDir, readonly db: Database, readonly service: LiteratureTraceService, readonly key: string, readonly directory: string, readonly executable: string, readonly draft: CatalogDraft) {}
  static async create(t: TestContext, id: string | null): Promise<Fixture> {
    // Canned original valid output; the fixture does not implement the Native planner.
    const outcome = CatalogSaveOutcomeSerde.decode(encodeJsonValue({kind: 'planned', plan: {
      item: {id, itemType: 'journalArticle', title: 'Committed synthetic title', abstractText: 'Synthetic abstract', issuedYear: 2026n, containerTitle: 'Journal', conferenceName: '', proceedingsTitle: '', place: '', volume: '', issue: '', pages: '', url: '', language: '', bibtexKey: 'synthetic', rawBibtex: null},
      creators: [{familyName: 'Example', givenName: 'Ada', literalName: '', role: 'author'}], doi: null, tags: ['synthetic'],
      provenance: {fields: ['itemType', 'title', 'abstractText', 'issuedYear', 'containerTitle', 'conferenceName', 'proceedingsTitle', 'place', 'volume', 'issue', 'pages', 'doi', 'url', 'language', 'bibtexKey', 'creators', 'tags'], sourceKind: 'user', confirmedByUser: true},
      duplicates: {normalizedTitle: 'committed synthetic title', doiReason: 'doi', doiConfidence: 1.0, titleReason: 'normalized_title_year', titleConfidence: 0.72}
    }}));
    const output = Buffer.from(CatalogOutputSerde.encode({kind: 'savePlan', outcome})).toString(); assert.equal(output.includes("'"), false, 'one synthetic shell literal');
    const {root: package_, catalog} = await literatureFixture(t, Buffer.from(save_HOST.replace('__OUTPUT__', output))), root = path.join(package_.path, 'writing'), manifestPath = path.join(root, 'manifest.json'), manifest = await readManifest(manifestPath);
    for (const capability of ['literature.catalog-read', 'literature.catalog-save']) array(manifest.provides).push({id: capability, version: 1n});
    await fs.writeFile(manifestPath, encodeJsonValue(manifest));
    for (const [prefix, names] of [
      ['catalog', ['list-active-ids', 'search-fts-ids', 'search-year-ids', 'item-main', 'item-creators', 'item-tags', 'item-attachments', 'item-project-ids', 'item-metadata-sources']],
      ['catalog-save', ['item-upsert', 'creators-delete', 'creator-insert', 'item-creator-insert', 'doi-delete', 'doi-insert', 'tags-delete', 'tag-insert', 'item-tag-insert', 'provenance-upsert', 'search-delete', 'search-insert', 'duplicate-doi-ids', 'duplicate-title-ids', 'duplicate-insert']]
    ] as const) for (const name of names) {const filename = `${prefix}-${name}.v1.sql`; await fs.copyFile(path.join(resourceDirectory(), filename), path.join(root, 'data', filename));}
    const key = requireFixtureValue((await catalog.discover()).packages[0]).packageKey, data = await TempDir.create();
    let db:Database|undefined,service:LiteratureTraceService|undefined;
    t.after(async()=>{await service?.shutdown();await db?.close();await data[Symbol.asyncDispose]();});
    const sql = await openFixtureConnection(path.join(data.path, 'store.sqlite3'),async connection=>{if(db)await db.close();else await connection.close();});await migrate(sql);
    db = await Database.open(sql, path.join(data.path, 'data-log'));const staged = await stageFor(catalog, key, NativeProfile.NoteTraceDecision); assert.ok(staged.inputDirectory);
    const directory = staged.inputDirectory.path(), executable = staged.directory.path(), host = NativeHost.spawnFor(staged, key, NativeProfile.NoteTraceDecision); await timeout(host.initialize());
    service = new LiteratureTraceService(catalog);const slot = await service.hostMutex.acquire(); try {service.host = host;} finally {slot.release();}
    const draft = CatalogDraftSerde.decode(encodeJsonValue({id, itemType: 'journalArticle', title: '  Committed synthetic title  ', abstractText: ' Synthetic abstract ', issuedYear: 2026n, containerTitle: ' Journal ', bibtexKey: 'synthetic', creators: [{familyName: 'Example', givenName: 'Ada'}], tags: ['synthetic'], sourceKind: 'user'}));
    return new Fixture(package_, data, db, service, key, directory, executable, draft);
  }
  async prepareSeen(): Promise<void> {await timeout((async () => {while (!await exists(path.join(this.directory, 'prepare-seen'))) await sleep(10);})());}
  releasePrepare(): Promise<void> {return fs.writeFile(path.join(this.directory, 'release-prepare'), new Uint8Array());}
}
