// Stable root block identities join moved fragments before Keep/Undo; model text matching is separate.
import { createHash } from 'node:crypto';
import { NoteDocumentSerde, NoteDocumentBlockSerde, type NoteDocument, type NoteDocumentBlock } from '../../../notes/model.mts';
import { defineSerde } from '@research-assistant/workbench-backend-sdk/serde';
import { decodeJsonValue, encodeJsonValue } from '@research-assistant/workbench-backend-sdk/json-wire';

export interface Chunk {
  id: string;
  beforeBlockIds: string[];
  afterBlockIds: string[];
  beforeIndex: bigint;
  afterIndex: bigint;
}
export const ChunkSerde = defineSerde<Chunk>({
  kind: 'struct',
  denyUnknown: false,
  fields: {
    id: { shape: { kind: 'string' } },
    beforeBlockIds: { shape: { kind: 'array', item: { kind: 'string' } } },
    afterBlockIds: { shape: { kind: 'array', item: { kind: 'string' } } },
    beforeIndex: { shape: { kind: 'usize' } },
    afterIndex: { shape: { kind: 'usize' } },
  },
});

interface Range {
  beforeStart: number;
  beforeEnd: number;
  afterStart: number;
  afterEnd: number;
}

function same(a: NoteDocumentBlock, b: NoteDocumentBlock) {
  return Buffer.from(NoteDocumentBlockSerde.encode(a)).equals(Buffer.from(NoteDocumentBlockSerde.encode(b)));
}

export function equal(before: NoteDocument, after: NoteDocument) {
  return before.pageId === after.pageId && before.schemaVersion === after.schemaVersion && before.title === after.title && before.blocks.length === after.blocks.length && before.blocks.every((block, index) => same(block, after.blocks[index]!));
}

export function empty(page: string): NoteDocument {
  return {
    title: null,
    schemaVersion: 1n,
    pageId: page,
    blocks: [],
  };
}

function ranges(before: NoteDocument, after: NoteDocument) {
  const positions = new Map(after.blocks.map((block, index) => [block.id, index]));
  const ranges: Range[] = [];
  let b = 0, a = 0;
  for (const [index, block] of before.blocks.entries()) {
    const target = positions.get(block.id);
    if (target !== undefined && target >= a && same(block, after.blocks[target]!)) {
      if (b !== index || a !== target) {
        ranges.push({
          beforeStart: b,
          beforeEnd: index,
          afterStart: a,
          afterEnd: target,
        });
      }
      b = index + 1;
      a = target + 1;
    }
  }
  if (b !== before.blocks.length || a !== after.blocks.length) {
    ranges.push({
      beforeStart: b,
      beforeEnd: before.blocks.length,
      afterStart: a,
      afterEnd: after.blocks.length,
    });
  }
  for (;;) {
    const owners = new Map<string, number>();
    let join: [number, number] | null = null;
    for (const [index, range] of ranges.entries()) {
      for (const block of [
        ...before.blocks.slice(range.beforeStart, range.beforeEnd),
        ...after.blocks.slice(range.afterStart, range.afterEnd),
      ]) {
        const prior = owners.get(block.id);
        owners.set(block.id, index);
        if (prior !== undefined && prior !== index) {
          join = [prior, index];
          break;
        }
      }
      if (join !== null)
        break;
    }
    if (join === null)
      return ranges;
    const [first, last] = join;
    ranges.splice(first, last - first + 1, {
      beforeStart: ranges[first]!.beforeStart,
      beforeEnd: ranges[last]!.beforeEnd,
      afterStart: ranges[first]!.afterStart,
      afterEnd: ranges[last]!.afterEnd,
    });
  }
}

export function chunks(before: NoteDocument, after: NoteDocument): Chunk[] {
  return ranges(before, after).map(range => {
    const left = before.blocks.slice(range.beforeStart, range.beforeEnd);
    const right = after.blocks.slice(range.afterStart, range.afterEnd);
    const bytes = encodeJsonValue([
      left.map(block => decodeJsonValue(NoteDocumentBlockSerde.encode(block))),
      right.map(block => decodeJsonValue(NoteDocumentBlockSerde.encode(block))),
      BigInt(range.beforeStart),
      BigInt(range.afterStart),
    ]);
    return {
      id: 'note-chunk:' + createHash('sha256').update(bytes).digest('hex'),
      beforeIndex: BigInt(range.beforeStart),
      afterIndex: BigInt(range.afterStart),
      beforeBlockIds: left.map(block => block.id),
      afterBlockIds: right.map(block => block.id),
    };
  });
}

export function resolve(before: NoteDocument, after: NoteDocument, id: string | null, keep: boolean): [NoteDocument, NoteDocument] {
  if (id === null) {
    return keep ? [structuredClone(after), after] : [before, structuredClone(before)];
  }
  const chunk = chunks(before, after).find(chunk => chunk.id === id);
  if (!chunk)
    throw new Error('review chunk changed; read the latest review');
  if (keep) {
    const blocks = [...before.blocks];
    blocks.splice(Number(chunk.beforeIndex), chunk.beforeBlockIds.length, ...structuredClone(after.blocks.slice(Number(chunk.afterIndex), Number(chunk.afterIndex) + chunk.afterBlockIds.length)));
    before = { ...before, blocks };
  } else {
    const blocks = [...after.blocks];
    blocks.splice(Number(chunk.afterIndex), chunk.afterBlockIds.length, ...structuredClone(before.blocks.slice(Number(chunk.beforeIndex), Number(chunk.beforeIndex) + chunk.beforeBlockIds.length)));
    after = { ...after, blocks };
  }
  return [before, after];
}

export function synchronize(before: NoteDocument, current: NoteDocument, edited: NoteDocument): NoteDocument {
  const pending = new Set(chunks(before, current).flatMap(chunk => [...chunk.beforeBlockIds, ...chunk.afterBlockIds]));
  const editedById = new Map(edited.blocks.map(block => [block.id, block]));
  const currentIds = new Set(current.blocks.map(block => block.id));
  const baseline = structuredClone(before);
  const blocks = baseline.blocks.filter(block => pending.has(block.id) || !currentIds.has(block.id) || editedById.has(block.id)).map(block => !pending.has(block.id) && editedById.has(block.id) ? structuredClone(editedById.get(block.id)!) : block);
  for (let index = edited.blocks.length - 1; index >= 0; index--) {
    const block = edited.blocks[index]!;
    if (pending.has(block.id))
      continue;
    const old = blocks.findIndex(candidate => candidate.id === block.id);
    if (old >= 0)
      blocks.splice(old, 1);
    let position = blocks.length;
    for (const next of edited.blocks.slice(index + 1)) {
      const at = blocks.findIndex(candidate => candidate.id === next.id);
      if (at >= 0) {
        position = at;
        break;
      }
    }
    blocks.splice(position, 0, structuredClone(block));
  }
  return { ...baseline, blocks };
}
