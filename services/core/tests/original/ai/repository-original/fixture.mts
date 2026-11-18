/** Original run_repository/create_tests.rs helpers and legacy_binding_fault_tests.rs. */
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import type {Connection, AuthContext} from '../../../../src/storage/connection.mts';
import {Authorization} from '../../../../src/storage/connection.mts';
import type {DatabaseGuard} from '../../../../src/data-interface/database.mts';
import type {AiTaskSpecDraft} from '../../../../src/ai/model.mts';
import type {JsonCredentialStore} from '../../../../src/ai/credential.mts';
import {AiError} from '../../../../src/ai/error.mts';
import {RunCreateIdentities, bindConfirmedPreview, insertPreparedRunGuarded} from '../../../../src/ai/run-repository/create.mts';
import {insertRunRecords} from '../../../../src/ai/run-repository/create/records.mts';
import {preview} from '../runtime-original/candidate-fixture.mts';
export * from '../runtime-original/candidate-fixture.mts';
export async function scalar(db: Connection, sql: string, bindings: readonly (string | bigint)[] = []): Promise<unknown> {const row = await db.get(sql, bindings); assert.ok(row); return Object.values(row)[0];}
export async function rowValues(db: Connection, sql: string, bindings: readonly (string | bigint)[] = []): Promise<readonly unknown[]> {
  const statement = await db.prepare(sql); try {const row = statement.allSync(bindings, {rowMode: 'array'})[0]; assert.ok(row); return row;} finally {await statement.finalize();}
}
export async function expectAiError(operation: Promise<unknown>, kind?: AiError['kind']): Promise<AiError> {
  try {await operation;} catch (error) {assert.ok(error instanceof AiError); if (kind !== undefined) assert.equal(error.kind, kind); return error;}
  return assert.fail('original operation must fail');
}
export function noPortrait(): never {throw new AiError('CapabilityUnavailable', 'unused portrait test source');}
export async function insertRunIn(tx: Connection, credentials: JsonCredentialStore, draft: AiTaskSpecDraft, shared: readonly [string, string] | null, ids: RunCreateIdentities) {
  ids.validate(draft, shared); const accepted = await preview(tx, credentials, draft); const bound = bindConfirmedPreview(draft, ids, accepted);
  return insertRunRecords(noPortrait, tx, draft, shared, ids, bound, null);
}
export function insertRunGuarded(db: DatabaseGuard, credentials: JsonCredentialStore, draft: AiTaskSpecDraft, shared: readonly [string, string] | null) {
  const ids = new RunCreateIdentities(draft, randomUUID(), shared); return insertPreparedRunGuarded(db, draft, shared, ids, connection => preview(connection, credentials, draft), noPortrait);
}
/** Original cfg(test) create.rs::insert_run[_with_shared_submission]. */
export function insertRun(connection: Connection, credentials: JsonCredentialStore, draft: AiTaskSpecDraft) {return insertRunWithSharedSubmission(connection, credentials, draft, null);}
export async function insertRunWithSharedSubmission(connection: Connection, credentials: JsonCredentialStore, draft: AiTaskSpecDraft, shared: readonly [string, string] | null) {
  const identities = new RunCreateIdentities(draft, randomUUID(), shared); await connection.exec('BEGIN');
  try {
    identities.validate(draft, shared); const accepted = await preview(connection, credentials, draft), bound = bindConfirmedPreview(draft, identities, accepted);
    const run = await insertRunRecords(() => {throw new AiError('CapabilityUnavailable', 'portrait test fixture');}, connection, draft, shared, identities, bound, null);
    await connection.exec('COMMIT'); return run;
  } catch (error) {await connection.exec('ROLLBACK'); throw error;}
}
/** Deny schema only after the real target write is prepared; no fake counter. */
export function denySchemaAfterWrite(db: Connection, target: string): {value: boolean} {
  let armed = false; const denied = {value: false};
  db.authorizer((context: AuthContext) => {
    const action = context.action;
    if ((action.kind === 'Insert' || action.kind === 'Update') && action.tableName === target) {armed = true; return Authorization.Allow;}
    if (action.kind === 'Read' && action.tableName === 'sqlite_master' && armed) {denied.value = true; return Authorization.Deny;}
    return Authorization.Allow;
  }); return denied;
}
export function clearAuthorizer(db: Connection): void {db.authorizer(null);}
