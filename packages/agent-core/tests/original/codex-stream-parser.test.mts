// Original Codex parser inline assertions at Workbench c54f796; Apache-2.0.
import assert from 'node:assert/strict'; import {test} from 'node:test';
import {CitationStreamParser, stripCitations} from '../../src/runner/codex-stream-parser/citation.mts';
import {InlineHiddenTagParser} from '../../src/runner/codex-stream-parser/inline-hidden-tag.mts';
import {StreamTextChunk, type StreamTextParser} from '../../src/runner/codex-stream-parser/stream-text.mts';
function collect<Extracted>(parser: StreamTextParser<Extracted>, chunks: readonly string[]): StreamTextChunk<Extracted> {
  const all = new StreamTextChunk<Extracted>();
  for (const chunk of chunks) {const next = parser.pushStr(chunk); all.visibleText += next.visibleText; all.extracted.push(...next.extracted);}
  const tail = parser.finish(); all.visibleText += tail.visibleText; all.extracted.push(...tail.extracted); return all;
}
test('citation_parser_streams_across_chunk_boundaries', () => {
  const out = collect(new CitationStreamParser(), ['Hello <oai-mem-', 'citation>source A</oai-mem-', 'citation> world']);
  assert.equal(out.visibleText, 'Hello  world'); assert.deepEqual(out.extracted, ['source A']);
});
test('citation_parser_buffers_partial_open_tag_prefix', () => {
  const parser = new CitationStreamParser(), first = parser.pushStr('abc <oai-mem-'); assert.equal(first.visibleText, 'abc '); assert.deepEqual(first.extracted, []);
  const second = parser.pushStr('citation>x</oai-mem-citation>z'), tail = parser.finish();
  assert.equal(second.visibleText, 'z'); assert.deepEqual(second.extracted, ['x']); assert.equal(tail.isEmpty(), true);
});
test('citation_parser_auto_closes_unterminated_tag_on_finish', () => {const out = collect(new CitationStreamParser(), ['x<oai-mem-citation>source']); assert.equal(out.visibleText, 'x'); assert.deepEqual(out.extracted, ['source']);});
test('citation_parser_preserves_partial_open_tag_at_eof_if_not_a_full_tag', () => {const out = collect(new CitationStreamParser(), ['hello <oai-mem-']); assert.equal(out.visibleText, 'hello <oai-mem-'); assert.deepEqual(out.extracted, []);});
test('strip_citations_collects_all_citations', () => {assert.deepEqual(stripCitations('a<oai-mem-citation>one</oai-mem-citation>b<oai-mem-citation>two</oai-mem-citation>c'), ['abc', ['one', 'two']]);});
test('strip_citations_auto_closes_unterminated_citation_at_eof', () => {assert.deepEqual(stripCitations('x<oai-mem-citation>y'), ['x', ['y']]);});
test('citation_parser_does_not_support_nested_tags', () => {
  assert.deepEqual(stripCitations('a<oai-mem-citation>x<oai-mem-citation>y</oai-mem-citation>z</oai-mem-citation>b'), ['az</oai-mem-citation>b', ['x<oai-mem-citation>y']]);
});
test('generic_inline_parser_supports_multiple_tag_types', () => {
  const parser = new InlineHiddenTagParser([{tag: 'A', open: '<a>', close: '</a>'}, {tag: 'B', open: '<b>', close: '</b>'}]);
  const out = collect(parser, ['1<a>x</a>2<b>y</b>3']); assert.equal(out.visibleText, '123'); assert.equal(out.extracted.length, 2);
  assert.equal(out.extracted[0]?.tag, 'A'); assert.equal(out.extracted[0]?.content, 'x'); assert.equal(out.extracted[1]?.tag, 'B'); assert.equal(out.extracted[1]?.content, 'y');
});
test('generic_inline_parser_supports_non_ascii_tag_delimiters', () => {
  const out = collect(new InlineHiddenTagParser([{tag: 'A', open: '<é>', close: '</é>'}]), ['a<', 'é>中</', 'é>b']);
  assert.equal(out.visibleText, 'ab'); assert.equal(out.extracted.length, 1); assert.equal(out.extracted[0]?.tag, 'A'); assert.equal(out.extracted[0]?.content, '中');
});
test('generic_inline_parser_prefers_longest_opener_at_same_offset', () => {
  const out = collect(new InlineHiddenTagParser([{tag: 'A', open: '<a>', close: '</a>'}, {tag: 'B', open: '<ab>', close: '</ab>'}]), ['x<ab>y</ab>z']);
  assert.equal(out.visibleText, 'xz'); assert.equal(out.extracted.length, 1); assert.equal(out.extracted[0]?.tag, 'B'); assert.equal(out.extracted[0]?.content, 'y');
});
test('generic_inline_parser_rejects_empty_open_delimiter', () => {assert.throws(() => new InlineHiddenTagParser([{tag: 'A', open: '', close: '</a>'}]), /non-empty open delimiters/u);});
test('generic_inline_parser_rejects_empty_close_delimiter', () => {assert.throws(() => new InlineHiddenTagParser([{tag: 'A', open: '<a>', close: ''}]), /non-empty close delimiters/u);});
