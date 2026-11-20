// Original submission.rs image/context inline tests, c54f796. No execution claim in source-transfer pass.
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {buildUserContent, ImageMaterializer, retrievalContext, SubmissionError, validateSubmissionImages} from '../../src/submission.mts';
import type {SubmissionImage} from '../../src/submission.mts';
import {uuid} from './projection-fixture.mts';
function image(): SubmissionImage {
  return {source_id: 'paper-source:1', media_type: 'image/png', sha256: 'a'.repeat(64),
    bytes: new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, ...new TextEncoder().encode('agent-image')])};
}
test('validates_immutable_image_and_rejects_mutation_or_duplicates', () => {
  const valid = image(); assert.doesNotThrow(() => validateSubmissionImages([valid]));
  assert.throws(() => validateSubmissionImages([structuredClone(valid), valid]));
  const content = buildUserContent('question', [image()]); assert.equal(content[0]?.kind, 'text'); assert.equal(content[1]?.kind, 'image');
});
test('pure_image_content_has_no_placeholder_text_and_empty_content_is_rejected', () => {
  const content = buildUserContent('', [image()]); assert.equal(content.length, 1); assert.equal(content[0]?.kind, 'image');
  assert.throws(() => buildUserContent('', []));
});
test('historical_subset_default_preserves_authorized_adapter_scope', async () => {
  class Images extends ImageMaterializer {
    async materialize(): Promise<SubmissionImage[]> {throw new Error('historical lookup must not use current request');}
    async materializeHistory(conversation: string, turn: string): Promise<SubmissionImage[]> {
      if (conversation !== uuid(1) || turn !== uuid(2)) throw new SubmissionError('NotFound');
      const first = image(), second = {...image(), source_id: 'second', sha256: 'b'.repeat(64),
        bytes: new Uint8Array([...image().bytes, 1])};
      return [first, second];
    }
  }
  const selected = await new Images().materializeHistoryImages(uuid(1), uuid(2), ['b'.repeat(64)]);
  assert.equal(selected.length, 1); assert.equal(selected[0]?.source_id, 'second'); assert.equal(selected[0]?.bytes.at(-1), 1);
  await assert.rejects(new Images().materializeHistoryImages(uuid(3), uuid(2), ['b'.repeat(64)]),
    error => error instanceof SubmissionError && error.code === 'NotFound');
});
test('retrieval_constructor_uses_stable_source_identity', () => {
  const source = retrievalContext('trace-1', 'paper-1', 'trace:trace-1', 'agent query', 'retrieved context', '{"traceId":"trace-1"}');
  assert.equal(source.sourceId, 'retrieval:trace-1'); assert.equal(source.kind, 'retrieval');
  assert.equal(source.resourceId, 'paper-1'); assert.equal(source.revision, 'trace:trace-1');
});
test('retrieval_constructor_rejects_invalid_query_identity', () => {
  for (const [trace, query] of [['trace-1', '\n'], ['t'.repeat(161), 'query']] as const) {
    assert.throws(() => retrievalContext(trace, 'paper-1', 'trace:trace-1', query, 'context', null),
      error => error instanceof SubmissionError && error.code === 'InvalidInput');
  }
});
