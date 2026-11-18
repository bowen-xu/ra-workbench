/** Both original Qwen endpoint/normalized-vector cases, no HTTP call. */
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {embeddingEndpoint, normalize} from '../../../../src/ai/provider/qwen-embedding.mts';
import {QwenEmbeddingResponseSerde} from '../../../../src/ai/provider/qwen-embedding.wire.mts';
import {json} from './fixture.mts';

test('accepts_only_official_compatible_endpoint', () => {
  const valid = embeddingEndpoint('https://workspace.cn-beijing.maas.aliyuncs.com/compatible-mode/v1');
  assert.equal(valid.pathname, '/compatible-mode/v1/embeddings');
  assert.throws(() => embeddingEndpoint('https://example.com/compatible-mode/v1'));
  assert.throws(() => embeddingEndpoint('https://workspace.cn-beijing.maas.aliyuncs.com/api/v1'));
});
test('response_restores_input_order_and_rejects_invalid_vectors', () => {
  const payload = QwenEmbeddingResponseSerde.decode(Buffer.from(json({model: 'text-embedding-v4',
    data: [{index: 1n, embedding: [0.0, 1.0]}, {index: 0n, embedding: [1.0, 0.0]}], usage: {prompt_tokens: 4n, total_tokens: 4n}})));
  const response = normalize(payload, 2, 2n); assert.deepEqual(response.vectors, [[1.0, 0.0], [0.0, 1.0]]); assert.equal(response.usage.inputTokens, 4n);
  const invalid = QwenEmbeddingResponseSerde.decode(Buffer.from(json({model: 'text-embedding-v4', data: [{index: 0n, embedding: [1.0]}]})));
  assert.throws(() => normalize(invalid, 1, 2n));
});
