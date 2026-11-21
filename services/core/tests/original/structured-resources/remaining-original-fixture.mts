import {allArrays as readArrayRows} from '../../../src/storage/positional-sql.mts';
/** Original structured_resources/tests.rs fixtures. Actual migration, SQL, HBS policies and codecs. */
import assert from 'node:assert/strict';
import type {TestContext} from 'node:test';
import {mkdir, mkdtemp, rm} from 'node:fs/promises';
import {resolve, join} from 'node:path';
import {encodeCanonicalJsonValue, decodeJsonValue, type JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import type {JsonOption} from '@research-assistant/workbench-backend-sdk/serde';
import {openDatabase} from '../notes/document-save-fixture.mts';
import {migrate} from '../../../src/storage/testing-migrations.mts';
import type {Connection} from '../../../src/storage/connection.mts';
import {v4} from '../../../src/runtime/uuid.mts';
import * as structured from '../../../src/structured-resources/index.mts';
import {ValidationIssueSerde, type ValidationIssue} from '../../../src/structured-resources/model.mts';
import * as hbsSources from '../hbs-storage/test-sources.mts';
import {sql} from './remaining-original-sql.mts';
export {structured, hbsSources, sql, v4, openDatabase, migrate};
export type {Connection, JsonValue, JsonOption};
export {object, array, at, assign} from '../hbs-storage/fixture.mts';
export function json(value: JsonValue): string {return Buffer.from(encodeCanonicalJsonValue(value)).toString('utf8');}
export function parse(text: string): JsonValue {return decodeJsonValue(Buffer.from(text, 'utf8'));}
export function issuesJson(issues: readonly ValidationIssue[]): string {return json(issues.map(issue => parse(Buffer.from(ValidationIssueSerde.encode(issue)).toString('utf8'))));}
export function validationIssues(value: unknown): value is ValidationIssue[] {
  return Array.isArray(value) && value.every((issue: unknown) => typeof issue === 'object' && issue !== null
    && 'path' in issue && typeof issue.path === 'string' && 'code' in issue && typeof issue.code === 'string'
    && 'message' in issue && typeof issue.message === 'string');
}
export function content(resource: structured.Resource): JsonValue {assert.notEqual(resource.content, null); return resource.content!.some;}
export function baseline(resource: structured.Resource): JsonValue {assert.notEqual(resource.reviewBaseline, null); return resource.reviewBaseline!.some;}
export async function database(t: TestContext, filename = ':memory:'): Promise<Connection> {const db = await openDatabase(filename); t.after(async () => {if (db.open) await db.close();}); await migrate(db); return db;}
export async function directory(t: TestContext): Promise<string> {const root = resolve('.tmp/stages-3/structured-original'); await mkdir(root, {recursive: true}); const path = await mkdtemp(join(root, 'case-')); t.after(() => rm(path, {recursive: true, force: true})); return path;}
/** Bounded original fixture queries preserve SQLite ordinal columns, including duplicate names. */
export async function rows(db: Connection, query: string, params: readonly unknown[] = []): Promise<unknown[][]> {const statement = await db.prepare(query); try {return (await readArrayRows(statement, params));} finally {await statement.finalize();}}
export async function scalar(db: Connection, query: string, params: readonly unknown[] = []): Promise<unknown> {const result = await rows(db, query, params); assert.ok(result.length > 0); return result[0]![0];}
export async function count(db: Connection, query: string, params: readonly unknown[] = []): Promise<bigint> {const value = await scalar(db, query, params); assert.ok(typeof value === 'number' || typeof value === 'bigint'); return BigInt(value);}
export function template(): string {return json({kind: 'reading_template_v1', schemaVersion: 1n, name: '测试模板', fields: [{id: 'question', title: '问题', question: '研究回应的问题。'}]});}
export async function paper(db: Connection): Promise<structured.Resource> {await db.run(sql('base', 0), []); return structured.findByPaper(db, 'paper', 'structuredReading');}
export function reading(text: string): string {return json({kind: 'paper_overview_unit_v1', schemaVersion: 1n, profileId: 'generic_overview_v1', fields: [{field: 'research_question', status: 'filled', statements: [{id: 'question-1', text, epistemicRole: 'uncertain', evidenceItemIds: []}]}, ...['approach', 'key_result', 'conclusion', 'limitation', 'open_question'].map(field => ({field, status: 'not_found', statements: []}))]});}
export function decision(db: Connection, resource: structured.Resource, action: string, scope: string | null = null, ids: string[] | null = null): Promise<structured.Resource> {return hbsSources.review(db, {resourceId: resource.id, expectedRevision: resource.revision, requestId: v4(), action, scope, fieldIds: ids});}
export function draft(id: string, text: string, request: string): structured.WriteDraft {return {resourceId: id, expectedRevision: 0n, content: text, requestId: request, conversationId: 'test-conversation', expectedDraftRevision: null, sourceSnapshotId: null, submissionId: 'submission', editorKind: 'agent'};}
export function startup(): structured.StartupImportDraft {return {catalog: null, presentations: [], contexts: []};}
export async function failure(action: () => Promise<unknown>): Promise<unknown> {try {await action();} catch (error) {return error;} assert.fail('original operation must fail');}
export async function rejectsKind(action: () => Promise<unknown>, kind: structured.ErrorKind): Promise<structured.Error> {const cause = await failure(action); assert.ok(cause instanceof structured.Error); assert.equal(cause.kind, kind); return cause;}
