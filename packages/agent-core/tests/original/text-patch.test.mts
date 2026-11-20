import {isJsonObject as isOriginalJsonObject} from '@research-assistant/workbench-backend-sdk/json-wire';
// Original text_patch/tests.rs and backend.rs receipt assertions, Workbench c54f796.
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {parse, replaceChunks, PatchConflict} from '@research-assistant/agent-core/text-patch';
import {TargetResultSerde} from '../../src/text-patch/backend.mts';
import {decodeJsonValue, encodeJsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
function update(text: string, body: string): string {
  const hunks = parse(`*** Begin Patch\n*** Update File: notes/root/a.md\n${body}\n*** End Patch`);
  const hunk = hunks[0]; assert.equal(hunk?.kind, 'updateFile');
  if (hunk?.kind !== 'updateFile') throw new Error('update');
  return replaceChunks(text, hunk.chunks);
}
function missing(text: string, body: string): PatchConflict {
  try {update(text, body);} catch (error) {if (error instanceof PatchConflict) return error; throw error;}
  throw new Error('expected patch conflict');
}
test('parses_codex_add_delete_move_and_multiple_files', () => {
  const hunks = parse('*** Begin Patch\n*** Add File: workspace/w/new.md\n+hello\n*** Delete File: workspace/w/old.md\n*** Update File: notes/root/a.md\n*** Move to: notes/p/a.md\n@@\n-old\n+new\n*** End Patch');
  assert.equal(hunks.length, 3);
  const add = hunks[0]; assert.equal(add?.kind, 'addFile'); if (add?.kind === 'addFile') assert.equal(add.contents, 'hello\n');
  const move = hunks[2]; assert.equal(move?.kind, 'updateFile'); if (move?.kind === 'updateFile') assert.notEqual(move.movePath, null);
});
test('applies_multiple_chunks_without_position_drift', () => {
  assert.equal(update('a\nb\nc\nd\n', '@@\n-b\n+B\n+extra\n@@\n-d\n+D'), 'a\nB\nextra\nc\nD\n');
});
test('rejects_duplicate_matches_and_whitespace_or_punctuation_fuzz', () => {
  assert.throws(() => update('same\nsame\n', '@@\n-same\n+new'), error => error instanceof PatchConflict && error.kind === 'Ambiguous');
  for (const [text, body] of [[' same\n', '@@\n-same\n+new'], ['“词语”\n', '@@\n-"词语"\n+新词']] as const) {
    const error = missing(text, body); assert.equal(error.kind, 'MissingContext'); assert.equal(error.chunk, 1n);
  }
});
test('missing_context_diagnostic_is_bounded_and_suggests_prefix_check_before_reread', () => {
  const error = missing('', '@@\n+{\n        }\n+}').message;
  assert.ok(error.includes('补丁块 1')); assert.ok(error.includes('       }'));
  assert.ok(error.indexOf('漏写前缀') < error.indexOf('重新读取'));
  const long = 'x'.repeat(10000), bounded = missing('', `@@\n ${long}\n ${long}\n ${long}`).message;
  assert.ok(bounded.includes('原行 10000 字符')); assert.ok([...bounded].length <= 1000); assert.ok(!bounded.includes(long));
});
test('resolves_duplicate_anchor_only_when_entire_context_is_unique', () => {
  assert.equal(update('section\nwrong\nsection\nright\n', '@@ section\n-right\n+correct'), 'section\nwrong\nsection\ncorrect\n');
  assert.throws(() => update('section\nsame\nsection\nsame\n', '@@ section\n-same\n+new'), error => error instanceof PatchConflict && error.kind === 'Ambiguous');
});
test('keeps_unicode_and_normalizes_crlf_only', () => {
  assert.equal(update('标题\r\n原文 🧪\r\n', '@@ 标题\n-原文 🧪\n+新文 🧪'), '标题\n新文 🧪\n');
});
test('rejects_entire_patch_before_any_backend_when_grammar_or_paths_are_invalid', () => {
  for (const patch of ['*** Begin Patch\n*** Add File: ../outside\n+x\n*** End Patch', '*** Begin Patch\n*** Add File: x\n+x',
    '*** Begin Patch\n*** Update File: x\n@@\n*** End Patch', '*** Begin Patch\n*** Add File: x\n+x\n*** Delete File: x\n*** End Patch']) assert.throws(() => parse(patch), patch);
});
test('handles_eof_and_chained_contexts', () => {
  assert.equal(update('A\nx\nB\nx\n', '@@ B\n@@\n-x\n+y\n*** End of File'), 'A\nx\nB\ny\n');
});
test('legacy_proposal_identity_is_read_but_only_change_id_is_written', () => {
  const receipt = TargetResultSerde.decode(encodeJsonValue({path: 'source://note', status: 'applied', message: 'saved', proposalId: 'change', generation: 2n}));
  assert.equal(receipt.changeId, 'change');
  const current = decodeJsonValue(TargetResultSerde.encode(receipt));
  assert.equal(isOriginalJsonObject(current) ? current.changeId : undefined, 'change');
  assert.equal(isOriginalJsonObject(current) ? current.proposalId : undefined, undefined);
  assert.equal(TargetResultSerde.decode(TargetResultSerde.encode(receipt)).changeId, receipt.changeId);
});
