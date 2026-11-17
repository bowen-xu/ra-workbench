// Original text_view/tests/boundaries.rs: all matrices and literal assertions.
import { assert, test, block, text, document, equals, candidate, parse, render, get, array, string } from './helpers.mts';
import type { NoteDocument } from './helpers.mts';
function assertRoundTrip(before: NoteDocument): void {
  const source = render(before, '边界'), [title, parsed] = parse(before.pageId, source);
  assert.equal(render(parsed, title), source); equals(before, candidate(before, source)[1]);
}
test('whitespace_survives_paragraph_formula_reference_and_table_boundaries', () => {
  for (const value of [' text', 'text ', ' ', '\ttext\t', '\ntext\n', 'a\n\nb', '　text　']) {
    const before = document([block('paragraph', text(value))]); assertRoundTrip(before);
    const [, parsed] = parse(before.pageId, render(before, '边界')); assert.equal(get(array(get(parsed.blocks[0]?.content, 'items'))[0], 'text'), value);
  }
  const before = document([
    block('paragraph', { kind: 'inline', items: [{ type: 'text', text: ' ', styles: [] }, { type: 'inlineFormula', source: 'x_1' }, { type: 'text', text: ' ', styles: [] }] }),
    block('paragraph', { kind: 'inline', items: [{ type: 'mention', targetKind: 'note_page', targetId: 'target', labelSnapshot: '引用' }, { type: 'text', text: ' ', styles: [] }] }),
    block('table', { kind: 'table', rows: [[text(' cell ')], [text(' ')]] }),
  ]); assertRoundTrip(before);
});
test('styled_punctuation_whitespace_and_neighbouring_runs_remain_exact', () => {
  for (const styles of [['bold'], ['italic'], ['strike'], ['bold', 'italic'], ['bold', 'underline']]) {
    for (const value of ['核心问题：', '（重点）', ' 重点 ', ' ', 'a*b', '<文字>&']) {
      const before = document([block('paragraph', { kind: 'inline', items: [{ type: 'text', text: value, styles }, { type: 'text', text: '后文', styles: [] }] })]);
      assertRoundTrip(before); const [, parsed] = parse(before.pageId, render(before, '边界')), first = array(get(parsed.blocks[0]?.content, 'items'))[0];
      assert.equal(get(first, 'text'), value); for (const style of styles) assert.ok(array(get(first, 'styles')).includes(style));
    }
  }
  for (const a of ['bold', 'italic', 'strike']) for (const b of ['bold', 'italic', 'strike']) {
    assertRoundTrip(document([block('paragraph', { kind: 'inline', items: [{ type: 'text', text: 'first', styles: [a] }, { type: 'text', text: 'second', styles: [b] }] })]));
  }
});
test('boundary_safe_view_still_supports_local_patches_without_rewriting_other_blocks', () => {
  const before = document([block('paragraph', { kind: 'inline', items: [{ type: 'text', text: '核心问题：', styles: ['bold'] }, { type: 'text', text: '待讨论 ', styles: [] }] }), block('paragraph', text('untouched'))]);
  const source = render(before, '边界'), [, after] = candidate(before, source.replace('待讨论', '已讨论'));
  assert.equal(after.blocks[0]?.id, before.blocks[0]?.id); assert.deepEqual(after.blocks[1], before.blocks[1]);
  const items = array(get(after.blocks[0]?.content, 'items')); assert.deepEqual(get(items[0], 'styles'), ['bold']); assert.equal(get(items[1], 'text'), '已讨论 ');
});
test('text_boundary_matrix_preserves_visible_text_and_every_style_combination', () => {
  const names = ['bold', 'italic', 'strike', 'underline', 'code'], values = ['word', '重点：', '（括号）', '*literal*', 'a`b', '<tag>&', ' ', '  padded  ', '', '🧪！', 'e\u0301'];
  for (let bits = 0; bits < 32; bits++) {
    const styles = names.filter((_, index) => (bits & (1 << index)) !== 0);
    for (const value of values) for (const [prefix, suffix] of [['', ''], ['前文', '后文'], ['*', '*'], [' ', ' ']] as const) {
      const before = document([block('paragraph', { kind: 'inline', items: [{ type: 'text', text: prefix, styles: [] }, { type: 'text', text: value, styles }, { type: 'text', text: suffix, styles: [] }] })]);
      const source = render(before, '边界'), [title, parsed] = parse(before.pageId, source);
      assert.equal(render(parsed, title), source, `bits=${bits} value=${JSON.stringify(value)} prefix=${JSON.stringify(prefix)} suffix=${JSON.stringify(suffix)}`); assertRoundTrip(before);
      const items = array(get(parsed.blocks[0]?.content, 'items'));
      assert.equal(items.map(item => string(item, 'text')).join(''), prefix + value + suffix);
      if (value && bits !== 0) assert.ok(items.some(item => get(item, 'text') === value && styles.every(style => array(get(item, 'styles')).includes(style))), `styles lost: ${source}`);
    }
  }
});
test('styled_link_and_reference_labels_and_colours_preserve_boundaries', () => {
  for (const kind of ['link', 'mention']) for (const styles of [['bold'], ['italic', 'underline'], ['bold', 'code']]) {
    const label = [{ type: 'text', text: ' 重点： ', styles, textColor: 'red', backgroundColor: 'yellow' }];
    const item = kind === 'link' ? { type: 'link', href: 'https://example.com/?a=1&b=2', content: label }
      : { type: 'mention', targetKind: 'note_page', targetId: 'target', labelSnapshot: ' 重点： ', content: label };
    assertRoundTrip(document([block('paragraph', { kind: 'inline', items: [item] })]));
  }
});
test('adjacent_style_runs_and_nested_containers_remain_compositional', () => {
  assertRoundTrip(document([block('paragraph', { kind: 'inline', items: [{ type: 'text', text: 'word', styles: ['bold', 'bold'] }] })]));
  const names = ['bold', 'italic', 'strike', 'underline', 'code'], styles = (bits: number): string[] => names.filter((_, index) => (bits & (1 << index)) !== 0);
  for (let a = 0; a < 32; a++) for (let b = 0; b < 32; b++) {
    assertRoundTrip(document([block('paragraph', { kind: 'inline', items: [{ type: 'text', text: 'first', styles: styles(a) }, { type: 'text', text: 'second', styles: styles(b) }] })]));
  }
  for (const kind of ['heading', 'quote', 'bulletListItem', 'numberedListItem', 'checkListItem']) {
    const parent = block(kind, { kind: 'inline', items: [{ type: 'text', text: ' 重点： ', styles: ['bold', 'italic'] }] });
    if (kind === 'heading') parent.props = { level: 2 }; parent.children = [block('paragraph', text(' child '))]; assertRoundTrip(document([parent]));
  }
});
test('explicit_styles_do_not_expand_the_xml_permission_boundary', () => {
  for (const body of ['<strong onclick="run">text</strong>', '<em color="red">text</em>', '<s><image src="asset://bad"/></s>', '<strong>\\(x\\)</strong>']) assert.throws(() => parse('p', `---\ntitle: Test\n---\n\n${body}\n`), body);
  const before = document([block('paragraph', { kind: 'inline', items: [{ type: 'text', text: 'a\nb', styles: ['code'] }] })]);
  assert.throws(() => render(before, '边界'), /multiline inline code/u);
});
