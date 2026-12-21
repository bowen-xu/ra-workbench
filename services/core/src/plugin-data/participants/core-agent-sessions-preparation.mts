import {createHash} from 'node:crypto';
import {decodeJsonValue, encodeCanonicalJsonValue, encodeJsonValue, type JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {UserInputSerde} from '@research-assistant/workbench-backend-sdk/agent-shapes';
import {SubmissionInputSerde, type SubmissionImage, type SubmissionInput} from '@research-assistant/agent-core/submission';
import {assembleContextText, ContextIdentity} from '@research-assistant/agent-core/context';
import {CatalogError} from '@research-assistant/agent-core/conversation';
import {QueueError, type InputQueue} from '@research-assistant/agent-core/input-queue';
import type {ReadFence} from '@research-assistant/data-runtime';
import * as receipts from '../../data-interface/sql-immediate/receipts.mts';
import {SqlImmediateDiagnostic, SqlImmediateFailure, SqlMutationError} from '../../data-interface/sql-immediate/types.mts';
import {prepareError} from '../../data-interface/sql-immediate/preview-prepare.mts';
import {failure as queuedCompactionFailure} from '../../data-interface/sql-immediate/queued-compaction.mts';
import {readRetirementIn} from '../../data-interface/sql-immediate/preview-cancel/retirement.mts';
import type {QueuePreviewRetirement} from '../../data-interface/sql-immediate/preview-cancel/types.mts';
import {StoredSubmissionImages} from '../../ai/structured-support.mts';
import * as submissions from '../../agent/repository/submissions.mts';
import {SqlRepositoryError} from '../../agent/repository/sql-error.mts';
import {freezeGrants} from '../../agent/skills/steering.mts';
import {validateMentions} from '../../agent/skills/injection.mts';
import * as instructionTrust from '../../agent/repository/instruction-trust.mts';
import {checkPrepareIn as checkCompactionPrepareIn, freezeIn as freezeCompactionIn} from '../../agent/workspace-submission/compaction.mts';
import {WorkspaceSubmissionError} from '../../agent/workspace-submission.mts';
import {QueueStorageError, Snapshot, requireOpen} from '../../agent/repository/input-queue.mts';
import {claimableHeadIn, claimPreviewIn} from '../../agent/repository/input-queue/preview.mts';
import {requireFresh, type QueuePreviewPrepareIntent} from '../../agent/repository/input-queue/preview-prepare.mts';
import {commandFingerprint, FrozenPrepareCommand} from '../../agent/repository/input-queue/preview-prepare/types.mts';
import {admitIn, bookIn, domain as queueDomain, readIn as readQueuedCompactionIn} from '../../agent/repository/input-queue/queued-compaction.mts';
import type {AdmissionIntent} from '../../agent/repository/input-queue/queued-compaction/prepare.mts';
import {PrepareRecordSerde} from '../../agent/repository/input-queue/queued-compaction/types.mts';
import {isDirectoryGroup, isFileResource, ResourceSerde} from '../../agent/context-session/sources.mts';
import {resolveWithContext} from '../../agent/context-session/references.mts';
import {labelIdentity} from '../../agent/context-session/label-questions.mts';
import * as grants from '../../agent/context-session/resource-grants.mts';
import {contextScope} from '../../agent/workspace-resources.mts';
import {consumeScopedInSql, RetrievalContextError, RetrievalSelection} from '../../agent/retrieval-context.mts';
import {ContextTextSerde, SubmissionError, type ContextText} from '@research-assistant/agent-core/submission';
import {ParticipantError, requirePayloadObject, requirePayloadString, optionalPayloadString, requireContentAccess, type ParticipantContext, type ParticipantAction} from './index.mts';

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
 * preparation gave the same refusals are its package's to state.
 *
 * A preparation of one of the queue's families states the family with the identity of the
 * receipt it is settled under and the queue's part of the request (`queue`): Core's frozen
 * command of the request, the input it claims and the revisions it expects. The queue's own
 * preparation ran its admission before anything was materialized and booked its records after
 * the submission was written; the participant runs the same steps, through the repository, in
 * the same order around the record. A refusal of the queue is reported as Core's own SQL
 * operation reported it — the class, the phase of the step and, for a refusal of the domain
 * (which has no report of its own), `domainCode`, the code the operation raised. */

const CODES = {invalid: 'DATA_SQL_INVALID', conflict: 'DATA_SQL_OPERATION_CONFLICT', corrupt: 'DATA_SQL_CORRUPT', unavailable: 'DATA_SQL_UNAVAILABLE'} as const;
type SqlClass = keyof typeof CODES;
type Field = {readonly [key: string]: JsonValue};

/** A part of the record the backend sent, as the records encode it. The backend's wire is
 * plain JSON, whose integers are numbers; the records' own integers are exact, and every
 * integral number of these parts — the byte bound of a configuration layer — is one. */
function exact(value: JsonValue): JsonValue {
  if (typeof value === 'number') return Number.isSafeInteger(value) ? BigInt(value) : value;
  if (Array.isArray(value)) return value.map(exact) as JsonValue;
  if (value !== null && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, exact(item)])) as JsonValue;
  return value;
}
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
function failure(kind: SqlClass, context: ParticipantContext, operationId: string, phase: string, safeCause: string, sqlite: {code: string | null; extended: number | null} = {code: null, extended: null}, domainCode?: CatalogError['code']): ParticipantError {
  return new ParticipantError(kind, '提交准备的记录未能结算。', {code: CODES[kind], operationId, epoch: context.fence?.epoch ?? null,
    sqlFence: context.fence?.position.toString() ?? null, phase, safeCause, sqliteCode: sqlite.code, sqliteExtendedCode: sqlite.extended, ...(domainCode === undefined ? {} : {domainCode})});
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
/** The refusal of the compaction check or of the revision frozen after the record, as the
 * writing session's own classification stated it while the host materialized the submission
 * itself: at the materialization step of the caller's (`<phase>-materialize`) — a changed or
 * refused request with the cause that classification named, anything else a failure to
 * prepare, a failure of the records one of the SQL layer. */
function fromCompaction(context: ParticipantContext, requestId: string, phase: string, cause: unknown): unknown {
  if (!(cause instanceof WorkspaceSubmissionError)) return cause;
  const original = cause.original, code = original !== null && typeof original === 'object' && 'code' in original ? String((original as Field).code) : '';
  const step = phase + '-materialize';
  if (cause.kind === 'Sql') return storage(context, requestId, step, original);
  return failure(code === 'Conflict' ? 'conflict' : code === 'InvalidInput' ? 'invalid' : 'unavailable', context, requestId, step,
    code === 'Conflict' ? 'workspace_input_changed' : code === 'InvalidInput' ? 'workspace_input_invalid' : 'workspace_preparation_unavailable');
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
/** A failure of Core's SQL operations, in the shape a package reports back: the class, the
 * fields of the operation's report, and — for a refusal of the domain, which has no report of
 * its own — the phase of the step that was refused and `domainCode`, the code Core's own
 * operation raised. A failure Core cannot read as one of these is not a failure of the records. */
function fromSql(context: ParticipantContext, cause: unknown, refused?: {readonly operationId: string; readonly phase: string}): unknown {
  if (!(cause instanceof SqlImmediateFailure)) return cause;
  const detail = cause.diagnostic();
  if (detail !== undefined) {
    const kind = cause.kind === 'Invalid' ? 'invalid' : cause.kind === 'Conflict' ? 'conflict' : cause.kind === 'Corrupt' ? 'corrupt' : 'unavailable';
    return failure(kind, context, detail.operationId, detail.phase, detail.safeCause, {code: detail.sqliteCode, extended: detail.sqliteExtendedCode});
  }
  if (refused === undefined || !(cause.reason instanceof CatalogError)) return invalidInput('提交准备标识无效。');
  const code = cause.reason.code;
  return failure(code === 'InvalidInput' ? 'invalid' : code === 'Conflict' ? 'conflict' : 'unavailable', context, refused.operationId, refused.phase, 'queue_refused', undefined, code);
}
/** The refusal of one of the queue's steps, as the queue's own preparation reported it. */
const declined = (context: ParticipantContext, operationId: string, cause: SqlImmediateFailure, phase: string): unknown => fromSql(context, cause, {operationId, phase});
/** The queue's bare answer to a request its records refused, at the step of the preparation. */
const domainRefusal = (context: ParticipantContext, operationId: string, code: CatalogError['code']): unknown => declined(context, operationId, new SqlImmediateFailure('Domain', new CatalogError(code)), 'queue-prepare');
/** What a step of the queue threw, as the mutation error the queue's own preparation handed
 * on: its own, the domain's answer to a queue error, or a failure of the SQL layer. */
function mutation(cause: unknown): SqlMutationError {
  if (cause instanceof SqlMutationError) return cause;
  if (cause instanceof QueueError) return queueDomain(QueueStorageError.fromQueue(cause));
  if (cause instanceof QueueStorageError) return queueDomain(cause);
  return new SqlMutationError('Sql', cause);
}
/** The queue family a preparation serves, as its record states it: what the queue's own
 * preparation read of its intent, and Core's frozen command of the request, which the queue's
 * receipt row keeps. */
type QueuePart =
  | {readonly family: 'preview'; readonly intent: QueuePreviewPrepareIntent; readonly command: string}
  | {readonly family: 'compaction'; readonly intent: AdmissionIntent; readonly command: string};
type PreviewPart = Extract<QueuePart, {readonly family: 'preview'}>;
const PREVIEW_FAMILY = 'agent.queue.preview.prepare', COMPACTION_FAMILY = 'agent.queue.compaction.prepare';
/** A revision as the wire states it: the decimal text of an integer SQLite keeps. */
function revisionOf(value: JsonValue | undefined, message: string): bigint {
  if (typeof value !== 'string' || !/^(?:0|[1-9][0-9]*)$/u.test(value)) throw invalidInput(message);
  const revision = BigInt(value);
  if (revision > 9007199254740991n) throw invalidInput(message);
  return revision;
}
/** The queue's part of a preparation, or null for a submission of the ordinary family. The
 * receipt's identity the package relays names the family and binds the command — the queue's
 * receipt row is written under no command but the one its SQL receipt fingerprints — and the
 * command must be Core's encoding of what the record states. */
function queueOf(record: Field, conversationId: string, requestId: string, resourceId: string): QueuePart | null {
  if (record.queue === undefined) return null;
  const queue = object(record.queue, '队列准备请求无效。'), inputId = text(queue.inputId, '输入项标识无效。'), command = text(queue.command, '队列命令无效。');
  const expectedQueueRevision = revisionOf(queue.expectedQueueRevision, '队列期望修订无效。'), family = text(record.family, '准备种类无效。'), fingerprint = record.fingerprint;
  if (typeof record.version !== 'number' || !Number.isInteger(record.version) || record.version <= 0 || typeof fingerprint !== 'string' || !/^[0-9a-f]{64}$/u.test(fingerprint)) throw invalidInput('准备标识无效。');
  if (family === PREVIEW_FAMILY) {
    if (queue.expectedRevision !== undefined || queue.previousRequestId !== undefined) throw invalidInput('队列准备请求无效。');
    let frozen; try {frozen = FrozenPrepareCommand.decode(command);} catch {throw invalidInput('队列命令无效。');}
    if (frozen.conversation_id !== conversationId || frozen.resource_id !== resourceId || frozen.input_id !== inputId || frozen.request_id !== requestId || frozen.expected_queue_revision !== expectedQueueRevision
      || Buffer.from(commandFingerprint(command)).toString('hex') !== fingerprint) throw invalidInput('队列命令无效。');
    return {family: 'preview', intent: {conversationId, resourceId, inputId, requestId, expectedQueueRevision, requestJson: null}, command};
  }
  if (family === COMPACTION_FAMILY) {
    const expectedRevision = revisionOf(queue.expectedRevision, '压缩期望修订无效。'), previousRequestId = queue.previousRequestId;
    if (previousRequestId !== null && typeof previousRequestId !== 'string') throw invalidInput('队列准备请求无效。');
    let frozen; try {frozen = PrepareRecordSerde.decode(Buffer.from(command, 'utf8'));} catch {throw invalidInput('队列命令无效。');}
    if (frozen.kind !== 'queuedCompactionPrepare:v1' || frozen.conversation_id !== conversationId || frozen.resource_id !== resourceId || frozen.input_id !== inputId || frozen.request_id !== requestId
      || frozen.expected_queue_revision !== expectedQueueRevision || frozen.expected_revision !== expectedRevision || frozen.previous_request_id !== previousRequestId
      || createHash('sha256').update(`${COMPACTION_FAMILY}:1:${command}`).digest('hex') !== fingerprint) throw invalidInput('队列命令无效。');
    return {family: 'compaction', intent: {conversationId, resourceId, inputId, requestId, expectedQueueRevision, expectedRevision, previousRequestId}, command};
  }
  throw invalidInput('队列准备请求无效。');
}
/** The queue's admission of a preparation, as the queue's own preparation ran it before
 * anything was materialized: a preview must still be eligible — its input unclaimed and the
 * queue's head, no preview claimed for it; a queued compaction is admitted with the previous
 * preparation of its input, and answers the queue at its prepared head. A preview's queue is
 * claimed once its submission is materialized (`claimPreview`). */
async function admitQueue(context: ParticipantContext, queue: QueuePart, input: SubmissionInput): Promise<{readonly next: InputQueue | null; readonly previousRetirement: QueuePreviewRetirement | null}> {
  const db = context.db, requestId = queue.intent.requestId, fence = fenceOf(context);
  if (queue.family === 'preview') {
    const intent = queue.intent;
    try {await requireOpen(db, intent.conversationId); await requireFresh(db, intent);}
    catch (cause) {throw declined(context, requestId, prepareError(intent, fence, 'queue-prepare', mutation(cause)), 'queue-prepare');}
    return {next: null, previousRetirement: null};
  }
  const intent = queue.intent;
  let previousRetirement: QueuePreviewRetirement | null = null;
  // The previous preparation of the input is named: its retirement, where it ended in one.
  if (intent.previousRequestId !== null) {
    const read = {conversationId: intent.conversationId, resourceId: intent.resourceId, inputId: intent.inputId, requestId: intent.previousRequestId};
    let prior;
    try {prior = await readQueuedCompactionIn(db, read);} catch (cause) {throw declined(context, requestId, queuedCompactionFailure(requestId, fence, 'queue-prepare-previous', mutation(cause)), 'queue-prepare-previous');}
    if (prior?.kind === 'Compact') try {previousRetirement = await readRetirementIn(db, read, prior.value, fence);} catch (cause) {throw fromSql(context, cause);}
  }
  try {
    const next = await admitIn(db, intent, {conversationId: intent.conversationId, requestId: intent.requestId, context: {resourceId: intent.resourceId, files: []}, text: input.text, userInput: [...input.userInput]}, previousRetirement);
    return {next, previousRetirement};
  } catch (cause) {throw declined(context, requestId, queuedCompactionFailure(requestId, fence, 'queue-prepare', mutation(cause)), 'queue-prepare');}
}
/** The queue's claim of a preview, as the queue's own preparation rechecked it once its
 * submission was materialized and before the record was written: the conversation is open,
 * the input is unclaimed, no submission holds the request, and the input is the queue's head
 * with the request's text and input. Answers the queue at its prepared head. */
async function claimPreview(context: ParticipantContext, queue: PreviewPart, input: SubmissionInput): Promise<InputQueue> {
  const db = context.db, intent = queue.intent, fence = fenceOf(context);
  try {await requireOpen(db, intent.conversationId); return await claimableHeadIn(db, intent.conversationId, intent.requestId, intent.inputId, input, input.userInput, intent.expectedQueueRevision);}
  catch (cause) {throw declined(context, intent.requestId, prepareError(intent, fence, 'queue-prepare', mutation(cause)), 'queue-prepare');}
}
/** The queue's records of a written submission: a preview's claim — the origin of the
 * submission, the queue at its prepared head and the preview row — and the queue's receipt of
 * the request with Core's frozen command; a queued compaction's booking of the same records
 * with the revision of its compaction. */
async function bookQueue(context: ParticipantContext, queue: QueuePart, next: InputQueue): Promise<void> {
  const db = context.db, intent = queue.intent, requestId = intent.requestId, fence = fenceOf(context), preview = queue.family === 'preview';
  try {
    if (queue.family === 'preview') {
      await claimPreviewIn(db, intent.conversationId, requestId, intent.expectedQueueRevision, intent.inputId, next);
      await db.run('insert into agent_input_queue_receipts(request_id,conversation_id,command_json,result_json) values(?1,?2,?3,?4)', [requestId, intent.conversationId, queue.command, Snapshot.encode(next)]);
    } else await bookIn(db, queue.intent, queue.command, next);
  } catch (cause) {
    const refused = mutation(cause);
    throw declined(context, requestId, queue.family === 'preview' ? prepareError(queue.intent, fence, 'queue-prepare', refused) : queuedCompactionFailure(requestId, fence, 'queue-prepare', refused), 'queue-prepare');
  }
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

function userInputMatches(saved: readonly JsonValue[], requested: readonly JsonValue[]): boolean {
  if (saved.length !== requested.length) return false;
  for (let index = 0; index < saved.length; index++) {
    const left = saved[index]!, right = requested[index]!;
    if (Buffer.from(encodeCanonicalJsonValue(left)).equals(Buffer.from(encodeCanonicalJsonValue(right)))) continue;
    if (left === null || typeof left !== 'object' || Array.isArray(left) || right === null || typeof right !== 'object' || Array.isArray(right)) return false;
    const leftRecord = left as Field, rightRecord = right as Field;
    if (leftRecord.type !== 'mention' || rightRecord.type !== 'mention') return false;
    const leftTarget = leftRecord.target, rightTarget = rightRecord.target;
    if (leftTarget === null || typeof leftTarget !== 'object' || Array.isArray(leftTarget)
      || rightTarget === null || typeof rightTarget !== 'object' || Array.isArray(rightTarget)) return false;
    const lt = leftTarget as Field, rt = rightTarget as Field;
    if (lt.kind !== 'file' || rt.kind !== 'file' || typeof rt.sourceId !== 'string' || !rt.sourceId.startsWith('context:')) return false;
    const normalize = (record: Field, target: Field): JsonValue => ({...record, target: {...target, sourceId: '', resourceId: '', sourceUrl: null}});
    if (!Buffer.from(encodeCanonicalJsonValue(normalize(leftRecord, lt))).equals(Buffer.from(encodeCanonicalJsonValue(normalize(rightRecord, rt))))) return false;
  }
  return true;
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
          if (saved.input.text !== requestText || !userInputMatches(input, userInput) || !Boolean(present)) {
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
     * of the assembled context. `compaction` states the revision of the conversation a
     * manual compaction is prepared against: Core checks it before the record is written
     * and freezes it after. A preparation of one of the queue's families states the family
     * with the identity of the receipt it is settled under (`family`, `version`,
     * `fingerprint`) and the queue's part of the request (`queue`, see the module): Core
     * admits the request before the record, and books the queue's records after it, as the
     * queue's own preparation did. Answers the turn and the context snapshot of the record. */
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
          declared[field] = [...(Array.isArray(current) ? current : []), ...value.map(exact)];
        }
        if (record.userInput !== undefined) {
          if (!Array.isArray(record.userInput)) throw invalidInput('提交输入无效。');
          declared.userInput = record.userInput.map(exact) as JsonValue;
        }
        const scope = object(record.identity, '上下文标识无效。');
        const identity = {scope: text(scope.scope, '上下文范围无效。'), resourceId: text(scope.resourceId, '上下文资源无效。'), revision: text(scope.revision, '上下文版本无效。')};
        const phase = text(record.phase, '阶段名称无效。');
        const db = context.db, compaction = compactionOf(record);
        // The queue family the preparation serves, if it is one; a compaction of the ordinary family and a queue family are not stated together.
        const queue = queueOf(record, conversationId, requestId, identity.resourceId);
        if (queue !== null && compaction !== null) throw invalidInput('压缩准备无效。');
        // At the steps the participant runs for one of the queue's families, it states its failure as the family's own transaction stated the same failure there: a refusal of the queue's records is the domain's answer with its code, a corrupt record the failure that blocks the owner. The record's content keeps the participant's own names in every family: the caller states such a refusal for the family it serves.
        const preview = queue?.family === 'preview';
        await conversation(context, conversationId);
        let input;
        try {input = SubmissionInputSerde.decode(encodeJsonValue({...host, ...declared, context: sources}));}
        catch {throw preview ? domainRefusal(context, requestId, 'InvalidInput') : failure('invalid', context, requestId, phase, 'submission_input_invalid');}
        if (input.context.length === 0 && images.length === 0) throw failure('invalid', context, requestId, phase, 'submission_empty');
        // The queue's admission, as the queue's own preparation ran it before anything was materialized; a queued compaction's answers the queue at its prepared head.
        const admitted = queue === null ? null : await admitQueue(context, queue, input);
        // A preparation that is a compaction continues one: Core's own queue check, before the record is written.
        const revision = queue?.family === 'compaction' ? queue.intent.expectedRevision : compaction;
        if (revision !== null) try {await checkCompactionPrepareIn(db, conversationId, requestId, input.text, revision);}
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
          // The images are read under the content proof taken before this transaction.
          const objects = images.length === 0 ? undefined : new StoredSubmissionImages(db, context.store, requireContentAccess(context));
          if (objects !== undefined) for (const image of images) {const stored = await objects.read(image.contentSha256); bytes.push({source_id: image.sourceId, media_type: stored.mimeType, sha256: image.contentSha256, bytes: stored.bytes});}
        } catch {throw failure('unavailable', context, requestId, phase, 'submission_images_unavailable');}
        // A preview's claim, as the queue's own preparation rechecked it once its submission was materialized and before the record was written.
        const next = queue?.family === 'preview' ? await claimPreview(context, queue, input) : admitted?.next ?? null;
        let saved;
        try {saved = await submissions.insertWithImagesSql(db, conversationId, requestId, input, bytes);}
        catch (cause) {
          // A failure of the SQL layer keeps its evidence at the record's own step (`<phase>-record`); a record the request cannot carry is a refusal of the request.
          if (cause instanceof SqlRepositoryError && cause.kind === 'Sql') throw storage(context, requestId, phase + '-record', cause.original);
          const refused = cause instanceof SqlRepositoryError ? cause.original : cause;
          const code = refused instanceof SubmissionError ? refused.code : '';
          if (queue !== null) {
            // The queue's own preparation handed the record's refusal to its family: a corrupt record is the failure that blocks the owner, any other the domain's answer.
            if (code === 'Corrupt') throw failure('corrupt', context, requestId, 'queue-prepare', preview ? 'queue_prepare_state_corrupt' : 'queued_compaction_state_corrupt');
            throw domainRefusal(context, requestId, code === 'InvalidInput' ? 'InvalidInput' : code === 'Conflict' ? 'Conflict' : 'Unavailable');
          }
          throw failure(code === 'InvalidInput' ? 'invalid' : code === 'Conflict' ? 'conflict' : 'unavailable', context, requestId, phase, code === 'InvalidInput' ? 'submission_input_invalid' : code === 'Conflict' ? 'submission_conflict' : 'submission_unavailable');
        }
        // A queued compaction freezes its revision before the grants, as the queue's own preparation froze it; a manual compaction after them, as the ordinary preparation did.
        if (queue?.family === 'compaction') try {await freezeCompactionIn(db, saved, queue.intent.expectedRevision);}
        catch (cause) {throw fromCompaction(context, requestId, phase, cause);}
        try {await freezeGrants(db, context.store, saved);}
        catch {throw failure('unavailable', context, requestId, phase, 'submission_grants_unavailable');}
        if (compaction !== null) try {await freezeCompactionIn(db, saved, compaction);}
        catch (cause) {throw fromCompaction(context, requestId, phase, cause);}
        // The queue's records of the written submission: a preview's claim and the queue's receipt of the request, or a queued compaction's booking.
        if (queue !== null && next !== null) await bookQueue(context, queue, next);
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
        const observed = context.preparationObservations;
        if (observed !== undefined && observed.resourceId !== resource) throw invalidInput('上下文选择无效。');
        const remaining = observed === undefined ? undefined : [...observed.selections];
        const decodedList = [];
        try {
          for (const selection of selectionsOf(record)) {
            const decoded = ResourceSerde.decode(encodeJsonValue(selection));
            if (remaining !== undefined) {
              const index = remaining.indexOf(labelIdentity(decoded));
              if (index < 0) throw invalidInput('上下文选择无效。');
              remaining.splice(index, 1);
            }
            if ((isDirectoryGroup(decoded) || isFileResource(decoded)) && decoded.resourceId === resource) throw invalidInput('上下文选择无效。');
            decodedList.push(decoded);
          }
          if (decodedList.length > 0) {
            for (const row of await grants.grantsWithScope(context.db, decodedList, contextScope(context.store.workspaceResourceSource() ?? null, null), observed?.labels, observed?.inventories, observed?.origins, observed?.ownership)) {
              rows.push(decodeJsonValue(ContextTextSerde.encode(row)));
            }
          }
        } catch (cause) {
          if (cause instanceof SubmissionError) throw failure('invalid', context, resource, phase, 'context_selection_invalid');
          if (cause instanceof ParticipantError) throw cause;
          throw failure('unavailable', context, resource, phase, 'context_selection_unavailable');
        }
        return {sources: rows};
      },
    },
    /** Resolves remaining `context:` file mentions against the assembled context sources
     * in the caller's transaction, reusing any request-bound observations. */
    resolveMentions: {
      access: 'read',
      async handle(context, payload) {
        const record = requirePayloadObject(payload, '提及解析请求无效。');
        const conversationId = text(record.conversationId, '会话标识无效。');
        const resource = requirePayloadString(record, 'resourceId', '资源标识无效。');
        const phase = optionalPayloadString(record, 'phase', '阶段名称无效。') ?? 'mentions';
        await conversation(context, conversationId);
        const rawInput = list(record, 'userInput', '提交输入无效。');
        const rawContext = list(record, 'context', '提交的来源无效。');
        let decodedInput, decodedContext: ContextText[];
        try {
          decodedInput = rawInput.map(item => UserInputSerde.decode(encodeJsonValue(exact(item))));
          decodedContext = rawContext.map(item => ContextTextSerde.decode(encodeJsonValue(exact(item))));
        } catch {throw invalidInput('提及解析参数无效。');}
        const observed = context.preparationObservations;
        if (observed !== undefined && observed.resourceId !== resource) throw invalidInput('提及解析参数无效。');
        try {
          await resolveWithContext(context.db, context.store, decodedInput, decodedContext, null, observed?.labels, observed?.inventories, observed?.origins, observed?.ownership);
        } catch (cause) {
          if (cause instanceof ParticipantError) throw cause;
          throw failure('invalid', context, resource, phase, 'submission_input_invalid');
        }
        return {userInput: decodedInput.map(item => decodeJsonValue(UserInputSerde.encode(item)))};
      },
    },
    /** Consumes an existing retrieval preview trace in the caller's transaction, binding
     * its anchor to the caller-declared resource identity. */
    consumeRetrieval: {
      access: 'write',
      async handle(context, payload) {
        const record = requirePayloadObject(payload, '检索消费请求无效。');
        const conversationId = text(record.conversationId, '会话标识无效。');
        const resource = requirePayloadString(record, 'resourceId', '资源标识无效。');
        const anchorKey = requirePayloadString(record, 'anchorKey', '检索锚点字段无效。');
        const traceId = requirePayloadString(record, 'traceId', '检索标识无效。');
        const query = requirePayloadString(record, 'query', '检索问题无效。');
        const phase = optionalPayloadString(record, 'phase', '阶段名称无效。') ?? 'retrieval';
        if (!/^[a-zA-Z][a-zA-Z0-9_]{0,63}$/u.test(anchorKey)) throw invalidInput('检索锚点字段无效。');
        await conversation(context, conversationId);
        const trace = context.store.retrievalTraceSource();
        if (trace === null || trace === undefined) throw failure('conflict', context, resource, phase, 'submission_conflict');
        try {
          const source = await consumeScopedInSql(trace, context.db, new RetrievalSelection(traceId, query),
            {scopeId: null, resourceId: 'global-research', anchor: {[anchorKey]: resource}});
          return {source: decodeJsonValue(ContextTextSerde.encode(source))};
        } catch (cause) {
          if (cause instanceof SqlRepositoryError) {
            if (cause.kind === 'Sql') throw storage(context, resource, phase, cause.original);
            if (cause.kind === 'Domain' && cause.original instanceof RetrievalContextError) {
              throw failure(cause.original.kind === 'Invalid' ? 'invalid' : 'conflict', context, resource, phase,
                cause.original.kind === 'Invalid' ? 'submission_input_invalid' : 'submission_conflict');
            }
          }
          throw failure('unavailable', context, resource, phase, 'submission_unavailable');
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
