import {createHash, randomUUID} from 'node:crypto';
import {encodeCanonicalJsonValue, type JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {
  ParticipantError,
  optionalPayloadString,
  requirePayloadObject,
  requirePayloadString,
  type PluginParticipantRegistry,
} from './index.mts';

const KIND_PATTERN = /^[A-Za-z][A-Za-z0-9_.:-]{0,63}$/u;
const SHA256_PATTERN = /^[0-9a-f]{64}$/iu;
const BUNDLE_VALIDATION_STATUSES = new Set(['valid', 'partial', 'invalid']);
const REVISE_REVIEW_STATES = new Set(['edited', 'unreviewed']);
const REVISE_EDITOR_KINDS = new Set(['human', 'ai', 'ai_retry']);
const ALL_REVIEW_STATES = new Set(['unreviewed', 'edited', 'accepted_unchanged', 'accepted_after_edit', 'rejected']);

function sha256Hex(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex');
}

function promoteSafeIntegers(value: JsonValue): JsonValue {
  if (typeof value === 'number') {
    return Number.isSafeInteger(value) && !Object.is(value, -0) ? BigInt(value) : value;
  }
  if (Array.isArray(value)) return value.map(promoteSafeIntegers);
  if (value !== null && typeof value === 'object') {
    const out: Record<string, JsonValue> = {};
    for (const [key, entry] of Object.entries(value)) out[key] = promoteSafeIntegers(entry);
    return out;
  }
  return value;
}

function encodeCanonicalPayload(value: JsonValue): {readonly json: string; readonly hash: string} {
  const bytes = encodeCanonicalJsonValue(promoteSafeIntegers(value));
  const json = Buffer.from(bytes).toString('utf8');
  return {json, hash: sha256Hex(json)};
}

function requirePositiveSafeInteger(record: {readonly [key: string]: JsonValue}, field: string, fallback: number | null, message: string): number {
  const raw = record[field];
  if (raw === undefined || raw === null) {
    if (fallback !== null) return fallback;
    throw new ParticipantError('invalid_input', message);
  }
  if (typeof raw !== 'number' || !Number.isInteger(raw) || raw < 1 || !Number.isSafeInteger(raw)) {
    throw new ParticipantError('invalid_input', message);
  }
  return raw;
}

/** Core-owned AI artifact ledger participant (`ai_evidence_bundles`,
 * `ai_candidates`, `ai_candidate_revisions`). Runs inside the caller's active
 * plugin transaction so plugin-declared AI tasks can commit evidence and
 * candidates atomically with their own plugin tables. */
export function registerCoreAiArtifactsParticipant(registry: PluginParticipantRegistry): void {
  registry.register('core.ai-artifacts', {
    saveEvidenceBundle: {
      access: 'write',
      async handle(context, payload) {
        const record = requirePayloadObject(payload, '证据包保存请求无效。');
        const runId = requirePayloadString(record, 'runId', 'AI 运行标识无效。').trim();
        const scopeHash = requirePayloadString(record, 'scopeHash', '作用域摘要无效。').trim();
        const retrievalConfigVersion = requirePayloadString(record, 'retrievalConfigVersion', '检索配置版本无效。').trim();
        const validationStatus = requirePayloadString(record, 'validationStatus', '证据包校验状态无效。').trim();
        const requestedId = optionalPayloadString(record, 'id', '证据包标识无效。')?.trim() ?? null;
        if (runId.length === 0 || retrievalConfigVersion.length === 0) {
          throw new ParticipantError('invalid_input', 'AI 运行标识和检索配置版本不能为空。');
        }
        if (!SHA256_PATTERN.test(scopeHash)) {
          throw new ParticipantError('invalid_input', '作用域摘要必须是 64 位十六进制哈希。');
        }
        if (!BUNDLE_VALIDATION_STATUSES.has(validationStatus)) {
          throw new ParticipantError('invalid_input', '证据包校验状态不受支持。');
        }
        if (requestedId !== null && requestedId.length === 0) {
          throw new ParticipantError('invalid_input', '证据包标识不能为空。');
        }
        const runExists = await context.db.get<{id: string}>('select id from ai_runs where id = ?1', runId);
        if (runExists === undefined) {
          throw new ParticipantError('not_found', 'AI 运行记录不存在。');
        }
        const existing = await context.db.get<{
          id: string; run_id: string; scope_hash: string; retrieval_config_version: string;
          validation_status: string; created_at: string;
        }>(
          'select id, run_id, scope_hash, retrieval_config_version, validation_status, created_at from ai_evidence_bundles where run_id = ?1',
          runId,
        );
        if (existing !== undefined) {
          if (
            String(existing.scope_hash) !== scopeHash
            || String(existing.retrieval_config_version) !== retrievalConfigVersion
            || String(existing.validation_status) !== validationStatus
            || (requestedId !== null && String(existing.id) !== requestedId)
          ) {
            throw new ParticipantError('conflict', '该 AI 运行已存在内容不同的证据包。');
          }
          return {
            id: String(existing.id),
            runId: String(existing.run_id),
            scopeHash: String(existing.scope_hash),
            retrievalConfigVersion: String(existing.retrieval_config_version),
            validationStatus: String(existing.validation_status),
            createdAt: String(existing.created_at),
          };
        }
        const id = requestedId ?? randomUUID();
        await context.db.run(
          "insert into ai_evidence_bundles (id, run_id, scope_hash, retrieval_config_version, validation_status, created_at) values (?1, ?2, ?3, ?4, ?5, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))",
          [id, runId, scopeHash, retrievalConfigVersion, validationStatus],
        );
        const inserted = await context.db.get<{created_at: string}>('select created_at from ai_evidence_bundles where id = ?1', id);
        if (inserted === undefined) throw new ParticipantError('storage_error', '写入证据包后未能读回记录。');
        return {
          id,
          runId,
          scopeHash,
          retrievalConfigVersion,
          validationStatus,
          createdAt: String(inserted.created_at),
        };
      },
    },

    saveCandidate: {
      access: 'write',
      async handle(context, payload) {
        const record = requirePayloadObject(payload, '候选记录保存请求无效。');
        const runId = requirePayloadString(record, 'runId', 'AI 运行标识无效。').trim();
        const evidenceBundleId = requirePayloadString(record, 'evidenceBundleId', '证据包标识无效。').trim();
        const candidateKind = requirePayloadString(record, 'candidateKind', '候选类型无效。').trim();
        const schemaVersion = requirePositiveSafeInteger(record, 'schemaVersion', 1, '候选架构版本必须是正整数。');
        const requestedId = optionalPayloadString(record, 'id', '候选标识无效。')?.trim() ?? null;
        const requestedRevisionId = optionalPayloadString(record, 'revisionId', '修订标识无效。')?.trim() ?? null;
        const changeReason = optionalPayloadString(record, 'changeReason', '变更说明无效。') ?? '';
        if (runId.length === 0 || evidenceBundleId.length === 0) {
          throw new ParticipantError('invalid_input', 'AI 运行标识和证据包标识不能为空。');
        }
        if (!KIND_PATTERN.test(candidateKind)) {
          throw new ParticipantError('invalid_input', '候选类型不符合标识符规范。');
        }
        if ((requestedId !== null && requestedId.length === 0) || (requestedRevisionId !== null && requestedRevisionId.length === 0)) {
          throw new ParticipantError('invalid_input', '候选或修订标识不能为空。');
        }
        if (!('payload' in record)) {
          throw new ParticipantError('invalid_input', '候选内容不能为空。');
        }
        const encoded = encodeCanonicalPayload(record.payload as JsonValue);
        const bundle = await context.db.get<{id: string; run_id: string}>(
          'select id, run_id from ai_evidence_bundles where id = ?1',
          evidenceBundleId,
        );
        if (bundle === undefined) {
          throw new ParticipantError('not_found', '证据包不存在。');
        }
        if (String(bundle.run_id) !== runId) {
          throw new ParticipantError('invalid_input', '证据包不属于当前 AI 运行。');
        }
        const existing = await context.db.get<{
          id: string; run_id: string; evidence_bundle_id: string; candidate_kind: string;
          schema_version: number | bigint; current_revision: number | bigint; review_state: string;
          validation_status: string; original_payload_hash: string; created_at: string; updated_at: string;
        }>(
          'select id, run_id, evidence_bundle_id, candidate_kind, schema_version, current_revision, review_state, validation_status, original_payload_hash, created_at, updated_at from ai_candidates where run_id = ?1',
          runId,
        );
        if (existing !== undefined) {
          if (
            String(existing.evidence_bundle_id) !== evidenceBundleId
            || String(existing.candidate_kind) !== candidateKind
            || Number(existing.schema_version) !== schemaVersion
            || String(existing.original_payload_hash) !== encoded.hash
            || (requestedId !== null && String(existing.id) !== requestedId)
          ) {
            throw new ParticipantError('conflict', '该 AI 运行已存在内容不同的候选记录。');
          }
          const initialRevision = await context.db.get<{id: string}>(
            'select id from ai_candidate_revisions where candidate_id = ?1 and revision = 1',
            String(existing.id),
          );
          return {
            id: String(existing.id),
            runId: String(existing.run_id),
            evidenceBundleId: String(existing.evidence_bundle_id),
            candidateKind: String(existing.candidate_kind),
            schemaVersion: Number(existing.schema_version),
            currentRevision: Number(existing.current_revision),
            reviewState: String(existing.review_state),
            validationStatus: String(existing.validation_status),
            originalPayloadHash: String(existing.original_payload_hash),
            revisionId: initialRevision ? String(initialRevision.id) : '',
            createdAt: String(existing.created_at),
            updatedAt: String(existing.updated_at),
          };
        }
        const candidateId = requestedId ?? randomUUID();
        const revisionId = requestedRevisionId ?? randomUUID();
        await context.db.run(
          "insert into ai_candidates (id, run_id, evidence_bundle_id, candidate_kind, schema_version, current_revision, review_state, validation_status, original_payload_hash, created_at, updated_at) values (?1, ?2, ?3, ?4, ?5, 1, 'unreviewed', 'valid', ?6, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))",
          [candidateId, runId, evidenceBundleId, candidateKind, schemaVersion, encoded.hash],
        );
        await context.db.run(
          "insert into ai_candidate_revisions (id, candidate_id, revision, payload_json, payload_hash, editor_kind, source_run_id, parent_revision, change_reason, created_at) values (?1, ?2, 1, ?3, ?4, 'ai', ?5, null, ?6, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))",
          [revisionId, candidateId, encoded.json, encoded.hash, runId, changeReason],
        );
        const inserted = await context.db.get<{created_at: string; updated_at: string}>(
          'select created_at, updated_at from ai_candidates where id = ?1',
          candidateId,
        );
        if (inserted === undefined) throw new ParticipantError('storage_error', '写入候选记录后未能读回记录。');
        return {
          id: candidateId,
          runId,
          evidenceBundleId,
          candidateKind,
          schemaVersion,
          currentRevision: 1,
          reviewState: 'unreviewed',
          validationStatus: 'valid',
          originalPayloadHash: encoded.hash,
          revisionId,
          createdAt: String(inserted.created_at),
          updatedAt: String(inserted.updated_at),
        };
      },
    },

    reviseCandidate: {
      access: 'write',
      async handle(context, payload) {
        const record = requirePayloadObject(payload, '候选修订请求无效。');
        const candidateId = requirePayloadString(record, 'candidateId', '候选标识无效。').trim();
        const expectedRevision = requirePositiveSafeInteger(record, 'expectedRevision', null, '期望修订号必须是正整数。');
        const changeReason = optionalPayloadString(record, 'changeReason', '变更说明无效。') ?? '';
        const reviewState = optionalPayloadString(record, 'reviewState', '审查状态无效。')?.trim() ?? 'edited';
        const editorKind = optionalPayloadString(record, 'editorKind', '编辑来源无效。')?.trim() ?? 'human';
        const sourceRunId = optionalPayloadString(record, 'sourceRunId', '来源运行标识无效。')?.trim() ?? null;
        const requestedRevisionId = optionalPayloadString(record, 'revisionId', '修订标识无效。')?.trim() ?? null;
        if (candidateId.length === 0) throw new ParticipantError('invalid_input', '候选标识不能为空。');
        if (!REVISE_REVIEW_STATES.has(reviewState)) {
          throw new ParticipantError('invalid_input', '修订后的审查状态无效。');
        }
        if (!REVISE_EDITOR_KINDS.has(editorKind)) {
          throw new ParticipantError('invalid_input', '修订编辑来源无效。');
        }
        if (requestedRevisionId !== null && requestedRevisionId.length === 0) {
          throw new ParticipantError('invalid_input', '修订标识不能为空。');
        }
        if (!('payload' in record)) {
          throw new ParticipantError('invalid_input', '修订内容不能为空。');
        }
        const current = await context.db.get<{id: string; current_revision: number | bigint}>(
          'select id, current_revision from ai_candidates where id = ?1',
          candidateId,
        );
        if (current === undefined) throw new ParticipantError('not_found', '候选记录不存在。');
        const actualRevision = Number(current.current_revision);
        if (actualRevision !== expectedRevision) {
          throw new ParticipantError('revision_conflict', '候选修订号已过期。', {currentRevision: actualRevision});
        }
        const nextRevision = expectedRevision + 1;
        const encoded = encodeCanonicalPayload(record.payload as JsonValue);
        const revisionId = requestedRevisionId ?? randomUUID();
        await context.db.run(
          "insert into ai_candidate_revisions (id, candidate_id, revision, payload_json, payload_hash, editor_kind, source_run_id, parent_revision, change_reason, created_at) values (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))",
          [revisionId, candidateId, nextRevision, encoded.json, encoded.hash, editorKind, sourceRunId, expectedRevision, changeReason],
        );
        const updated = await context.db.run(
          "update ai_candidates set current_revision = ?1, review_state = ?2, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') where id = ?3 and current_revision = ?4",
          [nextRevision, reviewState, candidateId, expectedRevision],
        );
        if (Number(updated.changes) !== 1) {
          throw new ParticipantError('revision_conflict', '候选修订号已过期。');
        }
        const row = await context.db.get<{updated_at: string}>('select updated_at from ai_candidates where id = ?1', candidateId);
        return {
          candidateId,
          revisionId,
          currentRevision: nextRevision,
          reviewState,
          payloadHash: encoded.hash,
          updatedAt: row ? String(row.updated_at) : '',
        };
      },
    },

    setReviewState: {
      access: 'write',
      async handle(context, payload) {
        const record = requirePayloadObject(payload, '审查状态更新请求无效。');
        const candidateId = requirePayloadString(record, 'candidateId', '候选标识无效。').trim();
        const reviewState = requirePayloadString(record, 'reviewState', '审查状态无效。').trim();
        if (candidateId.length === 0) throw new ParticipantError('invalid_input', '候选标识不能为空。');
        if (!ALL_REVIEW_STATES.has(reviewState)) {
          throw new ParticipantError('invalid_input', '候选审查状态不受支持。');
        }
        const updated = await context.db.run(
          "update ai_candidates set review_state = ?1, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') where id = ?2",
          [reviewState, candidateId],
        );
        if (Number(updated.changes) !== 1) {
          throw new ParticipantError('not_found', '候选记录不存在。');
        }
        const row = await context.db.get<{updated_at: string}>(
          'select updated_at from ai_candidates where id = ?1',
          candidateId,
        );
        return {
          candidateId,
          reviewState,
          updatedAt: row ? String(row.updated_at) : '',
        };
      },
    },

    readCandidate: {
      access: 'read',
      async handle(context, payload) {
        const record = requirePayloadObject(payload, '候选读取请求无效。');
        const candidateId = optionalPayloadString(record, 'candidateId', '候选标识无效。')?.trim() ?? null;
        const runId = optionalPayloadString(record, 'runId', 'AI 运行标识无效。')?.trim() ?? null;
        if ((candidateId === null) === (runId === null)) {
          throw new ParticipantError('invalid_input', '必须提供 candidateId 或 runId 中的唯一一项。');
        }
        const row = candidateId !== null
          ? await context.db.get<{
            id: string; run_id: string; evidence_bundle_id: string; candidate_kind: string;
            schema_version: number | bigint; current_revision: number | bigint; review_state: string;
            validation_status: string; original_payload_hash: string; created_at: string; updated_at: string;
          }>(
            'select id, run_id, evidence_bundle_id, candidate_kind, schema_version, current_revision, review_state, validation_status, original_payload_hash, created_at, updated_at from ai_candidates where id = ?1',
            candidateId,
          )
          : await context.db.get<{
            id: string; run_id: string; evidence_bundle_id: string; candidate_kind: string;
            schema_version: number | bigint; current_revision: number | bigint; review_state: string;
            validation_status: string; original_payload_hash: string; created_at: string; updated_at: string;
          }>(
            'select id, run_id, evidence_bundle_id, candidate_kind, schema_version, current_revision, review_state, validation_status, original_payload_hash, created_at, updated_at from ai_candidates where run_id = ?1',
            runId,
          );
        if (row === undefined) return {candidate: null};
        const revision = await context.db.get<{
          id: string; revision: number | bigint; payload_json: string; payload_hash: string;
          editor_kind: string; source_run_id: string | null; parent_revision: number | bigint | null;
          change_reason: string; created_at: string;
        }>(
          'select id, revision, payload_json, payload_hash, editor_kind, source_run_id, parent_revision, change_reason, created_at from ai_candidate_revisions where candidate_id = ?1 and revision = ?2',
          String(row.id),
          Number(row.current_revision),
        );
        const bundle = await context.db.get<{
          id: string; scope_hash: string; retrieval_config_version: string; validation_status: string; created_at: string;
        }>(
          'select id, scope_hash, retrieval_config_version, validation_status, created_at from ai_evidence_bundles where id = ?1',
          String(row.evidence_bundle_id),
        );
        return {
          candidate: {
            id: String(row.id),
            runId: String(row.run_id),
            evidenceBundleId: String(row.evidence_bundle_id),
            candidateKind: String(row.candidate_kind),
            schemaVersion: Number(row.schema_version),
            currentRevision: Number(row.current_revision),
            reviewState: String(row.review_state),
            validationStatus: String(row.validation_status),
            originalPayloadHash: String(row.original_payload_hash),
            createdAt: String(row.created_at),
            updatedAt: String(row.updated_at),
            revision: revision === undefined ? null : {
              id: String(revision.id),
              revision: Number(revision.revision),
              payloadJson: String(revision.payload_json),
              payloadHash: String(revision.payload_hash),
              editorKind: String(revision.editor_kind),
              sourceRunId: revision.source_run_id === null ? null : String(revision.source_run_id),
              parentRevision: revision.parent_revision === null ? null : Number(revision.parent_revision),
              changeReason: String(revision.change_reason),
              createdAt: String(revision.created_at),
            },
            evidenceBundle: bundle === undefined ? null : {
              id: String(bundle.id),
              scopeHash: String(bundle.scope_hash),
              retrievalConfigVersion: String(bundle.retrieval_config_version),
              validationStatus: String(bundle.validation_status),
              createdAt: String(bundle.created_at),
            },
          },
        };
      },
    },
  });
}
