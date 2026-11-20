import {integer as sqlInteger} from '../../storage/sql-values.mts';
// Original paper_migration/submissions.rs, c54f796: use the original immutable-source/image materializer.
import {toI64} from '@research-assistant/workbench-backend-sdk/integers';
import {rustTrim} from '@research-assistant/agent-core/primitives';
import {SubmissionInputSerde, validateSubmissionInput, type SubmissionInput, type SubmissionImage} from '@research-assistant/agent-core/submission';
import type {AppStore} from '../../storage/index.mts';
import type {Connection} from '../../storage/connection.mts';
import * as preview from '../../ai/paper-context/agent-preview.mts';
import type {LegacySession, LegacyTurn} from '../paper-migration.mts';
import {legacyContextSnapshotId, legacyRequestId, legacyTurnId} from './events.mts';
import {Error} from './error.mts';
export async function prepareLegacySubmissions(store: AppStore, paper: string, legacy: LegacySession, turns: readonly LegacyTurn[], conversation: string): Promise<void> {
  if (legacy.context_snapshot_id === null) return;
  let guard; try {guard = await store.connection();} catch {throw new Error('Unavailable');} const db = guard.raw; let active = false;
  try {
    let source; try {source = store.requirePaperReadingSource();} catch {throw new Error('Unavailable');}
    let exists; try {exists = await source.snapshotHash(db, legacy.context_snapshot_id, paper);} catch {throw new Error('Unavailable');} if (exists === null) throw new Error('Corrupt');
    let snapshot, contextHash; try {[snapshot, contextHash] = await preview.recanonicalizeSnapshot(store.requirePaperReadingSource(), db, legacy.context_snapshot_id);} catch {throw new Error('Corrupt');}
    try {await db.exec('BEGIN IMMEDIATE'); active = true;} catch {throw new Error('Unavailable');}
    for (const turn of turns) {
      if (rustTrim(turn.user_message) === '') continue;
      const ids = await legacyContextItemIds(db, turn.id); let context: SubmissionInput['context'], images: SubmissionImage[];
      if (ids.size === 0) {context = []; images = [];} else {
        try {source = store.requirePaperReadingSource();} catch {throw new Error('Unavailable');}
        try {context = await preview.materializeSubmissionContextForItems(source, db, paper, snapshot, contextHash, ids);} catch {throw new Error('Corrupt');}
        try {source = store.requirePaperReadingSource();} catch {throw new Error('Unavailable');}
        try {images = await preview.materializeSubmissionImagesForItems(source, db, store, paper, snapshot, contextHash, ids);} catch {throw new Error('Corrupt');}
      }
      const input: SubmissionInput = {remoteCompactionV2: null, userInput: [], skillInstructions: [], text: turn.user_message, model: {providerId: rustTrim(turn.provider_id) === '' ? 'legacy' : turn.provider_id, modelId: rustTrim(turn.model_id) === '' ? 'legacy' : turn.model_id, revision: null}, reasoningEffort: turn.reasoning_effort, serviceTier: null, context, instructions: [], instructionConfigs: [], skills: []};
      let json; try {validateSubmissionInput(input); json = Buffer.from(SubmissionInputSerde.encode(input)).toString('utf8');} catch {throw new Error('Corrupt');}
      const requestId = legacyRequestId(legacy.id, turn.id), turnId = legacyTurnId(legacy.id, turn.id), contextId = legacyContextSnapshotId(legacy.id, turn.id);
      let existing; try {existing = await db.get(SQL_READ_SUBMISSION, [conversation, requestId]); if (existing !== undefined && [existing.turn_id, existing.context_snapshot_id, existing.input_json].some(value => typeof value !== 'string')) throw new Error('Unavailable');} catch {throw new Error('Unavailable');}
      const isNew = existing === undefined;
      if (existing !== undefined) {if (existing.turn_id !== turnId || existing.context_snapshot_id !== contextId || existing.input_json !== json) throw new Error('Conflict');}
      else try {await db.run(SQL_INSERT_SUBMISSION, [conversation, requestId, turnId, contextId, json]);} catch {throw new Error('Unavailable');}
      let scope; try {scope = await db.get(SQL_READ_SCOPE, [conversation, requestId]); if (scope !== undefined && [scope.turn_id, scope.paper_id, scope.paper_context_snapshot_id, scope.context_hash].some(value => typeof value !== 'string')) throw new Error('Unavailable');} catch {throw new Error('Unavailable');}
      if (scope !== undefined && (scope.turn_id !== turnId || scope.paper_id !== paper || scope.paper_context_snapshot_id !== snapshot || scope.context_hash !== contextHash)) throw new Error('Conflict');
      if (scope === undefined) try {await db.run(SQL_INSERT_SCOPE, [conversation, requestId, turnId, paper, snapshot, contextHash]);} catch {throw new Error('Unavailable');}
      let storedImages; try {storedImages = (await db.all(SQL_READ_IMAGES, [conversation, requestId])).map(row => {if ([row.source_id, row.content_sha256, row.media_type].some(value => typeof value !== 'string')) throw new Error('Unavailable'); return {sourceId: row.source_id, sha256: row.content_sha256, mediaType: row.media_type, byteSize: sqlInteger(row.byte_size), ordinal: sqlInteger(row.ordinal)};});} catch {throw new Error('Unavailable');}
      if (isNew) {if (storedImages.length !== 0) throw new Error('Conflict'); await insertLegacyImages(db, conversation, requestId, images);}
      else if (storedImages.length !== images.length || storedImages.some((stored, ordinal) => {const image = images[ordinal]!; return stored.sourceId !== image.source_id || stored.sha256 !== image.sha256 || stored.mediaType !== image.media_type || stored.byteSize < 0n || stored.byteSize !== BigInt(image.bytes.length) || stored.ordinal < 0n || stored.ordinal !== BigInt(ordinal);})) throw new Error('Conflict');
    }
    try {await db.exec('COMMIT'); active = false;} catch {throw new Error('Unavailable');}
  } finally {if (active) try {await db.exec('ROLLBACK');} catch {/* Original transaction drop cleanup. */} await guard.close();}
}
export async function legacyContextItemIds(db: Connection, turn: string): Promise<Set<string>> {try {const rows = await db.all(SQL_READ_ITEM_IDS, [turn]); return new Set(rows.map(row => {if (typeof row.context_item_id !== 'string') throw new Error('Unavailable'); return row.context_item_id;}));} catch {throw new Error('Unavailable');}}
export async function insertLegacyImages(tx: Connection, conversation: string, request: string, images: readonly SubmissionImage[]): Promise<void> {
  for (const [ordinal, image] of images.entries()) {let size; try {size = toI64(BigInt(image.bytes.length));} catch {throw new Error('Corrupt');} try {await tx.run(SQL_INSERT_IMAGE, [conversation, request, image.source_id, image.sha256, image.media_type, size, BigInt(ordinal)]);} catch {throw new Error('Unavailable');}}
}

