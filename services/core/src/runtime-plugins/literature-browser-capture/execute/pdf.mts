import {text as sqlText} from '../../../storage/sql-values.mts';
// Original browser-capture execute/pdf.rs. Byte publication cleanup borrows the same transaction owner.
import {randomUUID} from 'node:crypto';
import type {PreparedCaptureAttachmentV1, PreparedStandaloneCaptureV1} from '@research-assistant/workbench-backend-sdk/browser-capture';
import type {CatalogAttachment} from '@research-assistant/workbench-backend-sdk/catalog';
import type {JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import type {AppStore} from '../../../storage/app-store.mts';
import type {Connection} from '../../../storage/connection.mts';
import type {DatabaseGuard} from '../../../data-interface/database.mts';
import {attachSource} from '../../literature-attachments/execute.mts';
import {AttachmentFailure} from '../../literature-attachments/failure.mts';
import {saveInTransaction} from '../../literature-catalog/save.mts';
import type {CaptureResources} from '../resources.mts';
import {CaptureFailure} from '../failure.mts';
import {storedReceipt, decodeReceipt, insertSession, finishSession, recordItem, savePlan, textRows, write, jsonText, jsonStringField, type CaptureStorage} from '../execute.mts';
import * as transaction from './transaction.mts';
export async function saveAttachment(store: AppStore, resources: CaptureStorage, scope: string, plan: PreparedCaptureAttachmentV1, bytes: Uint8Array): Promise<JsonValue> {
  let content; try {content = await store.contentWrite();} catch (cause) {throw CaptureFailure.from(cause);}
  try {
    let db; try {db = await store.connection();} catch (cause) {throw CaptureFailure.from(cause);}
    try {
      const saved = await attachmentReceipt(db.raw, resources.sql, scope, plan); if (saved !== undefined) return saved;
      const row = (await textRows(db.raw, resources.sql.sql('active-parent'), [scope, plan.sessionId, plan.parentExternalId], 1, true))[0]; if (row === undefined) throw new CaptureFailure('NotFound'); const id = sqlText(row[0]);
      try {await store.ensureContentImportCapacity(BigInt(bytes.length));} catch (cause) {throw CaptureFailure.from(cause);}
      return await pdfTransaction(store, db, bytes, async tx => {
        const attachment = await importPdf(store, tx, resources, id, plan, bytes), receipt = {id: plan.originalId, itemID: id, attachmentID: attachment.id, contentSha256: attachment.contentSha256, byteSize: attachment.byteSize};
        await recordAttachment(tx, resources.sql, scope, plan, receipt); return receipt;
      });
    } finally {await db.close();}
  } finally {content.release();}
}
export async function saveStandalone(store: AppStore, resources: CaptureStorage, scope: string, plan: PreparedStandaloneCaptureV1, bytes: Uint8Array): Promise<JsonValue> {
  let content; try {content = await store.contentWrite();} catch (cause) {throw CaptureFailure.from(cause);}
  try {
    let db; try {db = await store.connection();} catch (cause) {throw CaptureFailure.from(cause);}
    try {
      const attachmentPlan = plan.attachment, saved = await storedReceipt(db.raw, resources.sql, scope, attachmentPlan.sessionId, attachmentPlan.requestSha256); if (saved !== undefined) return saved;
      try {await store.ensureContentImportCapacity(BigInt(bytes.length));} catch (cause) {throw CaptureFailure.from(cause);}
      return await pdfTransaction(store, db, bytes, async tx => {
        await insertSession(tx, resources.sql, scope, attachmentPlan.sessionId, 'standalone', attachmentPlan.metadataJson, attachmentPlan.requestSha256);
        const prepared = savePlan(plan.save), id = randomUUID(); try {await saveInTransaction(tx, resources.catalog, prepared, id);} catch (cause) {throw CaptureFailure.from(cause);}
        await recordItem(tx, resources.sql, scope, attachmentPlan.sessionId, 'standalone', id, plan.raw);
        await write(tx, resources.sql.sql('provenance-source'), [id, jsonText(plan.sourceReference)]);
        const attachment = await importPdf(store, tx, resources, id, attachmentPlan, bytes), receipt = {sessionID: attachmentPlan.sessionId, itemID: id, attachmentID: attachment.id, contentSha256: attachment.contentSha256, byteSize: attachment.byteSize, canRecognize: false, metadataPending: true};
        await recordAttachment(tx, resources.sql, scope, attachmentPlan, receipt); await finishSession(tx, resources.sql, scope, attachmentPlan.sessionId, receipt); return receipt;
      });
    } finally {await db.close();}
  } finally {content.release();}
}
async function pdfTransaction(store: AppStore, db: DatabaseGuard, bytes: Uint8Array, operation: (tx: Connection) => Promise<JsonValue>): Promise<JsonValue> {
  const objects = store.pdfObjects(), checkpoint = await objects.checkpointPdfBytes(bytes);
  try {return await transaction.run(db, operation);} catch (cause) {await objects.inSnapshot(db.raw).cleanupUnregisteredAfterError(checkpoint); throw cause;}
}
async function attachmentReceipt(db: Connection, sql: CaptureResources, scope: string, plan: PreparedCaptureAttachmentV1): Promise<JsonValue | undefined> {
  const row = (await textRows(db, sql.sql('attachment-receipt'), [scope, plan.sessionId, plan.externalId], 2, true))[0]; if (row === undefined) return undefined;
  if (row[0] !== plan.requestSha256) throw new CaptureFailure('Conflict'); return decodeReceipt(sqlText(row[1]));
}
async function importPdf(store: AppStore, tx: Connection, resources: CaptureStorage, id: string, plan: PreparedCaptureAttachmentV1, bytes: Uint8Array): Promise<CatalogAttachment> {
  let staged; try {staged = await store.pdfObjects().stagePdfBytes(bytes);} catch {throw new CaptureFailure('Storage');}
  try {
    let attachment;
    try {attachment = await attachSource(tx, store, resources.attachments, id, staged);} catch (cause) {if (!(cause instanceof AttachmentFailure)) throw cause; throw cause.code === 'not_found' ? new CaptureFailure('NotFound') : cause.code === 'invalid_input' ? new CaptureFailure('InvalidInput') : new CaptureFailure('Technical', cause.message);}
    await write(tx, resources.sql.sql('attachment-label'), [attachment.id, plan.displayName, plan.sourceUrl]); return {...attachment, displayName: plan.displayName};
  } finally {await staged[Symbol.asyncDispose]();}
}
async function recordAttachment(db: Connection, sql: CaptureResources, scope: string, plan: PreparedCaptureAttachmentV1, receipt: JsonValue): Promise<void> {
  await write(db, sql.sql('attachment-insert'), [scope, plan.sessionId, plan.externalId, jsonStringField(receipt, 'itemID'), jsonStringField(receipt, 'attachmentID'), plan.requestSha256, plan.metadataJson, jsonStringField(receipt, 'contentSha256'), jsonText(receipt)]);
}
