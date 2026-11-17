import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parsedDocument } from './parse.mts';

/** Original parse.rs::successful_status_requires_a_structured_document. */
test('successful status requires a structured document', () => {
  for (const document of [null, 'text', []]) {
    assert.equal(parsedDocument({ status: 'success', document: { json_content: document } })[0], 'failure');
  }
  assert.equal(parsedDocument({ status: 'success' })[0], 'failure');
  for (const status of ['success', 'partial_success']) {
    assert.equal(parsedDocument({ status, document: { json_content: { texts: [] } } })[0], status);
  }
});