// Fixed original query bytes, materialized from the corresponding original Rust string literals.
const SQL_READ_SUBMISSION = "select turn_id,context_snapshot_id,input_json from agent_submissions where conversation_id=?1 and request_id=?2";
const SQL_INSERT_SUBMISSION = "insert into agent_submissions(conversation_id,request_id,turn_id,context_snapshot_id,schema_version,input_json) values(?1,?2,?3,?4,1,?5)";
const SQL_READ_SCOPE = "select turn_id,paper_id,paper_context_snapshot_id,context_hash from agent_paper_submission_scopes where conversation_id=?1 and request_id=?2";
const SQL_INSERT_SCOPE = "insert into agent_paper_submission_scopes(conversation_id,request_id,turn_id,paper_id,paper_context_snapshot_id,context_hash) values(?1,?2,?3,?4,?5,?6)";
const SQL_READ_IMAGES = "select source_id,content_sha256,media_type,byte_size,ordinal from agent_submission_images where conversation_id=?1 and request_id=?2 order by ordinal";
const SQL_READ_ITEM_IDS = "select context_item_id from paper_ai_reading_turn_context_items where turn_id=?1";
const SQL_INSERT_IMAGE = "insert into agent_submission_images(conversation_id,request_id,source_id,content_sha256,media_type,byte_size,ordinal) values(?1,?2,?3,?4,?5,?6,?7)";
