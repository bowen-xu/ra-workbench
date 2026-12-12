// OpenAI Codex utils/stream-parser e363b08c, Apache-2.0, Copyright 2025 OpenAI.
// Port of original runner/codex_stream_parser/stream_text.rs at Workbench c54f796.
export class StreamTextChunk<Extracted> {
  visibleText: string;
  extracted: Extracted[];
  constructor(visibleText = '', extracted: Extracted[] = []) {
    this.visibleText = visibleText;
    this.extracted = extracted;
  }
  isEmpty(): boolean {
    return this.visibleText === '' && this.extracted.length === 0;
  }
}

export interface StreamTextParser<Extracted> {
  pushStr(chunk: string): StreamTextChunk<Extracted>;
  finish(): StreamTextChunk<Extracted>;
}
