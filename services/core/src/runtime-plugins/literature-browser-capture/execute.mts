import {text as sqlText} from '../../storage/sql-values.mts';
import {isJsonObject} from '@research-assistant/workbench-backend-sdk/json-wire';
// Original literature_browser_capture/execute.rs. Native decisions arrive without SQL/file guards.
import {randomUUID} from 'node:crypto';
import type {BrowserCapturePreparationV1, PreparedCaptureV1} from '@research-assistant/workbench-backend-sdk/browser-capture';
import type {CatalogSaveOutcome, CatalogSavePlan} from '@research-assistant/workbench-backend-sdk/catalog-save';
import {decodeJsonValue, jsonErrorDiagnostic, encodeCanonicalJsonValue, JsonWireError, type JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import type {AppStore} from '../../storage/app-store.mts';
import type {Connection} from '../../storage/connection.mts';
import type {AttachmentResources} from '../literature-attachments/resources.mts';
import {saveInTransaction, refreshSearch, type SaveResources} from '../literature-catalog/save.mts';
import {CaptureResources} from './resources.mts';
import {CaptureFailure} from './failure.mts';
import * as pdf from './execute/pdf.mts';
import * as transaction from './execute/transaction.mts';
export class CaptureStorage {constructor(readonly sql: CaptureResources, readonly catalog: SaveResources, readonly attachments: AttachmentResources) {}}
export async function execute(store: AppStore, resources: CaptureStorage, scope: string, prepared: BrowserCapturePreparationV1, bytes: Uint8Array): Promise<JsonValue> {
  switch (prepared.kind) {
    case 'capture': return capture(store, resources, scope, prepared.plan);
    case 'attachment': return pdf.saveAttachment(store, resources, scope, prepared.plan, bytes);
    case 'standalone': return pdf.saveStandalone(store, resources, scope, prepared.plan, bytes);
    case 'session': {const receipt = await sessionStatus(store, resources.sql, scope, prepared.sessionId); switch (prepared.projection) {case 'full': return receipt; case 'sessionId': return {sessionID: prepared.sessionId}; case 'null': return null;}}
    case 'value': return prepared.value;
    case 'rejected': throw CaptureFailure.rejection(prepared.reason);
  }
}
async function capture(store: AppStore, resources: CaptureStorage, scope: string, plan: PreparedCaptureV1): Promise<JsonValue> {
  let db; try {db = await store.connection();} catch (cause) {throw CaptureFailure.from(cause);}
  try {
    const stored = await storedReceipt(db.raw, resources.sql, scope, plan.sessionId, plan.requestSha256); if (stored !== undefined) return stored;
    return await transaction.run(db, async tx => {
      await insertSession(tx, resources.sql, scope, plan.sessionId, plan.operation, plan.payloadJson, plan.requestSha256);
      const saved: JsonValue[] = [];
      for (const item of plan.items) {
        const plan_ = savePlan(item.save), id = randomUUID();
        try {await saveInTransaction(tx, resources.catalog, plan_, id);} catch (cause) {throw CaptureFailure.from(cause);}
        await recordItem(tx, resources.sql, scope, plan.sessionId, item.externalId, id, item.raw);
        for (const result of item.identifiers) {
          if ('Err' in result) throw CaptureFailure.rejection(result.Err); const identifier = result.Ok;
          await write(tx, resources.sql.sql('identifier-insert'), [randomUUID(), id, identifier.kind, identifier.normalized, identifier.display]);
        }
        try {await refreshSearch(tx, resources.catalog, id);} catch (cause) {throw CaptureFailure.from(cause);}
        await write(tx, resources.sql.sql('provenance-source'), [id, jsonText(item.sourceReference)]);
        saved.push({id: item.receipt.id, itemID: id, itemType: item.receipt.itemType, title: item.receipt.title, warnings: item.receipt.warnings});
      }
      const receipt = {sessionID: plan.sessionId, items: saved}; await finishSession(tx, resources.sql, scope, plan.sessionId, receipt); return receipt;
    });
  } finally {await db.close();}
}
export function savePlan(outcome: CatalogSaveOutcome): CatalogSavePlan {
  if (outcome.kind === 'planned' && outcome.plan.item.id === null) return outcome.plan;
  if (outcome.kind === 'rejected') throw new CaptureFailure('InvalidInput');
  throw new CaptureFailure('Technical', 'browser_capture_target_identity_mismatch');
}
export async function storedReceipt(db: Connection, sql: CaptureResources, scope: string, session: string, digest: string): Promise<JsonValue | undefined> {
  const row = (await textRows(db, sql.sql('session-receipt'), [scope, session], 2, true))[0];
  if (row === undefined) return undefined; if (row[0] !== digest) throw new CaptureFailure('Conflict'); return decodeReceipt(sqlText(row[1]));
}
export function decodeReceipt(value: string): JsonValue {
  try {return decodeJsonValue(Buffer.from(value));} catch (cause) {if (!(cause instanceof JsonWireError)) throw cause; const diagnostic = jsonErrorDiagnostic(cause); throw new CaptureFailure('Technical', `capture_receipt_json_invalid; line=${diagnostic.line}; column=${diagnostic.column}`);}
}
export function jsonText(value: JsonValue): string {return Buffer.from(encodeCanonicalJsonValue(value)).toString('utf8');}
export async function insertSession(db: Connection, sql: CaptureResources, scope: string, session: string, operation: string, payload: string, digest: string): Promise<void> {await write(db, sql.sql('session-insert'), [scope, session, operation, digest, payload]);}
export async function finishSession(db: Connection, sql: CaptureResources, scope: string, session: string, receipt: JsonValue): Promise<void> {await write(db, sql.sql('session-finish'), [scope, session, jsonText(receipt)]);}
export async function recordItem(db: Connection, sql: CaptureResources, scope: string, session: string, external: string, id: string, raw: JsonValue): Promise<void> {
  const itemType = jsonStringField(raw, 'itemType'); if (itemType === null) throw new CaptureFailure('InvalidInput');
  await write(db, sql.sql('item-insert'), [scope, session, external, id, itemType, jsonText(raw)]);
}
async function sessionStatus(store: AppStore, sql: CaptureResources, scope: string, session: string): Promise<JsonValue> {
  let db; try {db = await store.connection();} catch (cause) {throw CaptureFailure.from(cause);}
  try {
    const row = (await textRows(db.raw, sql.sql('status-receipt'), [scope, session], 1, true))[0]; if (row === undefined) throw new CaptureFailure('NotFound');
    const attachments = (await textRows(db.raw, sql.sql('status-attachments'), [scope, session], 1, false)).map(row => decodeReceipt(sqlText(row[0])));
    return {sessionID: session, receipt: decodeReceipt(sqlText(row[0])), attachments};
  } finally {await db.close();}
}
export function jsonStringField(value: JsonValue, key: string): string | null {return isJsonObject(value) && typeof value[key] === 'string' ? value[key] as string : null;}
// Node SQL adapter for the original fixed browser-capture statements. First-row queries do not inspect later rows.
export async function textRows(db: Connection, sql: string, args: readonly (string | null)[], columns: number, first: boolean): Promise<string[][]> {
  let statement;
  try {
    statement = await db.prepare(sql); await statement.bind([...args]); const rows: string[][] = [];
    for (;;) {const row = await statement.get({rowMode: 'array'}); if (row === undefined) break;
      if (!Array.isArray(row) || row.length < columns) throw new Error('invalid_column_type'); const fields: string[] = [];
      for (let i = 0; i < columns; i++) {const field: unknown = row[i]; if (typeof field !== 'string' || !field.isWellFormed()) throw new Error('invalid_column_type'); fields.push(field);} rows.push(fields); if (first) break;
    } return rows;
  } catch (cause) {throw CaptureFailure.from(cause);} finally {await statement?.finalize();}
}
export async function write(db: Connection, sql: string, args: readonly (string | null)[]): Promise<void> {try {await db.run(sql, ...args);} catch (cause) {throw CaptureFailure.from(cause);}}
