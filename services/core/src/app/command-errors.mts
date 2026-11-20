import {encodeJsonValue, type JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {defineSerde, SerdeError} from '@research-assistant/workbench-backend-sdk/serde';
import {isCommandName, UnknownCommandError} from './command-arguments.mts';
import {commandErrorEncoders, errorOwners} from './commands/errors.mts';

export interface CommandErrorOwner {
  matches(value: unknown): boolean;
  project(value: unknown): JsonValue;
}
/** Constructors are fixed imports, never names/prototypes supplied by the renderer. */
export function classErrorOwner<T>(constructor: {readonly prototype: T}, project: (value: T) => JsonValue): CommandErrorOwner {
  function matches(value: unknown): value is T {return typeof constructor === 'function' && value instanceof constructor;}
  return {matches, project(value) {if (!matches(value)) throw new SerdeError(); return project(value);}};
}

/** Only explicit known error methods enter here. Unknown class instances are rejected;
 * no arbitrary toJSON(), Error.stack, cause or enumerable Error properties are read.
 */
export function projectOwnedError(value: unknown, ancestors = new Set<object>()): JsonValue {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return value;
  if (typeof value === 'bigint') {if (value < -(1n << 63n) || value > (1n << 64n) - 1n) throw new SerdeError(); return value;}
  if (typeof value === 'number') {if (!Number.isFinite(value)) throw new SerdeError(); return value;}
  if (typeof value !== 'object' || ancestors.has(value)) throw new SerdeError();
  const prototype: unknown = Object.getPrototypeOf(value);
  if (!Array.isArray(value) && prototype !== null && prototype !== Object.prototype) {
    for (const owner of Object.values(errorOwners)) if (owner.matches(value)) return owner.project(value);
    throw new SerdeError();
  }
  ancestors.add(value);
  try {
    if (Array.isArray(value)) return value.map(item => projectOwnedError(item, ancestors));
    const output: Record<string, JsonValue> = {};
    for (const [key, item] of Object.entries(value)) Object.defineProperty(output, key, {
      value: projectOwnedError(item, ancestors), enumerable: true, configurable: true, writable: true,
    });
    return output;
  } finally {ancestors.delete(value);}
}
const jsonError = defineSerde<JsonValue>({kind: 'json'});
/** null denotes a failure outside the command's original declared error type. */
export function encodeCoreCommandError(name: string, failure: unknown): Uint8Array | null {
  if (!isCommandName(name)) throw new UnknownCommandError();
  const declared = commandErrorEncoders[name];
  if (declared === 'string') return typeof failure === 'string' ? encodeJsonValue(failure) : null;
  if (declared === 'json') return jsonError.encode(projectOwnedError(failure));
  for (const owner of declared) if (owner.matches(failure)) return encodeJsonValue(owner.project(failure));
  return null;
}
