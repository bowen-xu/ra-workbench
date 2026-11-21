import type {MutableDto} from '../../serde-value.mts';
/** Original structured_sources.rs / structured_resource_validation.rs pure cases. */
import {test} from 'node:test';
import assert from 'node:assert/strict';
import type {PaperAiReadingContextItem} from '../../../../src/ai/paper-reading-contracts.mts';
import {withinScope} from '../../../../src/ai/structured-sources.mts';
import {anchorStatus} from '../../../../src/ai/structured-resource-validation.mts';
test('page_grants_do_not_widen_to_unshared_pages_or_attachments', () => {
  const item: MutableDto<PaperAiReadingContextItem> = {id: 'P1-T1', paperId: 'paper', attachmentId: 'pdf', contentSha256: 'hash', parseRunId: 'parse', rawRef: '#/texts/0',
    kind: 'text', label: null, pageIndex: 2, regions: [], charspan: null, sourceTextHash: null, text: 'exact', tableJson: null};
  const allowed = new Map([['pdf', new Set([2])]]); assert.ok(withinScope(item, allowed));
  item.pageIndex = 3; assert.ok(!withinScope(item, allowed)); item.pageIndex = 2;
  item.regions.push({pageIndex: 3, rect: {x: 0.0, y: 0.0, width: 1.0, height: 1.0}}); assert.ok(!withinScope(item, allowed));
  item.regions.length = 0; item.attachmentId = 'not-shared'; assert.ok(!withinScope(item, allowed));
});
test('frozen_anchor_status_distinguishes_missing_replaced_and_unchanged_content', () => {
  assert.equal(anchorStatus('', 'old'), 'missing'); assert.equal(anchorStatus('new', 'old'), 'stale'); assert.equal(anchorStatus('old', 'old'), 'page_level');
});
