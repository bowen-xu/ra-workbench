// Original text_tools/tests/patch_previews.rs at c54f796; preserve complete pure-case assertions.
import {expect, it} from 'vitest';
import {parse} from '@research-assistant/agent-core/text-patch';
import {prepare, type TargetResult, type TextChange} from '@research-assistant/agent-core/text-patch/backend';
import {preview, savedStructured, applied} from '../../../../src/agent/text-tools/patch-preview.mts';
import {field, jsonText} from '../../../../src/agent/text-tools/json.mts';

it('preview_uses_prepared_unicode_positions_and_bounds_large_deletions', () => {
  const source = 'one\r\n一🧪\r\nold\r\nlast\r\n';
  const hunk = parse('*** Begin Patch\n*** Update File: test.ts\n@@\n-old\n+new\n+extra\n*** End Patch')[0];
  if (hunk === undefined) throw new Error('original fixture hunk missing');
  const change = prepare(hunk, {path: 'test.ts', name: 'test.ts', text: source, version: 'original'}), shown = preview(change), hunks = field(shown, 'hunks');
  if (!Array.isArray(hunks)) throw new Error('preview hunks missing');
  expect(field(hunks[0], 'oldStart')).toBe(1n);
  expect(field(hunks[0], 'newStart')).toBe(1n);
  expect(field(hunks[0], 'lines')).toEqual([' one', ' 一🧪', '-old', '+new', '+extra', ' last']);
  const large: TextChange = {path: 'large.md', destination: null, before: {path: 'large.md', name: null, text: 'line\n'.repeat(700), version: 'original'}, after: null, edits: []};
  const omitted = preview(large); expect(field(omitted, 'omitted')).toBe(true); expect(field(omitted, 'hunks')).toEqual([]);
});
it('saved_previews_override_repair_drafts_and_remain_bounded_on_recovery', () => {
  const path = 'source://synthetic-resource', after = {saved: 'synthetic formal content'}, saved = savedStructured(path, 'Synthetic', null, after);
  const result: TargetResult = {path, name: 'Synthetic', status: 'applied', message: jsonText({savedDiff: saved}), changeId: 'synthetic-change', generation: null};
  const wrong = {path, hunks: [{lines: ['-invalid draft']}]}, shown = applied([wrong], [result]);
  expect(field(shown[0], 'comparison')).toBe('saved'); expect(field(shown[0], 'afterSaved')).toEqual(after); expect(field(shown[0], 'beforeSaved')).toBeNull();
  expect(applied([], [result])).toEqual(shown);
  expect(applied([], [{...result, status: 'failed'}])).toEqual([]);
  const omitted = savedStructured(path, 'Synthetic', null, {lines: Array.from({length: 700}, () => 'large line')});
  expect(field(omitted, 'omitted')).toBe(true); expect(field(omitted, 'afterSaved')).toBeUndefined(); expect(field(omitted, 'beforeSaved')).toBeUndefined();
});
