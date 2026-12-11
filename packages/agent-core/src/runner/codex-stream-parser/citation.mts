// Original Codex citation wrapper, Workbench c54f796; upstream e363b08c, Apache-2.0.
import { InlineHiddenTagParser } from './inline-hidden-tag.mts';
import { StreamTextChunk, type StreamTextParser } from './stream-text.mts';

const CITATION_OPEN = '<oai-mem-citation>', CITATION_CLOSE = '</oai-mem-citation>';

export class CitationStreamParser implements StreamTextParser<string> {
  readonly #inner = new InlineHiddenTagParser([{
      tag: 'citation',
      open: CITATION_OPEN,
      close: CITATION_CLOSE,
    }]);
  pushStr(chunk: string): StreamTextChunk<string> {
    const result = this.#inner.pushStr(chunk);
    return new StreamTextChunk(result.visibleText, result.extracted.map(tag => tag.content));
  }
  finish(): StreamTextChunk<string> {
    const result = this.#inner.finish();
    return new StreamTextChunk(result.visibleText, result.extracted.map(tag => tag.content));
  }
}

export function stripCitations(text: string): readonly [string, string[]] {
  const parser = new CitationStreamParser();
  const chunk = parser.pushStr(text);
  const tail = parser.finish();
  return [chunk.visibleText + tail.visibleText, [...chunk.extracted, ...tail.extracted]];
}
