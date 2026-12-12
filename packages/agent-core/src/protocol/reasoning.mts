// Port of protocol/reasoning.rs at Workbench c54f796; signed indexes never use JS numbers.
import { saturatingUsizeAdd, utf8Length, utf8Slice } from '../primitives.mts';

export type { ReasoningSummaryPart } from './reasoning.wire.mts';
import type { ReasoningSummaryPart, ReasoningSummaryIndex as IndexData } from './reasoning.wire.mts';

export type ReasoningSummaryIndex = IndexData;

export class ReasoningSummaryIndexError extends Error {
  constructor() {
    super('invalid reasoning summary index');
    this.name = 'ReasoningSummaryIndexError';
  }
}

export function parseReasoningSummaryIndex(value: string): ReasoningSummaryIndex {
  try {
    const index = BigInt(value);
    if (index < -(1n << 63n) || index > (1n << 63n) - 1n || index.toString() !== value) {
      throw new ReasoningSummaryIndexError();
    }
    return value;
  } catch {
    throw new ReasoningSummaryIndexError();
  }
}
export const ReasoningSummaryIndex = {
  from(value: bigint): ReasoningSummaryIndex {
    return parseReasoningSummaryIndex(value.toString());
  },
  tryFrom: parseReasoningSummaryIndex,
};

export function validateSummaryParts(text: string, parts: readonly ReasoningSummaryPart[]): boolean {
  let cursor = 0n;
  const indexes = new Set<string>();
  for (const part of parts) {
    const end = part.startByte + part.lenByte;
    if (end > (1n << 64n) - 1n || part.startByte !== cursor
      || utf8Slice(text, cursor, end) === undefined || indexes.has(part.index)) {
      return false;
    }
    indexes.add(part.index);
    cursor = end;
  }
  return cursor === utf8Length(text);
}

export class ReasoningSummaryDraft {
  readonly #order: ReasoningSummaryIndex[] = [];
  readonly #parts = new Map<ReasoningSummaryIndex, string>();
  #textBytes = 0n;
  #metadataBytes = 2n;
  clone(): ReasoningSummaryDraft {
    const result = new ReasoningSummaryDraft();
    result.#order.push(...this.#order);
    for (const [index, text] of this.#parts)
      result.#parts.set(index, text);
    result.#textBytes = this.#textBytes;
    result.#metadataBytes = this.#metadataBytes;
    return result;
  }
  contains(index: ReasoningSummaryIndex): boolean {
    return this.#parts.has(index);
  }
  addPart(index: ReasoningSummaryIndex): void {
    if (this.contains(index))
      return;
    this.#metadataBytes = saturatingUsizeAdd(this.#metadataBytes, this.metadataGrowth(index));
    this.#order.push(index);
    this.#parts.set(index, '');
  }
  append(index: ReasoningSummaryIndex, text: string): void {
    this.addPart(index);
    this.#parts.set(index, (this.#parts.get(index) ?? '') + text);
    this.#textBytes = saturatingUsizeAdd(this.#textBytes, utf8Length(text));
  }
  textBytes(): bigint {
    return this.#textBytes;
  }
  metadataBytes(): bigint {
    return this.#metadataBytes;
  }
  metadataGrowth(index: ReasoningSummaryIndex): bigint {
    return this.contains(index) ? 0n : utf8Length(index) + 2n + BigInt(this.#order.length !== 0);
  }
  *parts(): IterableIterator<readonly [ReasoningSummaryIndex, string]> {
    for (const index of this.#order)
      yield [index, this.#parts.get(index) ?? ''];
  }
  isLast(index: ReasoningSummaryIndex): boolean {
    return this.#order.at(-1) === index;
  }
  snapshot(): readonly [string, ReasoningSummaryPart[]] {
    let text = '';
    const parts: ReasoningSummaryPart[] = [];
    for (const [index, body] of this.parts()) {
      parts.push({
        index,
        startByte: utf8Length(text),
        lenByte: utf8Length(body),
      });
      text += body;
    }
    return [text, parts];
  }
  additionalFinalBytes(text: string, parts: readonly ReasoningSummaryPart[]): bigint {
    let sum = 0n;
    for (const part of parts) {
      const end = saturatingUsizeAdd(part.startByte, part.lenByte);
      const body = utf8Slice(text, part.startByte, end) ?? text;
      const old = this.#parts.get(part.index) ?? '';
      sum = saturatingUsizeAdd(sum, utf8Length(body.startsWith(old) ? body.slice(old.length) : body));
    }
    return sum;
  }
}
