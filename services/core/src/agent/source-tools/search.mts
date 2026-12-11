// Original case-sensitive non-overlapping literal search within the frozen source collection.
import type { SubmissionRecord } from '@research-assistant/agent-core/submission';
import type { ToolDefinition } from '@research-assistant/agent-core/model';
import { RunError } from '@research-assistant/agent-core/runner';
import { defineSerde } from '@research-assistant/workbench-backend-sdk/serde';
import { encodeJsonValue, type JsonValue } from '@research-assistant/workbench-backend-sdk/json-wire';
import { SEARCH } from '../source-tools.mts';

interface Args {
  query: string;
  sourceId: string | null;
  offset: bigint;
}
const ArgsSerde = defineSerde<Args>({
  kind: 'struct',
  denyUnknown: true,
  fields: {
    query: { shape: { kind: 'string' } },
    sourceId: { shape: { kind: 'option', item: { kind: 'string' } } },
    offset: { shape: { kind: 'usize' }, default: 0n },
  },
});

export function definition(): ToolDefinition {
  return {
    namespace: null,
    name: SEARCH,
    description: 'Search frozen sources for a case-sensitive literal query (1–512 UTF-8 bytes), optionally within sourceId. Non-overlapping matches, 20 per page; follow nextOffset. Match and snippet positions count Unicode scalar values, compatible with research_read_source.',
    parameters: {
      type: 'object',
      properties: {
        query: {
          type: 'string',
          minLength: 1n,
          maxLength: 512n,
        },
        sourceId: { type: 'string' },
        offset: { type: 'integer', minimum: 0n },
      },
      required: ['query'],
      additionalProperties: false,
    },
  };
}

export function validateArguments(arguments_: JsonValue) {
  let args: Args;
  try {
    args = ArgsSerde.decode(encodeJsonValue(arguments_));
  } catch {
    throw new RunError('ToolArguments', 'Provide query (non-empty string, at most 512 UTF-8 bytes), optional sourceId (string), and offset (non-negative integer). No extra fields are accepted.');
  }
  if (args.query === '' || Buffer.byteLength(args.query) > 512) {
    throw new RunError('ToolArguments', 'query must contain between 1 and 512 UTF-8 bytes; use a shorter literal search phrase.');
  }
}

export function evaluate(record: SubmissionRecord, arguments_: JsonValue): Record<string, JsonValue> {
  let args: Args;
  try {
    args = ArgsSerde.decode(encodeJsonValue(arguments_));
  } catch {
    throw new RunError('ToolRejected');
  }
  if (args.query === '' || Buffer.byteLength(args.query) > 512 || args.sourceId !== null && !record.input.context.some(source => source.sourceId === args.sourceId)) {
    throw new RunError('ToolRejected');
  }
  const queryChars = [...args.query].length;
  let total = 0n;
  const matches: JsonValue[] = [];
  for (const source of record.input.context) {
    if (args.sourceId !== null && args.sourceId !== source.sourceId)
      continue;
    let previousOffset = 0, previousChar = 0;
    for (;;) {
      const index = source.text.indexOf(args.query, previousOffset);
      if (index < 0)
        break;
      const start = previousChar + [...source.text.slice(previousOffset, index)].length;
      const end = start + queryChars;
      previousOffset = index + args.query.length;
      previousChar = end;
      if (total >= args.offset && matches.length < 20) {
        const snippetStart = Math.max(start - 32, 0);
        const snippet = [...source.text].slice(snippetStart, end + 64).join('');
        matches.push({
          sourceId: source.sourceId,
          kind: source.kind,
          resourceId: source.resourceId,
          revision: source.revision,
          anchor: source.anchor,
          startChar: BigInt(start),
          endChar: BigInt(end),
          snippetStartChar: BigInt(snippetStart),
          snippet,
        });
      }
      total++;
    }
  }
  if (args.offset > total)
    throw new RunError('ToolRejected');
  const next = args.offset + BigInt(matches.length);
  return {
    contextSnapshotId: record.context_snapshot_id,
    turnId: record.turn_id,
    total,
    nextOffset: next < total ? next : null,
    matches,
  };
}
