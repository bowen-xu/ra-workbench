/** Structured clone otherwise copies a Buffer's whole pool, including unrelated
 * bytes. Copy only the selected view; caller-owned buffers are never detached. */
export function workerCopy(value: unknown, parents = new Set<object>()): unknown {
  if (value === null || value === undefined || typeof value === 'string' || typeof value === 'number' || typeof value === 'bigint' || typeof value === 'boolean') return value;
  if (value instanceof Uint8Array) return Uint8Array.from(value);
  if (value instanceof DataView) return new DataView(Uint8Array.from(new Uint8Array(value.buffer, value.byteOffset, value.byteLength)).buffer);
  if (value instanceof ArrayBuffer) return value.slice(0);
  // Observation counters/gates deliberately share memory within this process.
  if (value instanceof SharedArrayBuffer || value instanceof Date || value instanceof RegExp) return value;
  if (typeof value !== 'object' || parents.has(value) || parents.size >= 16) throw new TypeError('SQLITE_WORKER_VALUE_INVALID');
  parents.add(value);
  try {
    if (Array.isArray(value)) return value.map(item => workerCopy(item, parents));
    const prototype: unknown = Object.getPrototypeOf(value);
    if (prototype !== null && prototype !== Object.prototype) throw new TypeError('SQLITE_WORKER_VALUE_INVALID');
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, workerCopy(item, parents)]));
  } finally {parents.delete(value);}
}

// Node's worker/FFI boundary can canonicalize a native REAL negative zero in
// the worker isolate. Keep the physical value a number at the public boundary,
// but carry its sign through an internal tagged wire value while crossing back
// to the owning Core isolate.
const NEGATIVE_ZERO = '__research_assistant_negative_zero_v1__';
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
export function workerWireCopy(value: unknown, parents = new Set<object>()): unknown {
  if (typeof value === 'number') return Object.is(value, -0) ? {[NEGATIVE_ZERO]: true} : value;
  if (value === null || value === undefined || typeof value === 'string' || typeof value === 'bigint' || typeof value === 'boolean') return value;
  if (value instanceof Uint8Array) return Uint8Array.from(value);
  if (value instanceof DataView) return new DataView(Uint8Array.from(new Uint8Array(value.buffer, value.byteOffset, value.byteLength)).buffer);
  if (value instanceof ArrayBuffer) return value.slice(0);
  if (value instanceof SharedArrayBuffer || value instanceof Date || value instanceof RegExp) return value;
  if (typeof value !== 'object' || parents.has(value) || parents.size >= 16) throw new TypeError('SQLITE_WORKER_VALUE_INVALID');
  parents.add(value);
  try {
    if (Array.isArray(value)) return value.map(item => workerWireCopy(item, parents));
    const prototype: unknown = Object.getPrototypeOf(value);
    if (prototype !== null && prototype !== Object.prototype) throw new TypeError('SQLITE_WORKER_VALUE_INVALID');
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, workerWireCopy(item, parents)]));
  } finally {parents.delete(value);}
}
export function restoreWorkerWire(value: unknown, parents = new Set<object>()): unknown {
  if (isRecord(value) && Object.keys(value).length === 1 && value[NEGATIVE_ZERO] === true) return -0;
  if (value === null || value === undefined || typeof value === 'string' || typeof value === 'number' || typeof value === 'bigint' || typeof value === 'boolean') return value;
  if (value instanceof Uint8Array || value instanceof SharedArrayBuffer || value instanceof Date || value instanceof RegExp) return value;
  if (value instanceof DataView) return value;
  if (value instanceof ArrayBuffer) return value;
  if (typeof value !== 'object' || parents.has(value) || parents.size >= 16) throw new TypeError('SQLITE_WORKER_VALUE_INVALID');
  parents.add(value);
  try {
    if (Array.isArray(value)) return value.map(item => restoreWorkerWire(item, parents));
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, restoreWorkerWire(item, parents)]));
  } finally {parents.delete(value);}
}
