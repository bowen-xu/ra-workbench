/** Complete original structured_resources/legacy/quotes.rs tests and field helper. */
import test from 'node:test';
import assert from 'node:assert/strict';
import type {JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {fillWith} from '../../../src/structured-resources/legacy/quotes.mts';
import {object, array} from '../platform/service-original-fixture.mts';
function field(id: string): JsonValue {return {field: id, status: 'filled', statements: [{id, epistemicRole: 'source_paraphrase', text: '保存正文', evidenceItemIds: ['P1-T1']}]};}
function quoteEntry(content: JsonValue, property: string, index: number): Record<string, JsonValue> {
  const item = object(array(object(content)[property]!)[index]!); const statement = object(array(item.statements!)[0]!); return object(array(statement.evidenceQuotes!)[0]!);
}
test('same_citation_uses_each_field_source_and_retained_alias', async () => {
  let content: JsonValue = {fields: [field('question'), field('result')], retainedFields: [field('old')]};
  const sources = new Map([['question', ['a']], ['result', ['b']], ['$retained:old', ['c']]]);
  content = await fillWith(content, sources, async source => [['P1-T1', `Exact ${source}.`]]);
  assert.equal(quoteEntry(content, 'fields', 0).quote, 'Exact a.'); assert.equal(quoteEntry(content, 'fields', 1).quote, 'Exact b.'); assert.equal(quoteEntry(content, 'retainedFields', 0).quote, 'Exact c.');
});
test('contiguous_existing_quote_is_preserved_and_invalid_quote_changes_nothing', async () => {
  const sources = new Map([['question', ['a']]]); let content: JsonValue = {fields: [field('question')]};
  const statement = object(array(object(array(object(content).fields!)[0]!).statements!)[0]!); statement.evidenceQuotes = [{evidenceItemId: 'P1-T1', quote: 'Exact'}];
  content = await fillWith(content, sources, async () => [['P1-T1', 'Exact original.']]); assert.equal(quoteEntry(content, 'fields', 0).quote, 'Exact');
  quoteEntry(content, 'fields', 0).quote = 'Invented'; const before = structuredClone(content);
  await assert.rejects(fillWith(content, sources, async () => [['P1-T1', 'Exact original.']])); assert.deepEqual(content, before);
});
test('missing_or_ambiguous_citations_fail_without_partial_changes', async () => {
  const sources = new Map([['question', ['a', 'b']]]);
  for (const missing of [true, false]) {const content: JsonValue = {fields: [field('question')]}, before = structuredClone(content);
    await assert.rejects(fillWith(content, sources, async source => missing ? [] : [['P1-T1', source]])); assert.deepEqual(content, before);
  }
});
test('empty_manual_sources_do_not_invent_quotes_or_load_a_broader_scope', async () => {
  let content: JsonValue = {fields: [{field: 'note', statements: [{id: 'manual', epistemicRole: 'working_note', text: '人工正文', evidenceItemIds: []}]}]}; const before = structuredClone(content);
  content = await fillWith(content, new Map(), async () => assert.fail('empty IDs must not load evidence')); assert.deepEqual(content, before);
});
