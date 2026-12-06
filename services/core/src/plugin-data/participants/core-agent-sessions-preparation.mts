import {decodeJsonValue, encodeCanonicalJsonValue, encodeJsonValue, type JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {UserInputSerde} from '@research-assistant/workbench-backend-sdk/agent-shapes';
import {SubmissionInputSerde, type SubmissionImage} from '@research-assistant/agent-core/submission';
import {assembleContextText, ContextIdentity} from '@research-assistant/agent-core/context';
import type {ReadFence} from '@research-assistant/data-runtime';
import * as receipts from '../../data-interface/sql-immediate/receipts.mts';
import {SqlImmediateDiagnostic, SqlImmediateFailure} from '../../data-interface/sql-immediate/types.mts';
import {PaperReadingImages} from '../../ai/reading-support.mts';
import * as submissions from '../../agent/repository/submissions.mts';
import {SqlRepositoryError} from '../../agent/repository/sql-error.mts';
import {freezeGrants} from '../../agent/skills/steering.mts';
import {validateMentions} from '../../agent/skills/injection.mts';
import * as instructionTrust from '../../agent/repository/instruction-trust.mts';
import {checkPrepareIn as checkCompactionPrepareIn, freezeIn as freezeCompactionIn} from '../../agent/writing-submission/compaction.mts';
import {WritingSubmissionError} from '../../agent/writing-submission.mts';
import {requireUnclaimed} from '../../agent/repository/input-queue/handoff-guard.mts';
import {Snapshot, load as loadQueue} from '../../agent/repository/input-queue.mts';
import type {InputQueue} from '@research-assistant/agent-core/input-queue';
import {prepareResolvedPreviewIn} from '../../agent/repository/input-queue/preview.mts';
import {ResourceSerde} from '../../agent/context-session/sources.mts';
import * as grants from '../../agent/context-session/resource-grants.mts';
import {Error as SourcesError} from '../../agent/context-session/error.mts';
import {contextScope} from '../../agent/writing-resources.mts';
import {ContextTextSerde, SubmissionError} from '@research-assistant/agent-core/submission';
import {ParticipantError, requirePayloadObject, requirePayloadString, optionalPayloadString, type ParticipantContext, type ParticipantAction} from './index.mts';

/** How a package that provides a kind of session prepares a submission of that
 * kind in its own transaction (plan 5.18, third step, third item). Core keeps the
 * records and settles them here: the receipt of the preparation with its epoch, the
 * submission with its image manifest, and the turn's grants. The package decides
 * everything else — the scope and the sources — itself.
 *
 * A failure is reported with the code of its class (`invalid`, `conflict`, `corrupt`
 * or `unavailable`) and, as details, the fields Core's own SQL operations report
 * besides its code — `operationId`, `epoch`, `sqlFence`, `phase`, `safeCause`,
 * `sqliteCode` and `sqliteExtendedCode`; the declared code names the class, because
 * Core does not pass a `code` key of a package's details back to the package.
 * `phase` is the caller's name for its step. A failure of the SQL layer is reported at
 * the step of what failed, named after the caller's step: `<phase>-record` for the
 * record, `<phase>-materialize` for the compaction check the host ran inside its own
 * materialization — with `sql_registration_failed` and the codes SQLite gave, as the
 * host's own admission SQL reported them. The refusals of a record's content keep the
 * participant's names (`submission_*`) at the caller's step; the names a kind's
 * preparation gave the same refusals are its package's to state. */

const CODES = {invalid: 'DATA_SQL_INVALID', conflict: 'DATA_SQL_OPERATION_CONFLICT', corrupt: 'DATA_SQL_CORRUPT', unavailable: 'DATA_SQL_UNAVAILABLE'} as const;
type SqlClass = keyof typeof CODES;
type Field = {readonly [key: string]: JsonValue};

const invalidInput = (message: string): ParticipantError => new ParticipantError('invalid_input', message);
const object = (value: JsonValue | undefined, message: string): Field => {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) throw invalidInput(message);
  return value as Field;
};
const text = (value: JsonValue | undefined, message: string): string => {
  if (typeof value !== 'string') throw invalidInput(message);
  return value;
};
const list = (record: Field, field: string, message: string): readonly JsonValue[] => {
  const value = record[field];
  if (!Array.isArray(value)) throw invalidInput(message);
  return value;
};
function failure(kind: SqlClass, context: ParticipantContext, operationId: string, phase: string, safeCause: string, sqlite: {code: string | null; extended: number | null} = {code: null, extended: null}): ParticipantError {
  return new ParticipantError(kind, '提交准备的记录未能结算。', {code: CODES[kind], operationId, epoch: context.fence?.epoch ?? null,
    sqlFence: context.fence?.position.toString() ?? null, phase, safeCause, sqliteCode: sqlite.code, sqliteExtendedCode: sqlite.extended});
}
/** The compaction part of a writing preparation, as the package relays it: Core's own
 * queue check before the record is written, and the revision frozen after it. Absent
 * for the other kinds. */
