import {testRepositoryRoot} from '../../../../src/runtime/test-repository.mts';
import type {Mutable} from './original-values.mts';
/** Original catalog_query.rs and checkpoints.rs local helpers; real owners and original frozen JSON fixture. */
import assert from 'node:assert/strict'; import {readFile} from 'node:fs/promises'; import {join} from 'node:path';
import {DocumentCheckpointSerde, type CheckpointWrite} from '@research-assistant/workbench-backend-sdk/writing-checkpoint';
import type {PageCatalogQuery} from '@research-assistant/workbench-backend-sdk/note-catalog-query';
import {queryCatalog} from '../../../../src/runtime-plugins/writing-projects/files/catalog-query.mts';
import {prepareCatalog} from '../../../../src/runtime-plugins/writing-projects/files/catalog-preparation.mts';
import {Fixture, withDb} from './foundation-original-fixture.mts';
import {seed, note, read, type AppStore} from './files-session-original-fixture.mts'; import {sql} from './checkpoint-query-original-sql.mts';
export {prepareCatalog};
export function request(): Mutable<PageCatalogQuery> {return {category: 'all', view: 'recent', limit: 2n, cursor: null, search: null, sort: null};}
export function query(f: Fixture, owner: AppStore, request: PageCatalogQuery) {return queryCatalog(owner.clone(), f.service, f.catalog, f.key, request);}
export async function ready(f: Fixture, owner: AppStore): Promise<void> {for (const [id, path, text] of [[f.active, 'notes/标题2.ranote', 'RareBody 研究 alpha'], [f.active, 'notes/标题10.ranote', 'RareBody 研究 beta'], [f.active, 'notes/标题1.ranote', 'RareBody 研究 gamma'], [f.archived, 'archived.ranote', 'RareBody 研究 archive']] as const) {await seed(owner, id, path, note(path, text)); await withDb(f, db => db.run(sql('query', 0), [id, path]));} const prepared = await prepareCatalog(owner.clone(), f.service, f.catalog, f.key, false, 'live'); assert.equal(prepared.processedCount, 4n);}
export async function document(id: string) {const fixture = await readFile(join(testRepositoryRoot(), 'tests/fixtures/writing/document-checkpoint-editor-receipt-v1.json')), checkpoint = DocumentCheckpointSerde.decode(fixture); return {...checkpoint, manuscriptId: id};}
export async function saveCheckpoint(f: Fixture, owner: AppStore, write: CheckpointWrite) {const result = await read(f, owner, write.checkpoint.manuscriptId, {kind: 'Checkpoint', call: {kind: 'Save', write}}); assert.equal(result.kind, 'Checkpoint'); if (result.kind !== 'Checkpoint') assert.fail('checkpoint result'); return result.record;}
export async function listCheckpoints(f: Fixture, owner: AppStore, id: string) {const result = await read(f, owner, id, {kind: 'Checkpoint', call: {kind: 'List'}}); assert.equal(result.kind, 'Checkpoints'); if (result.kind !== 'Checkpoints') assert.fail('checkpoint list'); return result.records;}
