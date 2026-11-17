// Original text_view/tests/math.rs and the original shared math fixture.
import { readFile } from 'node:fs/promises';
import { assert, test, block, text, document, equals, candidate, parse, render, get, array, string } from './helpers.mts';
import type { NoteDocument, JsonValue } from './helpers.mts';
function formulas(blocks: NoteDocument['blocks'], inline: string[], display: string[]): void {
  for (const block of blocks) {
    if (get(block.content, 'kind') === 'formula') display.push(string(block.content, 'source'));
    const items = get(block.content, 'items'); if (Array.isArray(items)) for (const item of items) if (get(item, 'type') === 'inlineFormula') inline.push(string(item, 'source'));
    formulas(block.children, inline, display);
  }
}
test('shared_math_cases_parse_and_round_trip_as_native_formulas', async () => {
  const cases = JSON.parse(await readFile(new URL('./math-delimiters.json', import.meta.url), 'utf8')) as JsonValue[];
  for (const item of cases) {
    const source = `---\ntitle: Math\n---\n\n${string(item, 'source')}\n`, [, parsed] = parse('p', source), inline: string[] = [], display: string[] = [];
    formulas(parsed.blocks, inline, display); assert.deepEqual(inline, get(item, 'inline'), string(item, 'source')); assert.deepEqual(display, get(item, 'display'), string(item, 'source'));
    const canonical = render(parsed, 'Math'), [, roundTrip] = parse('p', canonical); assert.equal(render(roundTrip, 'Math'), canonical);
  }
});
test('xml_nested_math_and_literal_xml_inside_formulas_remain_distinct', () => {
  const [, parsed] = parse('p', String.raw`---
title: Math
---

<u>变量</u> \(x_i\)

<table><tr><td><![CDATA[\(a < b\)]]></td></tr></table>

\[
\text{<reference invalid="literal">} < x
\]
`);
  assert.equal(get(array(get(parsed.blocks[0]?.content, 'items')).at(-1), 'type'), 'inlineFormula');
  const row = array(get(parsed.blocks[1]?.content, 'rows'))[0], cell = array(row)[0]; assert.equal(get(array(get(cell, 'items'))[0], 'source'), 'a < b');
  assert.ok(string(parsed.blocks[2]?.content, 'source').includes('<reference invalid='));
});
test('formula_patch_uses_canonical_view_and_preserves_untouched_nodes', () => {
  const formula = block('paragraph', { kind: 'inline', items: [{ type: 'inlineFormula', source: 'x_i', future: 'retained' }] }); formula.props = { future: 'retained' };
  const before = document([formula, block('formulaBlock', { kind: 'formula', source: 'x < y' })]), source = render(before, 'Math');
  assert.ok(source.includes('\\(x_i\\)')); assert.ok(source.includes('\\[\nx < y\n\\]'));
  const [, after] = candidate(before, source.replace('x < y', 'x < z')); assert.ok(after.blocks[0]);
  equals({ ...before, blocks: [before.blocks[0]!] }, { ...after, blocks: [after.blocks[0]] });
  assert.equal(after.blocks[1]?.id, before.blocks[1]?.id); assert.equal(get(after.blocks[1]?.content, 'source'), 'x < z');
});
test('styled_links_round_trip_without_parsing_destination_as_math', () => {
  const before = document([block('paragraph', { kind: 'inline', items: [{ type: 'link', href: 'https://example.com/(id)', content: [{ type: 'text', text: '链接', styles: ['underline'] }] }] })]);
  const source = render(before, 'Links'), [, parsed] = parse(before.pageId, source); assert.equal(render(parsed, 'Links'), source);
  const [, destination] = parse('p', '---\ntitle: Links\n---\n\n[link](https://example.com/\\(id\\))\n');
  assert.equal(get(array(get(destination.blocks[0]?.content, 'items'))[0], 'href'), 'https://example.com/(id)');
});
