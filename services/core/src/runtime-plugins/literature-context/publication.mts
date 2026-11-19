// Original context/publication.rs. Recheck and protection precede the original repair and insert transactions.
import {isDeepStrictEqual} from 'node:util';
import type {DataValue} from '@research-assistant/workbench-backend-sdk/data';
import type {SnapshotProjectionV1} from '@research-assistant/workbench-backend-sdk/paper-context';
import {encodeCanonicalJsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {AiError} from '../../ai/error.mts';
import {ReadingSupportError} from '../../ai/reading-support.mts';
import type {PaperContextSnapshot} from '../../ai/paper-reading-contracts.mts';
import {Flow} from '../../ai/structured-resource-validation/flow.mts';
import type {Connection} from '../../storage/connection.mts';
import {BoundaryError, BoundaryFailure, OwnedTransaction, confirmWith, settleWith, type Outcome} from '../../hbs-storage/boundary.mts';
import {PluginDataError, writeIn} from '../../data-interface/plugin-resources.mts';
import {PaperContextResources, text, type SnapshotCapture} from '../literature-context.mts';
import {ProtectionError, snapshotIsProtected} from './integrity.mts';
import {Resource as R} from './specs.mts';
import {RegionsSerde, CharspanSerde} from './snapshot.mts';
import * as failure from './failure.mts';
export async function applySnapshot(owner: PaperContextResources, db: Connection, paper: string, projection: SnapshotProjectionV1, captured: SnapshotCapture, existingDigest: string | null): Promise<PaperContextSnapshot> {
  if (!isDeepStrictEqual(await owner.captureSnapshot(db, projection), captured)) throw failure.changed(); let repaired = false;
  if (captured.existing !== null) {
    const existing = captured.existing; if (existingDigest === null) throw failure.invalid('论文上下文快照缺少本次校验结果。'); if (existingDigest === existing.contextHash) return existing;
    let protected_; try {protected_ = await snapshotIsProtected(db, existing.id);} catch (cause) {if (!(cause instanceof ProtectionError)) throw cause; if (cause.kind === 'Database') throw failure.sql(cause.original, 'source-read'); if (!(cause.original instanceof ReadingSupportError)) throw cause.original; throw failure.ai(cause.original.intoAiError());}
    if (protected_) throw failure.invalid('已引用的论文快照校验失败，请重新解析当前 PDF 后重试');
    await transaction(db, async tx => {for (const id of [R.SnapshotRepairDeleteItems, R.SnapshotRepairDeleteAttachments, R.SnapshotRepairDeleteHeader]) await write(owner, tx, id, [text(existing.id)]);}); repaired = true;
  }
  try {await transaction(db, async tx => {
    await write(owner, tx, R.SnapshotPersistInsertHeader, [text(projection.snapshotId), text(paper), text(projection.contextHash), {kind: 'integer', value: projection.contextSchemaVersion}]);
    for (const attachment of projection.attachments) await write(owner, tx, R.SnapshotPersistInsertAttachment, [text(projection.snapshotId), {kind: 'integer', value: attachment.ordinal}, text(attachment.attachmentId), text(attachment.contentSha256), text(attachment.parseRunId)]);
    for (const item of projection.items) {
      let regions; try {regions = Buffer.from(RegionsSerde.encode(item.regions)).toString('utf8');} catch {throw failure.original(new AiError('TemporaryUnavailable'));}
      let charspan: DataValue = {kind: 'null', value: null}; if (item.charspan !== null) {let value: string; try {value = Buffer.from(CharspanSerde.encode(item.charspan)).toString('utf8');} catch {value = '[]';} charspan = text(value);}
      await write(owner, tx, R.SnapshotPersistInsertItem, [text(projection.snapshotId), text(item.id), text(item.attachmentId), text(item.contentSha256), text(item.parseRunId), text(item.rawRef), text(item.kind), optional(item.label), item.pageIndex === null ? {kind: 'null', value: null} : {kind: 'integer', value: BigInt(item.pageIndex)}, text(regions), charspan, optional(item.sourceTextHash), optional(item.text), item.tableJson === null ? {kind: 'null', value: null} : text(Buffer.from(encodeCanonicalJsonValue(item.tableJson.some)).toString('utf8')), optional(item.imageContentSha256)]);
    }
  });} catch (cause) {if (cause instanceof BoundaryFailure && repaired && cause.outcome !== 'unknown') cause.outcome = 'committed'; throw cause;}
  try {return await owner.loadSnapshot(db, projection.snapshotId);} catch (cause) {if (cause instanceof BoundaryFailure) throw new BoundaryFailure(cause.failure, 'postcommit-read', 'committed', cause.rollbackError); throw cause;}
}
async function write(owner: PaperContextResources, tx: Connection, id: R, args: DataValue[]): Promise<void> {try {await writeIn(tx, owner.resource(id), owner.call(id, args));} catch (cause) {if (!(cause instanceof PluginDataError)) throw cause; const error = failure.data(cause); throw new BoundaryFailure(error.failure, 'write', error.outcome, error.rollbackError);}}
async function transaction(db: Connection, operation: (tx: Connection) => Promise<void>): Promise<void> {
  let tx; try {tx = await OwnedTransaction.begin(db);} catch (cause) {throw failure.sql(cause, 'begin');}
  let result: Outcome<void, Flow<AiError, never>>;
  try {try {await operation(db); result = {ok: true, value: undefined};} catch (cause) {if (!(cause instanceof BoundaryFailure)) throw cause; result = {ok: false, error: Flow.fail(cause.failure)};}
    const settled = await settleWith(tx, result, 'write', true, true, cause => AiError.fromDatabase(cause instanceof Error ? cause : new Error(String(cause))), () => new AiError('TemporaryUnavailable'));
    try {confirmWith(db, settled, true, () => new AiError('TemporaryUnavailable'));} catch (cause) {if (!(cause instanceof BoundaryError)) throw cause; if (cause.kind !== 'failure') throw new Error('fixed snapshot writes never suspend'); throw cause.failure;}
  } finally {await tx[Symbol.asyncDispose]();}
}
function optional(value: string | null): DataValue {return value === null ? {kind: 'null', value: null} : text(value);}
