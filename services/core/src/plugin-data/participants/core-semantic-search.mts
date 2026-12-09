import type {JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import type {SemanticNamespace} from '@research-assistant/semantic-engine-api';
import {CancellationSignal} from '../../ai/provider/cancellation.mts';
import {VectorAccess} from '../../semantic-engine/index.mts';
import {
  ParticipantError,
  requirePayloadObject,
  requirePayloadString,
  type PluginParticipantRegistry,
} from './index.mts';

const IDENT_RE = /^[a-z][a-z0-9_]{0,63}$/u;
const MAX_QUERY_BYTES = 16 * 1024;
const MAX_LIMIT = 100;
const DEFAULT_LIMIT = 24;

function f32Bits(value: number): number {
  const buf = new ArrayBuffer(4);
  new DataView(buf).setFloat32(0, value, false);
  return new DataView(buf).getUint32(0, false);
}

/** Generic Core semantic embedding & vector search participant (`core.semantic-search`). */
export function registerCoreSemanticSearchParticipant(registry: PluginParticipantRegistry): void {
  registry.register('core.semantic-search', {
    search: {
      access: 'read',
      async handle(context, payload) {
        const record = requirePayloadObject(payload, '语义向量检索请求无效。');
        const query = requirePayloadString(record, 'query', '检索文本无效。').trim();
        const namespace = requirePayloadString(record, 'namespace', '向量命名空间无效。');
        const subjectKind = requirePayloadString(record, 'subjectKind', '主体类型无效。');
        const representationKind = requirePayloadString(record, 'representationKind', '表示类型无效。');
        if (query.length === 0 || Buffer.byteLength(query, 'utf8') > MAX_QUERY_BYTES) {
          throw new ParticipantError('invalid_input', '检索文本为空或超过长度上限。');
        }
        if (!IDENT_RE.test(namespace) || !IDENT_RE.test(subjectKind) || !IDENT_RE.test(representationKind)) {
          throw new ParticipantError('invalid_input', '语义检索范围标识无效。');
        }
        const rawLimit = record.limit;
        const limit = rawLimit === undefined ? DEFAULT_LIMIT
          : typeof rawLimit === 'number' && Number.isSafeInteger(rawLimit) && rawLimit >= 1 && rawLimit <= MAX_LIMIT
            ? rawLimit : (() => {throw new ParticipantError('invalid_input', '检索数量上限无效。');})();

        if (context.embedding === undefined) {
          throw new ParticipantError('embedding_unavailable', '语义向量嵌入服务尚未就绪。');
        }
        let prepared;
        try {
          prepared = await context.embedding.prepareIn(context.db);
        } catch {
          throw new ParticipantError('embedding_unavailable', '查询 embedding provider 暂时不可用。');
        }
        const modelId = prepared.modelId();
        const targetRow = await context.db.get<Record<string, unknown>>(
          `select s.id as space_id, g.id as generation_id, g.relative_database_path as rel_path, s.dimension as dimension, s.model_id as model_id
           from embedding_index_generations g
           join embedding_spaces s on s.id = g.embedding_space_id
           where g.namespace = ?1 and g.status = 'active'
             and s.retired_at is null and s.provider_id = 'qwen-embedding'
             and s.model_id = ?2
             and exists (
               select 1 from embedding_records r
               where r.index_generation_id = g.id and r.status = 'ready'
             )
           order by g.activated_at desc, g.generation desc limit 1`,
          [namespace, modelId],
        );
        if (targetRow === undefined) {
          return {available: false, target: null, hits: []};
        }
        const embeddingSpaceId = String(targetRow.space_id);
        const indexGenerationId = String(targetRow.generation_id);
        const relativeDatabasePath = String(targetRow.rel_path);
        const dimension = BigInt(targetRow.dimension as number | bigint);
        const targetModelId = String(targetRow.model_id);

        if (context.signal?.aborted) {
          throw new ParticipantError('cancelled', '语义向量检索已取消。');
        }
        const cancellation = new CancellationSignal();
        const onAbort = () => {void cancellation.cancel();};
        context.signal?.addEventListener('abort', onAbort, {once: true});
        let vector: readonly number[];
        try {
          const response = await prepared.embed([query], dimension, cancellation);
          if (response.modelId !== targetModelId || response.vectors[0] === undefined) {
            throw new ParticipantError('embedding_unavailable', '查询向量模型返回与目标索引不匹配。');
          }
          vector = response.vectors[0];
        } catch (cause) {
          if (cause instanceof ParticipantError) throw cause;
          if (context.signal?.aborted) throw new ParticipantError('cancelled', '语义向量检索已取消。');
          throw new ParticipantError('embedding_unavailable', '查询 embedding provider 调用失败。');
        } finally {
          context.signal?.removeEventListener('abort', onAbort);
        }

        if (context.signal?.aborted) {
          throw new ParticipantError('cancelled', '语义向量检索已取消。');
        }
        let rawHits;
        try {
          const vectors = await new VectorAccess(context.store.semanticIndexDirectory()).open(
            relativeDatabasePath,
            namespace as SemanticNamespace,
            dimension,
          );
          rawHits = await vectors.search(vector, BigInt(limit));
        } catch {
          throw new ParticipantError('semantic_index_unavailable', '语义向量索引查询失败。');
        }

        const hits: JsonValue[] = [];
        for (const hit of rawHits) {
          const validRow = await context.db.get<{present: number | bigint}>(
            `select exists(
              select 1 from embedding_records r
              join semantic_representations sr on sr.id = r.representation_id
              where r.index_generation_id = ?1 and r.status = 'ready'
                and r.lance_row_id = ?2 and sr.id = ?3
                and sr.subject_kind = ?4 and sr.subject_id = ?5
                and sr.subject_revision = ?6 and sr.representation_kind = ?7
            ) as present`,
            [indexGenerationId, hit.row_id, hit.representation_id, subjectKind, hit.subject_id, hit.subject_revision, representationKind],
          );
          hits.push({
            subjectId: hit.subject_id,
            subjectRevision: Number(hit.subject_revision),
            distanceBits: f32Bits(hit.distance),
            valid: Boolean(validRow?.present),
          });
        }
        return {
          available: true,
          target: {
            embeddingSpaceId,
            indexGenerationId,
            relativeDatabasePath,
            dimension: Number(dimension),
            modelId: targetModelId,
          },
          hits,
        };
      },
    },
  });
}