function compactionOf(record: Field): bigint | null {
  if (record.compaction === undefined) return null;
  const value = object(record.compaction, '压缩准备无效。').expectedRevision;
  if (value === null || value === undefined) return null;
  if (typeof value !== 'string' || !/^-?[0-9]+$/u.test(value)) throw invalidInput('压缩期望修订无效。');
  const revision = BigInt(value);
  if (revision < 0n) throw invalidInput('压缩期望修订无效。');
  return revision;
}
/** A failure of the SQL layer with its evidence: unavailable, `sql_registration_failed`, and
 * SQLite's codes read from the driver's error as the host's own SQL operations read them. */
function storage(context: ParticipantContext, operationId: string, phase: string, cause: unknown): ParticipantError {
  const evidence = SqlImmediateDiagnostic.forOperation(operationId, context.fence, phase, 'sql_registration_failed').sqlite(cause);
  return failure('unavailable', context, operationId, phase, evidence.safeCause, {code: evidence.sqliteCode, extended: evidence.sqliteExtendedCode});
}
/** The refusal of the compaction check, as the writing session's own classification stated
 * it while the host materialized the submission itself: at the materialization step of the
 * caller's (`<phase>-materialize`) — a changed or refused request with the cause that
 * classification named, anything else a failure to prepare, a failure of the records one of
 * the SQL layer. */
function fromCompaction(context: ParticipantContext, requestId: string, phase: string, cause: unknown): unknown {
  if (!(cause instanceof WritingSubmissionError)) return cause;
  const original = cause.original, code = original !== null && typeof original === 'object' && 'code' in original ? String((original as Field).code) : '';
  const step = phase + '-materialize';
  if (cause.kind === 'Sql') return storage(context, requestId, step, original);
  return failure(code === 'Conflict' ? 'conflict' : code === 'InvalidInput' ? 'invalid' : 'unavailable', context, requestId, step,
    code === 'Conflict' ? 'writing_input_changed' : code === 'InvalidInput' ? 'writing_input_invalid' : 'writing_preparation_unavailable');
}
/** The selections of a preparation that are outside the calling package's own kind, as
 * the shared engine of the context session materializes them (their registry is the
 * later step; until then the engine reads Core's tables). A selection of the package's
 * own kind is its to materialize, and is refused here. One the engine cannot see is
 * skipped, as the host's own flow skips it. */
