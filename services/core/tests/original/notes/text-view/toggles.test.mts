// Original text_view/tests/toggles.rs.
import { validateDocument } from '../../../../src/notes/document-validation.mts';
import { assert, test, block, text, document, equals, candidate, render, get, array, object } from './helpers.mts';
test('toggles_round_trip_rich_titles_nested_blocks_and_heading_mode', () => {
  const toggle = block('toggleListItem', text('Details < & ]]> 中文')); object(array(get(toggle.content, 'items'))[0]).styles = ['bold'];
  toggle.props = { textColor: 'green', textAlignment: 'center', future: 'keep' };
  const heading = block('heading', text('Nested heading')); heading.props = { level: 2, isToggleable: true };
  heading.children = [block('paragraph', { kind: 'inline', items: [{ type: 'inlineFormula', source: 'x_i^2' }, { type: 'link', href: 'https://example.org', content: [{ type: 'text', text: 'Link', styles: [] }] }] })];
  toggle.children = [heading, block('toggleListItem', text(''))]; const before = document([toggle, block('quote', text('ordinary quote'))]), source = render(before, 'Plan');
  assert.ok(source.includes('<toggle>')); assert.ok(source.includes('toggle="true"')); assert.ok(source.includes('> ordinary quote'));
  equals(before, candidate(before, source)[1]);
  const [, changed] = candidate(before, source.replace('Nested heading', 'Updated heading'));
  assert.equal(changed.blocks[0]?.children[0]?.id, heading.id); assert.equal(get(changed.blocks[0]?.children[0]?.props, 'isToggleable'), true); assert.equal(get(changed.blocks[0]?.props, 'future'), 'keep');
  const [, regular] = candidate(before, source.replace(' toggle="true"', '')); assert.notEqual(get(regular.blocks[0]?.children[0]?.props, 'isToggleable'), true); assert.equal(regular.blocks[0]?.children[0]?.id, heading.id);
});
test('admits_new_toggles_but_rejects_invalid_modes_and_attributes', () => {
  const before = document([]), source = '---\ntitle: "Plan"\n---\n\n<toggle><![CDATA[**Title**]]></toggle>\n\n<children><![CDATA[- item\n\n> quote]]></children>\n';
  const [, after] = candidate(before, source); assert.equal(after.blocks[0]?.type, 'toggleListItem'); assert.equal(after.blocks[0]?.children[0]?.type, 'bulletListItem'); assert.equal(after.blocks[0]?.children[1]?.type, 'quote'); validateDocument(after);
  for (const body of ['<toggle open="true">title</toggle>', 'text\n\n<block-format toggle="true"/>', '# Heading\n\n<block-format toggle="maybe"/>']) assert.throws(() => candidate(before, `---\ntitle: "Plan"\n---\n\n${body}\n`), body);
});
