// Original text_view/tests.rs assertions, Workbench c54f796; execution deferred.
import { parse as parsePatch, backend } from '@research-assistant/agent-core/text-patch';
import { assert, test, block, text, document, equals, candidate, mappedCandidate, parse, render, get, object, array, string } from './helpers.mts';

test('preserves_every_block_family_and_hidden_properties_on_unchanged_projection', () => {
  const blocks = ['paragraph', 'heading', 'bulletListItem', 'numberedListItem', 'checkListItem', 'quote', 'codeBlock'].map(kind => block(kind, text('原文 <xml> & 字符 🧪')));
  blocks.push(block('divider', { kind: 'none' }), block('formulaBlock', { kind: 'formula', source: 'a < b' }),
    block('table', { kind: 'table', rows: [[text('a | b'), text('**literal**')], [text('ragged')]] }),
    block('unsupported', { kind: 'unsupported', originalType: 'future', rawJson: '{"secretFields":true}' }));
  for (const kind of ['image', 'file']) blocks.push(block(kind, { kind: 'asset', assetId: 'a'.repeat(64), displayName: '图 & 附件', mimeType: 'image/png', caption: '说明' }));
  for (const kind of ['childPage', 'readingNoteReference', 'researchObjectReference']) blocks.push(block(kind, { kind: 'reference', targetKind: 'note_page', targetId: document([]).pageId, labelSnapshot: '名称', quoteSnapshot: '原文 ]]> & <' }));
  const first = blocks[0]; assert.ok(first); first.props = { future: 'retained', textAlignment: 'center' }; first.children = [block('paragraph', text('子块'))];
  const before = document(blocks), source = render(before, '测试'); assert.ok(!source.includes(first.id)); assert.ok(!source.includes('secretFields'));
  const [title, after] = candidate(before, source); assert.equal(title, '测试'); equals(before, after);
});
test('distinguishes_hyperlinks_and_object_references_and_preserves_styles', () => {
  const before = document([block('paragraph', { kind: 'inline', items: [
    { type: 'text', text: '加粗 & 下划线', styles: ['bold', 'underline'], textColor: 'red' },
    { type: 'link', href: 'https://example.com?a=1&b=2', content: [{ type: 'text', text: '网页', styles: [] }] },
    { type: 'mention', targetKind: 'paper', targetId: 'paper-id', labelSnapshot: '论文', content: [{ type: 'text', text: '论文', styles: ['italic'] }] }
  ] })]);
  const source = render(before, '笔记'); equals(before, candidate(before, source)[1]);
  assert.ok(source.includes('<reference')); assert.ok(source.includes('target="source://library/paper-id"')); assert.ok(source.includes('[网页]'));
});
test('all_object_references_and_links_use_source_addresses', () => {
  for (const [body, expectedId] of [
    ['<reference kind="paper" target="source://library/paper-id">Paper</reference>', 'paper-id'],
    ['<reference kind="paper" target="source://library/paper-id" display="block" label="Paper"><![CDATA[quote]]></reference>', 'paper-id'],
    ['<child-page target="source://notes/child-id" label="Child"/>', 'child-id'],
    ['<reference kind="note_page" target="source://notes/%E7%A0%94%E7%A9%B6%2Fnote">Note</reference>', '研究/note'],
    ['[Paper](source://library/paper-id)', 'paper-id']
  ]) {
    const [, parsed] = parse('page', `---\ntitle: Test\n---\n\n${body}\n`), rendered = render(parsed, 'Test'); assert.ok(rendered.includes('source://'), rendered);
    const first = parsed.blocks[0]; assert.ok(first); const content = first.content;
    let actual;
    if (get(content, 'kind') === 'reference') actual = get(content, 'targetId');
    else { const item = array(get(content, 'items'))[0];
      if (get(item, 'type') === 'link') { assert.equal(get(item, 'href'), 'source://library/paper-id'); continue; }
      actual = get(item, 'targetId');
    }
    assert.equal(actual, expectedId); equals(parsed, candidate(parsed, rendered)[1]);
  }
});
test('style_order_is_canonical_but_unmodified_native_order_is_retained', () => {
  const before = document([block('paragraph', { kind: 'inline', items: [{ type: 'text', text: '格式', styles: ['strike', 'bold', 'italic', 'underline'] }] })]);
  const source = render(before, 'Test'), [, parsed] = parse(before.pageId, source);
  assert.equal(render(parsed, 'Test'), source); equals(before, candidate(before, source)[1]);
});
test('changes_text_without_replacing_unaffected_blocks_or_metadata', () => {
  const first = block('paragraph', text('old')); first.props = { extra: 'retain' };
  const before = document([first, block('paragraph', text('unaffected'))]), source = render(before, '笔记').replace('old', 'new'), [, after] = candidate(before, source);
  assert.equal(after.blocks[0]?.id, first.id); assert.equal(get(after.blocks[0]?.props, 'extra'), 'retain');
  assert.equal(get(array(get(after.blocks[0]?.content, 'items'))[0], 'text'), 'new'); assert.deepEqual(after.blocks[1], before.blocks[1]);
});
test('rejects_arbitrary_xml_and_invalid_nesting_without_losing_the_original', () => {
  for (const body of ['<script>x</script>', '<file src="asset://a" onclick="x"/>', '<span color="invisible">x</span>', '<u>unclosed', '<table><td>x</td></table>', '<children>x</children>', '<reference kind="paper" target="source://library/paper-id/child-id">x</reference>']) {
    assert.throws(() => parse('p', `---\ntitle: test\n---\n\n${body}\n`), body);
  }
});
test('changing_parent_type_keeps_unchanged_children_and_text_edits_keep_container_metadata', () => {
  const heading = block('heading', text('title')); heading.props = { level: 2, sidecar: 'kept' }; heading.children = [block('paragraph', text('child'))];
  const before = document([heading]), source = render(before, 'Test').replace('## title', 'title'), [, after] = candidate(before, source);
  assert.equal(after.blocks[0]?.id, heading.id); assert.equal(get(after.blocks[0]?.props, 'sidecar'), 'kept'); assert.equal(after.blocks[0]?.children[0]?.id, heading.children[0]?.id);
  const paragraph = block('paragraph', text('old')); object(paragraph.content).sidecar = { retained: true };
  const beforeText = document([paragraph]), edited = render(beforeText, 'Test').replace('old', 'new');
  assert.deepEqual(get(candidate(beforeText, edited)[1].blocks[0]?.content, 'sidecar'), { retained: true });
});
test('patch_ranges_preserve_repeated_blocks_outside_a_split_and_do_not_guess_moves', () => {
  const before = document([block('paragraph', text('duplicate')), block('paragraph', text('unique')), block('paragraph', text('duplicate'))]), source = render(before, 'Test');
  const hunks = parsePatch('*** Begin Patch\n*** Update File: notes/root/p.md\n@@\n-unique\n+first\n+\n+second\n*** End Patch');
  const hunk = hunks[0]; assert.ok(hunk);
  const change = backend.prepare(hunk, { name: null, path: 'notes/root/p.md', text: source, version: 'v' }); assert.ok(change.after !== null);
  const [, after] = mappedCandidate(before, 'Test', source, change.after, change.edits);
  assert.equal(after.blocks.length, 4); assert.equal(after.blocks[0]?.id, before.blocks[0]?.id); assert.equal(after.blocks[1]?.id, before.blocks[1]?.id);
  assert.equal(after.blocks[3]?.id, before.blocks[2]?.id); assert.notEqual(after.blocks[2]?.id, before.blocks[1]?.id);
});
test('ordinary_nested_lists_stay_markdown_and_code_math_keep_xml_literal', () => {
  const nested = block('bulletListItem', text('parent')); nested.children = [block('numberedListItem', text('child'))];
  const before = document([nested, block('codeBlock', text('<reference kind="paper">literal & raw</reference>')), block('formulaBlock', { kind: 'formula', source: 'x < y' })]);
  const source = render(before, 'Test'); assert.ok(!source.includes('<children>'));
  const [, parsed] = parse(before.pageId, source); assert.equal(render(parsed, 'Test'), source); equals(candidate(before, source)[1], before);
});