function selectionsOf(record: Field): readonly JsonValue[] {
  const value = record.resources;
  if (!Array.isArray(value) || value.length > 32) throw invalidInput('上下文选择无效。');
  return value;
}
/** The SQL layer's own failure, in the shape a package reports back. */
function fromSql(context: ParticipantContext, cause: unknown): unknown {
  if (!(cause instanceof SqlImmediateFailure)) return cause;
  const detail = cause.diagnostic();
  if (detail === undefined) return invalidInput('提交准备标识无效。');
  const kind = cause.kind === 'Invalid' || cause.kind === 'Domain' ? 'invalid' : cause.kind === 'Conflict' ? 'conflict' : cause.kind === 'Corrupt' ? 'corrupt' : 'unavailable';
  return failure(kind, context, detail.operationId, detail.phase, detail.safeCause, {code: detail.sqliteCode, extended: detail.sqliteExtendedCode});
}
/** The identity of a preparation's receipt, as Core computed it and the package relays. */
function receiptIdentity(record: Field) {
  const operationId = text(record.operationId, '准备标识无效。'), kind = text(record.family, '准备种类无效。');
  const version = record.version, fingerprint = text(record.fingerprint, '准备指纹无效。');
  if (typeof version !== 'number' || !Number.isInteger(version) || version <= 0 || !/^[0-9a-f]{64}$/u.test(fingerprint)) throw invalidInput('准备标识无效。');
  return {identity: {operationId, kind, version, fingerprint: Buffer.from(fingerprint, 'hex')}, operationId};
}
function fenceOf(context: ParticipantContext): ReadFence {
  if (context.fence === undefined) throw new ParticipantError('data_unmanaged', '数据库没有受管理的日志，无法结算提交准备。');
  return context.fence;
}
/** The submission Core stored for a request, decoded; null when there is none. One that
 * cannot be read is a failure to read, and one that does not decode a corrupt record. */
async function savedSubmission(context: ParticipantContext, conversationId: string, requestId: string, operationId: string, phase: string) {
  try {return await submissions.read(context.db, conversationId, requestId);}
  catch (cause) {
    if (!(cause instanceof SqlRepositoryError)) throw cause;
    throw failure(cause.kind === 'Sql' ? 'unavailable' : 'corrupt', context, operationId, cause.kind === 'Sql' ? phase + '-read' : phase,
      cause.kind === 'Sql' ? 'sql_registration_failed' : 'submission_record_invalid');
  }
}

