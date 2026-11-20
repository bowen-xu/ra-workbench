import type {BindValue} from '@appthreat/sqlite3';
// Original derived_view/repository.rs. Manual view revisions and postcommit readbacks keep original order.
import {randomUUID} from 'node:crypto';
import {rustTrim} from '@research-assistant/agent-core/primitives';
import {toI64} from '@research-assistant/workbench-backend-sdk/integers';
import {defineSerde, type Serde} from '@research-assistant/workbench-backend-sdk/serde';
import {DerivedViewInputRefSerde, type DerivedViewInputRef} from '@research-assistant/workbench-backend-sdk/generation';
import {DerivedResearchViewDraftSerde, DerivedViewItemSerde, type DerivedResearchViewDraft, type DerivedResearchView, type DerivedViewItem} from '@research-assistant/workbench-backend-sdk/derived-view';
import type {Connection} from '../../storage/connection.mts';
import {OwnedTransaction} from '../../hbs-storage/boundary.mts';
import {DerivedError} from './error.mts';
import {DerivedSql} from './resources.mts';
import {settle, type DerivedPolicy} from './manual.mts';
import {validateWith} from './validation.mts';
export const Inputs = defineSerde<DerivedViewInputRef[]>({kind: 'array', item: DerivedViewInputRefSerde.shape}), Items = defineSerde<DerivedViewItem[]>({kind: 'array', item: DerivedViewItemSerde.shape});
type Identity = {value: string | null};
export async function saveDerivedViewFrom(sql: DerivedSql, policy: DerivedPolicy, explicit: boolean, db: Connection, draft: DerivedResearchViewDraft): Promise<DerivedResearchView> {
  await validateWith(sql.get('input-snapshot'), db, draft, input => policy.validate(input), DerivedError.fromAi); const identity: Identity = {value: draft.id}; let tx; try {tx = await OwnedTransaction.begin(db);} catch (cause) {throw database(cause);} let id: string;
  try {let result; try {result = {ok: true, value: draft.id === null ? await insertView(sql, db, draft, identity) : await updateView(sql, policy, db, draft.id, draft)} as const;} catch (cause) {if (!(cause instanceof DerivedError)) throw cause; result = {ok: false, error: cause} as const;}
    try {id = await settle(db, tx, result, explicit);} catch (cause) {if (!(cause instanceof DerivedError)) throw cause; if (cause.kind === 'Need') throw cause; throw explicit && identity.value !== null ? new DerivedError('Identified', {id: identity.value, cause}) : cause;}
  } finally {await tx[Symbol.asyncDispose]();}
  try {return await derivedViewFrom(sql, db, id);} catch (cause) {if (!(cause instanceof DerivedError)) throw cause; throw explicit ? new DerivedError('Readback', {id, revision: null, cause}) : cause;}
}
export async function listDerivedViewsFrom(sql: DerivedSql, db: Connection, projectId: string): Promise<DerivedResearchView[]> {const ids = await query(db, sql.get('ids'), [projectId], row => text(row, 0)), result: DerivedResearchView[] = []; for (const id of ids) result.push(await derivedViewFrom(sql, db, id)); return result;}
async function insertView(sql: DerivedSql, tx: Connection, draft: DerivedResearchViewDraft, identity: Identity): Promise<string> {if (draft.expectedRevision !== null) throw new DerivedError('InvalidInput', '新派生视图不能携带预期版本'); const id = randomUUID(); identity.value = id; await write(tx, sql.get('insert'), [id, draft.projectId, draft.viewKind, rustTrim(draft.title), rustTrim(draft.scopeNote), json(draft.inputs, '派生视图输入', Inputs), json(draft.items, '派生视图条目', Items), draft.reviewState]); await insertRevision(sql, tx, id, 1n, draft); return id;}
async function updateView(sql: DerivedSql, policy: DerivedPolicy, tx: Connection, id: string, draft: DerivedResearchViewDraft): Promise<string> {
  const header = await optional(tx, sql.get('header'), [id], row => [text(row, 0), integer(row, 1), text(row, 2)] as const); if (header === null) throw new DerivedError('NotFound'); const [project, current, provenance] = header; if (project !== draft.projectId) throw new DerivedError('InvalidInput', '派生视图不能移动到另一项目'); if (draft.expectedRevision !== current) throw new DerivedError('RevisionConflict', current); const next = toI64(current + 1n), nextProvenance = await policy.provenance(provenance, draft.reviewState);
  const changed = await write(tx, sql.get('update'), [id, draft.viewKind, rustTrim(draft.title), rustTrim(draft.scopeNote), json(draft.inputs, '派生视图输入', Inputs), json(draft.items, '派生视图条目', Items), draft.reviewState, nextProvenance, next, current]); if (changed !== 1n) throw new DerivedError('RevisionConflict', current); await insertRevision(sql, tx, id, next, draft); return id;
}
async function insertRevision(sql: DerivedSql, tx: Connection, id: string, revision: bigint, draft: DerivedResearchViewDraft): Promise<void> {await write(tx, sql.get('revision'), [randomUUID(), id, revision, json(draft, '派生视图版本', DerivedResearchViewDraftSerde), rustTrim(draft.changeReason)]);}
async function derivedViewFrom(sql: DerivedSql, db: Connection, id: string): Promise<DerivedResearchView> {
  const value = await optional(db, sql.get('view'), [id], row => [text(row, 0), text(row, 1), text(row, 2), text(row, 3), text(row, 4), text(row, 5), text(row, 6), text(row, 7), text(row, 8), optionalText(row, 9), optionalText(row, 10), text(row, 11), integer(row, 12), text(row, 13), text(row, 14)] as const); if (value === null) throw new DerivedError('NotFound'); return {id: value[0], projectId: value[1], viewKind: value[2], title: value[3], scopeNote: value[4], inputs: decodeJson(value[5], '派生视图输入', Inputs), items: decodeJson(value[6], '派生视图条目', Items), reviewState: value[7], provenanceKind: value[8], providerId: value[9], modelId: value[10], generatedAt: value[11], revision: value[12], createdAt: value[13], updatedAt: value[14]};
}
export function json<T>(value: T, label: string, serde: Serde<T>): string {try {return Buffer.from(serde.encode(value)).toString();} catch {throw new DerivedError('InvalidInput', `${label}无法序列化`);}}
function decodeJson<T>(value: string, label: string, serde: Serde<T>): T {try {return serde.decode(Buffer.from(value));} catch {throw new DerivedError('InvalidInput', `${label}存储格式无效`);}}
// Node ordinal conversions for the original rusqlite call sites, without domain SQL.
export type Row = readonly unknown[];
export function text(row: Row, index: number): string {if (typeof row[index] !== 'string') throw database(Object.assign(new Error('InvalidColumnType'), {column: index, expected: 'Text'})); return row[index];}
function optionalText(row: Row, index: number): string | null {return row[index] === null ? null : text(row, index);}
export function integer(row: Row, index: number): bigint {const value = row[index]; if (typeof value === 'bigint') return value; if (typeof value === 'number' && Number.isSafeInteger(value)) return BigInt(value); throw database(Object.assign(new Error('InvalidColumnType'), {column: index, expected: 'Integer'}));}
async function query<T>(db: Connection, sql: string, args: readonly BindValue[], decode: (row: Row) => T, first = false): Promise<T[]> {const mode = db.integerMode; db.configure('integerMode', 'bigint'); let statement; try {statement = await db.prepare(sql); await statement.bind([...args]); const values: T[] = []; for (;;) {const row = await statement.get({rowMode: 'array'}); if (row === undefined) break; if (!Array.isArray(row)) throw new Error('InvalidColumnType'); values.push(decode(row)); if (first) break;} return values;} catch (cause) {throw database(cause);} finally {try {if (statement !== undefined) await statement.finalize().catch(() => {});} finally {db.configure('integerMode', mode);}}}
export async function optional<T>(db: Connection, sql: string, args: readonly BindValue[], decode: (row: Row) => T): Promise<T | null> {const rows = await query(db, sql, args, decode, true); return rows[0] ?? null;}
export async function write(db: Connection, sql: string, args: readonly BindValue[]): Promise<bigint> {try {return BigInt((await db.run(sql, [...args])).changes);} catch (cause) {throw database(cause);}}
function database(cause: unknown): DerivedError {return cause instanceof DerivedError ? cause : new DerivedError('Database', cause);}
