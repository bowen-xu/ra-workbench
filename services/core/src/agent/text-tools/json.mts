import { isJsonObject } from '@research-assistant/agent-core/primitives';
// Value access only; encoding/decoding remains in the single public Serde/JSON owner.
import { encodeCanonicalJsonValue, decodeJsonValue, type JsonValue } from '@research-assistant/workbench-backend-sdk/json-wire';

export type ObjectValue = {
  [key: string]: JsonValue;
};

export function object(value: JsonValue | undefined): ObjectValue | null {
  return value !== undefined && isJsonObject(value) ? value : null;
}

export function requireObject(value: JsonValue | undefined, message = 'expected JSON object'): ObjectValue {
  const fields = object(value);
  if (fields === null)
    throw new TypeError(message);
  return fields;
}

export function field(value: JsonValue | undefined, key: string): JsonValue | undefined {
  return object(value)?.[key];
}

export function jsonText(value: JsonValue) {
  return new TextDecoder().decode(encodeCanonicalJsonValue(value));
}

export function parseJson(text: string) {
  return decodeJsonValue(Buffer.from(text));
}

export function sameJson(left: JsonValue, right: JsonValue) {
  return Buffer.from(encodeCanonicalJsonValue(left)).equals(Buffer.from(encodeCanonicalJsonValue(right)));
}

export class JournalRowMissing extends Error {
  readonly code = 'QueryReturnedNoRows';
  constructor() {
    super('Query returned no rows');
    this.name = 'QueryReturnedNoRows';
  }
}
export const errorText = (error: unknown) => error instanceof Error ? error.message : String(error);