type Conversation = (context: ParticipantContext, conversationId: string) => Promise<unknown>;
/** The image manifest Core stored for a request; it fails when the manifest does not read as one. */
type Images = (context: ParticipantContext, conversationId: string, requestId: string) => Promise<unknown>;
export function coreAgentSessionsPreparationActions(conversation: Conversation, images: Images): Readonly<Record<string, ParticipantAction>> {
  return {
    /** Whether a preparation is settled under its identity, with the epoch and fence
     * of its receipt. `receipt` is false when nothing is. With a receipt, the record
     * Core keeps must be the one the request prepared: it exists, keeps the request's
     * text and input, its image manifest reads, and its turn has its grants. Without
     * one, and only when the caller asks (`records`), Core also states what its own
     * records hold for the request — `record`, a submission, and `orphaned`, an image
     * manifest without one — because the package cannot read them and they are its to judge. */
    lookupPreparation: {
      access: 'read',
      async handle(context, payload) {
        const record = requirePayloadObject(payload, '准备记录查询请求无效。');
        const {identity, operationId} = receiptIdentity(record);
        const conversationId = text(record.conversationId, '会话标识无效。'), requestId = text(record.requestId, '提交标识无效。');
        const expectedEpoch = optionalPayloadString(record, 'expectedEpoch', '纪元标识无效。');
        const requestText = text(record.text, '提交文本无效。'), userInput = list(record, 'userInput', '提交输入无效。');
        const phase = text(record.phase, '阶段名称无效。');
        const records = record.records ?? false;
        if (typeof records !== 'boolean') throw invalidInput('准备记录查询请求无效。');
        const db = context.db, fence = fenceOf(context);
        await conversation(context, conversationId);
        try {
          if (expectedEpoch !== null && expectedEpoch !== fence.epoch) throw failure('conflict', context, operationId, phase + '-epoch', 'data_epoch_changed');
          await receipts.checkState(db, operationId, fence, phase);
          await receipts.checkCrossKind(db, operationId, fence, phase);
          const receipt = await receipts.lookup(db, identity, fence, phase);
          if (receipt === undefined && !records) return {epoch: fence.epoch, sqlFence: fence.position.toString(), receipt: false};
          const saved = await savedSubmission(context, conversationId, requestId, operationId, phase);
          if (receipt === undefined) {
            let orphaned: unknown;
            try {orphaned = (await db.get('select exists(select 1 from agent_submission_images where conversation_id = ?1 and request_id = ?2) as present', conversationId, requestId))?.present;}
            catch {throw failure('unavailable', context, operationId, phase + '-read', 'sql_registration_failed');}
            return {epoch: fence.epoch, sqlFence: fence.position.toString(), receipt: false, record: saved !== null, orphaned: Boolean(orphaned)};
          }
          if (saved === null) throw failure('corrupt', context, operationId, phase, 'submission_record_missing');
          try {await images(context, conversationId, requestId);}
          catch {throw failure('corrupt', context, operationId, phase, 'submission_result_invalid');}
          const input = saved.input.userInput.map(value => decodeJsonValue(UserInputSerde.encode(value)));
          let present: unknown;
          try {present = (await db.get('select exists(select 1 from agent_turn_resource_grants where turn_id=?1) as present', saved.turn_id))?.present;}
          catch {throw failure('unavailable', context, operationId, phase + '-grants', 'sql_registration_failed');}
          if (saved.input.text !== requestText || !Buffer.from(encodeCanonicalJsonValue(input)).equals(Buffer.from(encodeCanonicalJsonValue(userInput))) || !Boolean(present)) {
            throw failure('corrupt', context, operationId, phase, 'submission_result_invalid');
          }
          return {epoch: receipt.epoch, sqlFence: receipt.sqlFence.position.toString(), receipt: true};
        } catch (cause) {throw fromSql(context, cause);}
      },
    },
    /** The submission a package prepared, in the caller's transaction: the host's
     * part of the record (`host`, a submission input whose sources are empty) with the
     * sources the package selected (`context`), the image manifest of the content
     * objects they name (`images`), and the turn's grants. `identity` is the identity
     * of the assembled context. Answers the turn and the context snapshot of the record. */
    insertSubmission: {
      access: 'write',
      async handle(context, payload) {
        const record = requirePayloadObject(payload, '提交写入请求无效。');
        const conversationId = text(record.conversationId, '会话标识无效。'), requestId = text(record.requestId, '提交标识无效。');
        const host = object(record.host, '提交的宿主部分无效。'), sources = list(record, 'context', '提交的来源无效。');
        const images = list(record, 'images', '提交的图像无效。').map(value => {
          const image = object(value, '提交的图像无效。');
          return {sourceId: text(image.sourceId, '图像来源无效。'), contentSha256: text(image.contentSha256, '图像内容标识无效。')};
        });
        // The parts of the record the package materializes in its own kind: the workspace
        // instruction layers, their configuration, the workspace skills it selected and
        // their prompts. The host's frozen application facts come in `host`; the two are
        // merged before the record decodes, and the decode validates both.
        const declared: {[field: string]: JsonValue} = {};
        for (const field of ['instructions', 'instructionConfigs', 'skills', 'skillInstructions'] as const) {
          const value = record[field];
          if (value === undefined) continue;
          if (!Array.isArray(value)) throw invalidInput('提交的包侧记录无效。');
          const current = host[field];
          declared[field] = [...(Array.isArray(current) ? current : []), ...value];
        }
        const scope = object(record.identity, '上下文标识无效。');
        const identity = {scope: text(scope.scope, '上下文范围无效。'), resourceId: text(scope.resourceId, '上下文资源无效。'), revision: text(scope.revision, '上下文版本无效。')};
        const phase = text(record.phase, '阶段名称无效。');
        const db = context.db, compaction = compactionOf(record);
        await conversation(context, conversationId);
        let input;
        try {input = SubmissionInputSerde.decode(encodeJsonValue({...host, ...declared, context: sources}));}
        catch {throw failure('invalid', context, requestId, phase, 'submission_input_invalid');}
        if (input.context.length === 0 && images.length === 0) throw failure('invalid', context, requestId, phase, 'submission_empty');
        // A writing preparation that continues queued compaction: Core's own queue check, before the record is written.
        if (compaction !== null) try {await checkCompactionPrepareIn(db, conversationId, requestId, input.text, compaction);}
        catch (cause) {throw fromCompaction(context, requestId, phase, cause);}
        try {assembleContextText(ContextIdentity.new(identity.scope, identity.resourceId, identity.revision), requestId, input.context);}
        catch {throw failure('invalid', context, requestId, phase, 'submission_context_invalid');}
        // The mentions of the input name only tools the host approves for this turn.
        try {await validateMentions(context.store, db, input.userInput, input.context);}
        catch (cause) {
          const kind = cause !== null && typeof cause === 'object' && 'kind' in cause ? String(cause.kind) : '';
          throw failure(kind === 'InvalidInput' ? 'invalid' : kind === 'Conflict' ? 'conflict' : 'unavailable', context, requestId, phase, kind === 'InvalidInput' ? 'submission_mentions_invalid' : kind === 'Conflict' ? 'submission_mentions_conflict' : 'submission_mentions_unavailable');
        }
        // The images are objects of the host's content store, read by their hash.
        const bytes: SubmissionImage[] = [];
        try {
          const objects = new PaperReadingImages(db, context.store);
          for (const image of images) {const stored = await objects.read(image.contentSha256); bytes.push({source_id: image.sourceId, media_type: stored.mimeType, sha256: image.contentSha256, bytes: stored.bytes});}
        } catch {throw failure('unavailable', context, requestId, phase, 'submission_images_unavailable');}
        let saved;
        try {saved = await submissions.insertWithImagesSql(db, conversationId, requestId, input, bytes);}
        catch (cause) {
          // A failure of the SQL layer keeps its evidence at the record's own step (`<phase>-record`); a record the request cannot carry is a refusal of the request.
          if (cause instanceof SqlRepositoryError && cause.kind === 'Sql') throw storage(context, requestId, phase + '-record', cause.original);
          const refused = cause instanceof SqlRepositoryError ? cause.original : cause;
          const code = refused instanceof SubmissionError ? refused.code : '';
          throw failure(code === 'InvalidInput' ? 'invalid' : code === 'Conflict' ? 'conflict' : 'unavailable', context, requestId, phase, code === 'InvalidInput' ? 'submission_input_invalid' : code === 'Conflict' ? 'submission_conflict' : 'submission_unavailable');
        }
        try {await freezeGrants(db, context.store, saved);} catch {throw failure('unavailable', context, requestId, phase, 'submission_grants_unavailable');}
        if (compaction !== null) try {await freezeCompactionIn(db, saved, compaction);}
        catch (cause) {throw fromCompaction(context, requestId, phase, cause);}
        return {turnId: saved.turn_id, contextSnapshotId: saved.context_snapshot_id};
      },
    },
    /** The trust Core keeps for a resource's instruction workspace: the state of its record
     * (null when there is none), which the package matches against the workspace identity it
     * reads itself. The package's own scope check precedes this read; the participant reads
     * the record alone. */
    readInstructionTrust: {
      access: 'read',
      async handle(context, payload) {
        const record = requirePayloadObject(payload, '信任读取请求无效。');
        const resource = requirePayloadString(record, 'resourceId', '资源标识无效。');
        const phase = optionalPayloadString(record, 'phase', '阶段名称无效。') ?? 'instruction-trust';
        let state;
        try {state = await instructionTrust.read(context.db, resource, {resource});}
        catch (cause) {
          if (cause instanceof instructionTrust.TrustError) throw failure('unavailable', context, resource, phase, 'instruction_trust_unavailable');
          throw cause;
        }
        if (state === null) return {trust: null};
        return {trust: {revision: state.revision.toString(), granted: state.granted, canonicalPath: state.canonical_path,
          device: state.device.toString(), inode: state.inode.toString()}};
      },
    },
    /** The context of the selections the package cannot read itself (see `selectionsOf`). */
    materializeContext: {
      access: 'read',
      async handle(context, payload) {
        const record = requirePayloadObject(payload, '上下文物化请求无效。');
        const resource = requirePayloadString(record, 'resourceId', '资源标识无效。');
        const phase = optionalPayloadString(record, 'phase', '阶段名称无效。') ?? 'context';
        const rows: JsonValue[] = [];
        try {
          for (const selection of selectionsOf(record)) {
            const decoded = ResourceSerde.decode(encodeJsonValue(selection));
            if ((decoded.kind === 'manuscript' || decoded.kind === 'manuscriptFile') && decoded.resourceId === resource) throw invalidInput('上下文选择无效。');
            try {for (const row of await grants.grantsWithScope(context.db, [decoded], contextScope(context.store.writingResourceSource() ?? null, null))) rows.push(decodeJsonValue(ContextTextSerde.encode(row)));}
            catch (cause) {if (cause instanceof SourcesError && cause.kind === 'SourceUnavailable') continue; throw cause;}
          }
        } catch (cause) {
          if (cause instanceof SubmissionError) throw failure('invalid', context, resource, phase, 'context_selection_invalid');
          if (cause instanceof ParticipantError) throw cause;
          throw failure('unavailable', context, resource, phase, 'context_selection_unavailable');
        }
        return {sources: rows};
      },
    },
    /** The queue bookkeeping of a preview preparation the package materialized: the fresh
     * check of the queue, the submission and its queue records, the grants, and the queue
     * receipt row. The input arrives from the package; the identity bytes of the queue's
     * own receipt family are Core's to compute and Core alone writes them. */
    settleQueuePreview: {
      access: 'write',
      async handle(context, payload) {
        const record = requirePayloadObject(payload, '队列预览结算请求无效。');
        const conversationId = requirePayloadString(record, 'conversationId', '会话标识无效。');
        const requestId = requirePayloadString(record, 'requestId', '提交标识无效。');
        const inputId = requirePayloadString(record, 'inputId', '输入项标识无效。');
        const phase = requirePayloadString(record, 'phase', '阶段名称无效。');
        const revisionText = requirePayloadString(record, 'expectedQueueRevision', '队列期望修订无效。');
        const revision = BigInt(revisionText);
        const queuedUserInput = Array.isArray(record.queuedUserInput) ? record.queuedUserInput : [];
        let input;
        try {input = SubmissionInputSerde.decode(encodeJsonValue(record.input as never));}
        catch {throw new ParticipantError('invalid_input', '提交输入无效。');}
        const db = context.db;
        try {
          await requireUnclaimed(db, conversationId, inputId);
          const load = await db.get('select result_json from agent_input_queues where conversation_id=?1', [conversationId]);
          void load;
          const queue = await loadQueue(db, conversationId);
          const next = queue.apply(revision, {kind: 'prepare', id: inputId});
          const [savedRecord, nextQueue] = await prepareResolvedPreviewIn(db, conversationId, requestId, revision, inputId, input, queuedUserInput as never);
          try {await import('../../agent/skills/steering.mts').then(async steering => {await steering.freezeGrants(db, context.store, savedRecord);});}
          catch {throw new ParticipantError('storage_error', '授权冻结失败。');}
          const json = Buffer.from(Snapshot.encode(nextQueue)).toString('utf8');
          await db.run('insert into agent_input_queue_receipts(request_id,conversation_id,command_json,result_json) values(?1,?2,?3,?4)', [requestId, conversationId, '{}', json]);
          void next;
          return {queueJson: json, turnId: savedRecord.turn_id};
        } catch (cause) {
          if (cause instanceof ParticipantError) throw cause;
          throw new ParticipantError('unavailable', '队列预览结算失败。');
        }
      },
    },
    /** The queue bookkeeping of a queued compaction the package materialized: the fresh
     * check of the queue, the compaction revision check, the submission's queue records,
     * the compaction freeze, the grants, and the queue receipt rows. The input arrives from
     * the package; the identity bytes of the queue's receipt families are Core's to compute. */
    settleQueuedCompaction: {
      access: 'write',
      async handle(context, payload) {
        const record = requirePayloadObject(payload, '排队压缩结算请求无效。');
        const conversationId = requirePayloadString(record, 'conversationId', '会话标识无效。');
        const requestId = requirePayloadString(record, 'requestId', '提交标识无效。');
        const inputId = requirePayloadString(record, 'inputId', '输入项标识无效。');
        const phase = requirePayloadString(record, 'phase', '阶段名称无效。');
        const revisionText = requirePayloadString(record, 'expectedQueueRevision', '队列期望修订无效。');
        const revision = BigInt(revisionText);
        const expectedRevisionText = optionalPayloadString(record, 'expectedRevision', '压缩期望修订无效。');
        const expectedRevision = expectedRevisionText === null ? null : BigInt(expectedRevisionText);
        let input;
        try {input = SubmissionInputSerde.decode(encodeJsonValue(record.input as never));}
        catch {throw new ParticipantError('invalid_input', '提交输入无效。');}
        const db = context.db;
        try {
          await requireUnclaimed(db, conversationId, inputId);
          const queue = await loadQueue(db, conversationId);
          const head = queue.nextInput();
          if (queue.revision() !== revision || head === null || head.id !== inputId) throw new ParticipantError('conflict', '队列状态不匹配。');
          if (await db.get('select request_id from agent_queue_submission_origins where conversation_id=?1 and input_id=?2 and request_id=?3', [conversationId, inputId, requestId]) !== undefined) throw new ParticipantError('conflict', '输入项已被占用。');
          const actual = BigInt(String((await db.get('select durable_count from agent_conversations where id=?1', [conversationId]))?.durable_count ?? 0n));
          if (actual !== revision) throw new ParticipantError('conflict', '队列修订不匹配。');
          const next = queue.apply(revision, {kind: 'prepare', id: inputId});
          let savedRecord;
          try {savedRecord = await (await import('../../agent/repository/submissions.mts')).read(db, conversationId, requestId);} catch {throw new ParticipantError('storage_error', '提交记录读取失败。');}
          if (savedRecord === null) throw new ParticipantError('conflict', '提交记录不存在。');
          if (expectedRevision !== null) {try {const {freezeIn} = await import('../../agent/writing-submission/compaction.mts'); await freezeIn(db, savedRecord, expectedRevision);} catch {throw new ParticipantError('conflict', '压缩修订冻结失败。');}}
          try {const {freezeGrants} = await import('../../agent/skills/steering.mts'); await freezeGrants(db, context.store, savedRecord);} catch {throw new ParticipantError('storage_error', '授权冻结失败。');}
          await db.run('insert into agent_queue_submission_origins(conversation_id,request_id,input_id) values(?1,?2,?3)', [conversationId, requestId, inputId]);
          const json = Buffer.from(Snapshot.encode(next)).toString('utf8');
          await db.run('insert into agent_input_queue_previews(input_id,conversation_id,request_id,expected_revision,result_json) values(?1,?2,?3,?4,?5)', [inputId, conversationId, requestId, revision, json]);
          await db.run('insert into agent_input_queue_receipts(request_id,conversation_id,command_json,result_json) values(?1,?2,?3,?4)', [requestId, conversationId, '{}', json]);
          return {queueJson: json, turnId: savedRecord.turn_id, contextSnapshotId: savedRecord.context_snapshot_id};
        } catch (cause) {
          if (cause instanceof ParticipantError) throw cause;
          throw new ParticipantError('unavailable', '排队压缩结算失败。');
        }
      },
    },
    /** Settles the preparation: the receipt of its identity at the current epoch and fence. */
    recordReceipt: {
      access: 'write',
      async handle(context, payload) {
        const record = requirePayloadObject(payload, '回执写入请求无效。');
        const {identity, operationId} = receiptIdentity(record);
        const phase = text(record.phase, '阶段名称无效。');
        const db = context.db, fence = fenceOf(context);
        try {
          await receipts.checkState(db, operationId, fence, phase);
          const receipt = await receipts.insert(db, identity, fence);
          return {epoch: receipt.epoch, sqlFence: receipt.sqlFence.position.toString()};
        } catch (cause) {throw fromSql(context, cause);}
      },
    },
  };
}
