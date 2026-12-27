import type {BindValue} from '@appthreat/sqlite3';
// Original core/project.rs. Original project validation, autocommit insertion and ordered row projection.
import {randomUUID} from 'node:crypto';
import {rustTrim} from '@research-assistant/agent-core/primitives';
import type {ProjectDraft} from '@research-assistant/core';
import {defineSerde} from '@research-assistant/workbench-backend-sdk/serde';
import type {AppStore} from './storage/app-store.mts';
import type {Connection} from './storage/connection.mts';
import {SQL_0, SQL_1, SQL_2} from './project-original-sql.mts';
export type {ProjectDraft};
export interface ResearchProject {id: string; title: string; summary: string; createdAt: string; sourceCount: bigint; evidenceCount: bigint}
export class ProjectError extends Error {
  constructor(readonly kind: 'Storage' | 'Database' | 'EmptyTitle' | 'TitleTooLong' | 'SummaryTooLong', readonly original?: unknown) {super(kind === 'Storage' ? String(original) : kind === 'Database' ? `项目数据库操作失败：${original}` : kind === 'EmptyTitle' ? '项目名称不能为空' : kind === 'TitleTooLong' ? '项目名称不能超过 120 个字符' : '项目说明不能超过 600 个字符'); this.name = 'ProjectError';}
  override toString(): string {return this.message;}
}
export class CommandError {
  private constructor(readonly code: string, readonly message: string) {}
  static from(error: ProjectError): CommandError {return new CommandError(error.kind === 'Storage' || error.kind === 'Database' ? 'storage_error' : 'invalid_project', error.message);}
  toJSON() {return {code: this.code, message: this.message};}
}
function validateDraft(draft: ProjectDraft): ProjectDraft {const title = rustTrim(draft.title), summary = rustTrim(draft.summary); if (title === '') throw new ProjectError('EmptyTitle'); if ([...title].length > 120) throw new ProjectError('TitleTooLong'); if ([...summary].length > 600) throw new ProjectError('SummaryTooLong'); return {title, summary};}
async function listFrom(db: Connection): Promise<ResearchProject[]> {return query(db, SQL_0, [], readProject);}
async function createIn(db: Connection, input: ProjectDraft): Promise<ResearchProject> {const draft = validateDraft(input), id = randomUUID(); try {await db.run(SQL_1, [id, draft.title, draft.summary]);} catch (cause) {throw new ProjectError('Database', cause);} const values = await query(db, SQL_2, [id], readProject, true); if (values[0] === undefined) throw new ProjectError('Database', Object.assign(new Error('Query returned no rows'), {code: 'QueryReturnedNoRows'})); return values[0];}
export async function listProjects(store: AppStore): Promise<ResearchProject[]> {let guard; try {guard = await store.connection();} catch (cause) {throw CommandError.from(new ProjectError('Storage', cause));} try {try {return await listFrom(guard.raw);} catch (cause) {if (!(cause instanceof ProjectError)) throw cause; throw CommandError.from(cause);}} finally {await guard.close();}}
export async function createProject(store: AppStore, draft: ProjectDraft): Promise<ResearchProject> {let guard; try {guard = await store.connection();} catch (cause) {throw CommandError.from(new ProjectError('Storage', cause));} try {try {return await createIn(guard.raw, draft);} catch (cause) {if (!(cause instanceof ProjectError)) throw cause; throw CommandError.from(cause);}} finally {await guard.close();}}
function readProject(row: readonly unknown[]): ResearchProject {return {id: text(row, 0), title: text(row, 1), summary: text(row, 2), createdAt: text(row, 3), sourceCount: integer(row, 4), evidenceCount: integer(row, 5)};}
function text(row: readonly unknown[], index: number): string {if (typeof row[index] !== 'string') throw new ProjectError('Database', new Error(`InvalidColumnType(${index},Text)`)); return row[index];}
function integer(row: readonly unknown[], index: number): bigint {const value = row[index]; if (typeof value === 'bigint') return value; if (typeof value === 'number' && Number.isSafeInteger(value)) return BigInt(value); throw new ProjectError('Database', new Error(`InvalidColumnType(${index},Integer)`));}
async function query<T>(db: Connection, sql: string, args: readonly BindValue[], decode: (row: readonly unknown[]) => T, first = false): Promise<T[]> {const mode = db.integerMode; db.configure('integerMode', 'bigint'); let statement; try {statement = await db.prepare(sql); const values: T[] = []; if (!first && statement.allArrays !== undefined) {const rows = await statement.allArrays([...args]); for (const row of rows) {if (!Array.isArray(row)) throw new ProjectError('Database', new Error('Invalid SQL row shape')); values.push(decode(row));} return values;} await statement.bind([...args]); for (;;) {const row = await statement.get({rowMode: 'array'}); if (row === undefined) break; if (!Array.isArray(row)) throw new ProjectError('Database', new Error('Invalid SQL row shape')); values.push(decode(row)); if (first) break;} return values;} catch (cause) {if (cause instanceof ProjectError) throw cause; throw new ProjectError('Database', cause);} finally {try {if (statement !== undefined) await statement.finalize().catch(() => {});} finally {db.configure('integerMode', mode);}}}
export const ProjectDraftSerde = defineSerde<ProjectDraft>({kind: 'struct', denyUnknown: false, fields: {title: {shape: {kind: 'string'}}, summary: {shape: {kind: 'string'}}}});
export const ResearchProjectSerde = defineSerde<ResearchProject>({kind: 'struct', denyUnknown: false, fields: {id: {shape: {kind: 'string'}}, title: {shape: {kind: 'string'}}, summary: {shape: {kind: 'string'}}, createdAt: {shape: {kind: 'string'}}, sourceCount: {shape: {kind: 'i64'}}, evidenceCount: {shape: {kind: 'i64'}}}});
