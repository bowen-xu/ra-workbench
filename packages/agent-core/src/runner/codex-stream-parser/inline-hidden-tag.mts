// OpenAI Codex utils/stream-parser e363b08c9175ac1cbe5893615dd2cb9ddf95043b.
// Copyright 2025 OpenAI, Apache-2.0; see third-party/codex/{LICENSE,NOTICE}.
// Literal non-nested parsing and EOF auto-close from c54f796 inline_hidden_tag.rs.
import { utf8Length } from '../../primitives.mts';
import { StreamTextChunk, type StreamTextParser } from './stream-text.mts';

export interface ExtractedInlineTag<Tag> {
  readonly tag: Tag;
  readonly content: string;
}

export interface InlineTagSpec<Tag> {
  readonly tag: Tag;
  readonly open: string;
  readonly close: string;
}

interface ActiveTag<Tag> {
  tag: Tag;
  close: string;
  content: string;
}
/** Return a UTF-16 slicing offset on a complete Unicode-scalar boundary.
 * It represents the same proper prefix as Rust's UTF-8 char-boundary loop.
 */
function longestSuffixPrefixLength(text: string, needle: string): number {
  const ends: number[] = [];
  let offset = 0;
  for (const character of needle) {
    offset += character.length;
    if (offset < needle.length)
      ends.push(offset);
  }
  for (const end of ends.reverse()) {
    if (text.endsWith(needle.slice(0, end)))
      return end;
  }
  return 0;
}

export class InlineHiddenTagParser<Tag> implements StreamTextParser<ExtractedInlineTag<Tag>> {
  readonly #specs: readonly InlineTagSpec<Tag>[];
  readonly #cloneTag: (tag: Tag) => Tag;
  #pending = '';
  #active: ActiveTag<Tag> | null = null;
  constructor(specs: readonly InlineTagSpec<Tag>[], cloneTag: (tag: Tag) => Tag = tag => structuredClone(tag)) {
    if (specs.length === 0) {
      throw new Error('InlineHiddenTagParser requires at least one tag spec');
    }
    for (const spec of specs) {
      if (spec.open === '') {
        throw new Error('InlineHiddenTagParser requires non-empty open delimiters');
      }
      if (spec.close === '') {
        throw new Error('InlineHiddenTagParser requires non-empty close delimiters');
      }
    }
    this.#specs = specs.map(spec => ({ ...spec, tag: cloneTag(spec.tag) }));
    this.#cloneTag = cloneTag;
  }
  #findNextOpen(): readonly [number, number] | null {
    let best: {
      position: number;
      length: bigint;
      index: number;
    } | null = null;
    for (const [index, spec] of this.#specs.entries()) {
      const position = this.#pending.indexOf(spec.open);
      if (position < 0)
        continue;
      const length = utf8Length(spec.open);
      if (best === null || position < best.position || position === best.position && (length > best.length || length === best.length && index < best.index)) {
        best = {
          position,
          length,
          index,
        };
      }
    }
    return best === null ? null : [best.position, best.index];
  }
  pushStr(chunk: string): StreamTextChunk<ExtractedInlineTag<Tag>> {
    this.#pending += chunk;
    const out = new StreamTextChunk<ExtractedInlineTag<Tag>>();
    for (;;) {
      if (this.#active !== null) {
        const close = this.#active.close, closeIndex = this.#pending.indexOf(close);
        if (closeIndex >= 0) {
          const active = this.#active;
          this.#active = null;
          active.content += this.#pending.slice(0, closeIndex);
          out.extracted.push({ tag: active.tag, content: active.content });
          this.#pending = this.#pending.slice(closeIndex + close.length);
          continue;
        }
        const keep = longestSuffixPrefixLength(this.#pending, close);
        const take = Math.max(0, this.#pending.length - keep);
        if (take > 0) {
          this.#active.content += this.#pending.slice(0, take);
          this.#pending = this.#pending.slice(take);
        }
        break;
      }
      const open = this.#findNextOpen();
      if (open !== null) {
        const [openIndex, specIndex] = open, spec = this.#specs[specIndex];
        if (spec === undefined)
          throw new RangeError('inline tag specification index');
        out.visibleText += this.#pending.slice(0, openIndex);
        this.#pending = this.#pending.slice(openIndex + spec.open.length);
        this.#active = {
          tag: this.#cloneTag(spec.tag),
          close: spec.close,
          content: '',
        };
        continue;
      }
      let keep = 0;
      for (const spec of this.#specs) {
        keep = Math.max(keep, longestSuffixPrefixLength(this.#pending, spec.open));
      }
      const take = Math.max(0, this.#pending.length - keep);
      if (take !== 0) {
        out.visibleText += this.#pending.slice(0, take);
        this.#pending = this.#pending.slice(take);
      }
      break;
    }
    return out;
  }
  finish(): StreamTextChunk<ExtractedInlineTag<Tag>> {
    const out = new StreamTextChunk<ExtractedInlineTag<Tag>>();
    if (this.#active !== null) {
      const active = this.#active;
      this.#active = null;
      active.content += this.#pending;
      this.#pending = '';
      out.extracted.push({ tag: active.tag, content: active.content });
      return out;
    }
    if (this.#pending !== '') {
      out.visibleText += this.#pending;
      this.#pending = '';
    }
    return out;
  }
}
