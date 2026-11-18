/** Original files.rs store/seed/journal/read and file_save.rs request/save/note helpers. */
import assert from 'node:assert/strict'; import {createHash} from 'node:crypto';
import {encodeCanonicalJsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {CitationKeyWriteSerde, type CitationKeyWrite, type SaveFileRequest} from '@research-assistant/workbench-backend-sdk/writing-project';
import {AppStore} from '../../../../src/storage/app-store.mts';
import {operateFiles, type FileRequest, type FileResult} from '../../../../src/runtime-plugins/writing-projects/files.mts';
import {Fixture, join, withDb} from './foundation-original-fixture.mts'; import {sql} from './files-session-original-sql.mts';
export {AppStore, sql};
export function digest(bytes: Uint8Array | string): string {return createHash('sha256').update(bytes).digest('hex');}
export function store(fixture: Fixture): Promise<AppStore> {return AppStore.forTestDatabase(fixture.database, join(fixture.directory, 'objects'));}
export async function seed(store: AppStore, id: string, path: string, content: string): Promise<string> {const hash = await store.manuscriptFiles(id).save(path, content, null), guard = await store.connection(); try {await guard.raw.run(sql('files', 0), [id, path, BigInt(Buffer.byteLength(content)), hash]);} finally {await guard[Symbol.asyncDispose]();} return hash;}
export async function journal(fixture: Fixture, writes: readonly CitationKeyWrite[]): Promise<void> {const raw = '[' + writes.map(value => Buffer.from(CitationKeyWriteSerde.encode(value)).toString()).join(',') + ']'; await withDb(fixture, db => db.run(sql('files', 1), [fixture.active, raw]));}
export function read(fixture: Fixture, store: AppStore, id: string, request: FileRequest): Promise<FileResult> {return operateFiles(store.clone(), fixture.service, fixture.catalog, fixture.key, id, request);}
export function request(id: string, path: string, content: string, expected: string | null): SaveFileRequest {return {manuscriptId: id, relativePath: path, content, expectedSha256: expected};}
export async function save(fixture: Fixture, store: AppStore, request: SaveFileRequest) {const result = await read(fixture, store, request.manuscriptId, {kind: 'Save', request}); assert.equal(result.kind, 'Read'); if (result.kind !== 'Read') assert.fail('saved file'); return result.file;}
export function note(id: string, text: string): string {return Buffer.from(encodeCanonicalJsonValue({schemaVersion: 1n, noteId: id, blocks: [{id: 'block', type: 'paragraph', props: {}, content: {kind: 'inline', items: [{type: 'text', text, styles: []}]}, children: []}]})).toString();}
