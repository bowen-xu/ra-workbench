/** The scope of a submission of a kind a package provides (plan 4.5, third extension
 * point; plan 5.18, third step, fifth item). It is what the package that provides the kind
 * needs in order to know which state of its resource a submission is about; the package
 * alone names its fields. Core carries it unchanged — in a request, in the receipt of a
 * prepared submission and in the questions it asks the package, where the package decides
 * whether a saved submission was saved under it — reads nothing in it and keeps it to a
 * JSON object of a bounded size. */
import { isJsonObject } from '@research-assistant/workbench-backend-sdk/json-wire';
import { encodeCanonicalJsonValue, type JsonValue } from '@research-assistant/workbench-backend-sdk/json-wire';
import { SerdeError, type Shape } from '@research-assistant/workbench-backend-sdk/serde';

export type Scope = Readonly<Record<string, JsonValue>>;
/** The largest scope Core carries: the bound of a tool call's arguments. */
export const SCOPE_MAX_BYTES = 65536;
/** A scope Core cannot carry: not a JSON object, or larger than the bound. */
export class ScopeError extends Error {
  constructor() {
    super('InvalidInput');
    this.name = 'ScopeError';
  }
}
/** The scope's canonical bytes, which also state that it is one Core can carry. The
 * identity of a preparation is computed over them. */
export function scopeBytes(value: unknown): Uint8Array<ArrayBuffer> {
  let bytes: Uint8Array<ArrayBuffer>;
  try {
    if (!isJsonObject(value as JsonValue | undefined)) {
      throw new TypeError('not an object');
    }
    bytes = encodeCanonicalJsonValue(value as JsonValue);
  } catch {
    throw new ScopeError();
  }
  if (bytes.byteLength > SCOPE_MAX_BYTES)
    throw new ScopeError();
  return bytes;
}
/** The scope as a request, a receipt or a question carries it. */
export function scopeOf(value: unknown): Scope {
  scopeBytes(value);
  return value as Scope;
}
/** The scope on the wire: any JSON object within the bound, as a request or a receipt carries it. */
export const ScopeShape: Shape = {
  kind: 'validated',
  shape: { kind: 'json' },
  validate: (value: unknown) => {
    try {
      scopeBytes(value);
    } catch (cause) {
      if (cause instanceof ScopeError)
        throw new SerdeError();
      throw cause;
    }
  },
};
