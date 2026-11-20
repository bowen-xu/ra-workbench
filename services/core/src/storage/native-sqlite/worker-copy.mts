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
